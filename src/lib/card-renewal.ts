import { Resend } from "resend";
import { prisma } from "@/lib/prisma";
import { getAccountPrice } from "@/lib/account-price";
import { chargeSavedCard } from "@/lib/bankart";
import { addDays, ADMIN_NOTIFY_EMAIL, issueInvoice, RENEWAL_DAYS, sendInvoiceEmails } from "@/lib/billing";

/** First card payment that also stores the card (withRegister) */
export const REGISTER_PREFIX = "SUBR-";
/** Merchant-initiated monthly charge on the stored card */
export const RECURRING_PREFIX = "REC-";
/** Charge attempts per period: the day before expiry, expiry day, one day after */
export const MAX_AUTO_RENEW_ATTEMPTS = 3;
const FIRST_ATTEMPT_DAYS_BEFORE = 1;

const ADMIN_EMAIL = "hareselimovic@gmail.com";

/** Calendar date (YYYY-MM-DD) in Sarajevo — subscriptions expire by local day, servers run in UTC */
function sarajevoDay(d: Date): string {
  return d.toLocaleDateString("en-CA", { timeZone: "Europe/Sarajevo" });
}
function daysBetween(fromDay: string, toDay: string): number {
  return Math.round((Date.parse(toDay) - Date.parse(fromDay)) / 86_400_000);
}

/**
 * Marks a PENDING card payment as paid, extends the subscription by RENEWAL_DAYS and sends the invoice.
 * Idempotent: the PENDING row is claimed atomically, so the Bankart callback and the cron's synchronous
 * FINISHED response can both call it and only one extends. Returns the paid period, or null if already settled.
 */
export async function settleCardPayment(paymentId: string, bankartUuid: string | null) {
  const paidAt = new Date();
  const settled = await prisma.$transaction(async (tx) => {
    const claimed = await tx.payment.updateMany({
      where: { id: paymentId, status: "PENDING" },
      data: { status: "SUCCESS", paidAt, ...(bankartUuid && { bankartUuid }) },
    });
    if (claimed.count === 0) return null;

    const payment = await tx.payment.findUniqueOrThrow({ where: { id: paymentId } });
    const current = await tx.subscription.findUnique({ where: { userId: payment.userId } });
    const base = current && current.validUntil > paidAt ? current.validUntil : paidAt;
    const validUntil = addDays(base, RENEWAL_DAYS);

    // New period → automatic-charge attempt counter starts over
    await tx.subscription.update({
      where: { userId: payment.userId },
      data: { validUntil, autoRenewFor: null, autoRenewAttempts: 0 },
    });
    return { from: base, to: validUntil };
  });
  if (!settled) return null;

  // Invoice PDF to the customer + accounting copy marked "PLAĆENO KARTIČNO"
  try {
    const invoice = await issueInvoice(paymentId, settled);
    await sendInvoiceEmails(invoice.id);
  } catch (err) {
    console.error("[card-renewal] invoice failed:", err);
  }
  return settled;
}

/** Stores the card from a successful registering payment (SUBR-…) and switches automatic renewal on. */
export async function saveRegisteredCard(userId: string, registrationUuid: string, cardLabel: string | null) {
  await prisma.subscription.update({
    where: { userId },
    data: {
      bankartRegistrationId: registrationUuid,
      cardLabel,
      autoRenew: true,
      autoRenewFor: null,
      autoRenewAttempts: 0,
    },
  });
}

type RenewalOutcome = { email: string; daysLeft: number; attempt: number; result: string };

/**
 * Daily: charge stored cards of subscriptions that expire tomorrow (Sarajevo day), retrying on the
 * expiry day and the day after (max 3 attempts per period). After the last failed attempt the user
 * gets an email to pay manually; the card stays saved for the next period.
 */
export async function runCardRenewals({ dryRun = false } = {}) {
  const now = new Date();
  const today = sarajevoDay(now);
  const subs = await prisma.subscription.findMany({
    where: {
      autoRenew: true,
      bankartRegistrationId: { not: null },
      validUntil: {
        gte: new Date(now.getTime() - (MAX_AUTO_RENEW_ATTEMPTS + 1) * 86_400_000),
        lte: new Date(now.getTime() + (FIRST_ATTEMPT_DAYS_BEFORE + 1) * 86_400_000),
      },
    },
    include: { user: { select: { email: true, name: true } } },
  });

  const appUrl = process.env.NEXT_PUBLIC_APP_URL ?? "https://app.smartstay.ba";
  const outcomes: RenewalOutcome[] = [];

  for (const s of subs) {
    if (s.user.email === ADMIN_EMAIL || s.user.email.endsWith(".local")) continue;
    const daysLeft = daysBetween(today, sarajevoDay(s.validUntil));
    // Attempt window: 1 day before expiry .. 1 day after (one attempt per daily run)
    if (daysLeft > FIRST_ATTEMPT_DAYS_BEFORE || daysLeft < FIRST_ATTEMPT_DAYS_BEFORE - MAX_AUTO_RENEW_ATTEMPTS + 1) continue;

    const samePeriod = s.autoRenewFor?.getTime() === s.validUntil.getTime();
    const attemptsSoFar = samePeriod ? s.autoRenewAttempts : 0;
    if (attemptsSoFar >= MAX_AUTO_RENEW_ATTEMPTS) continue;

    // A charge still waiting for Bankart's callback → don't double-charge
    const inFlight = await prisma.payment.findFirst({
      where: { userId: s.userId, status: "PENDING", merchantTransactionId: { startsWith: RECURRING_PREFIX }, createdAt: { gte: addDays(now, -2) } },
      select: { id: true },
    });
    if (inFlight) {
      outcomes.push({ email: s.user.email, daysLeft, attempt: attemptsSoFar, result: "skip: pending charge" });
      continue;
    }

    const attempt = attemptsSoFar + 1;
    if (dryRun) {
      outcomes.push({ email: s.user.email, daysLeft, attempt, result: "would charge" });
      continue;
    }

    // Claim the attempt (guards against two overlapping cron runs)
    const claimed = await prisma.subscription.updateMany({
      where: { id: s.id, autoRenew: true, validUntil: s.validUntil, autoRenewAttempts: s.autoRenewAttempts, autoRenewFor: s.autoRenewFor },
      data: { autoRenewFor: s.validUntil, autoRenewAttempts: attempt },
    });
    if (claimed.count === 0) continue;

    const price = await getAccountPrice(s.userId);
    if (!(price.total > 0)) {
      outcomes.push({ email: s.user.email, daysLeft, attempt, result: "skip: zero price" });
      continue;
    }

    const merchantTransactionId = `${RECURRING_PREFIX}${s.userId}-${Date.now()}`;
    const payment = await prisma.payment.create({
      data: {
        userId: s.userId,
        merchantTransactionId,
        propertyCount: price.propertyCount,
        planLabel: price.label,
        amount: price.total,
        currency: "BAM",
        status: "PENDING",
        method: "CARD",
      },
    });

    let result: string;
    try {
      const charge = await chargeSavedCard({
        merchantTransactionId,
        referenceUuid: s.bankartRegistrationId!,
        amount: price.total.toFixed(2),
        currency: "BAM",
        callbackUrl: `${appUrl}/api/subscription/checkout/callback`,
        description: `SmartStay pretplata — ${price.label}`.slice(0, 120),
      });
      if (charge.status === "FINISHED") {
        await settleCardPayment(payment.id, charge.uuid);
        result = "charged";
      } else if (charge.status === "PENDING") {
        await prisma.payment.update({ where: { id: payment.id }, data: { bankartUuid: charge.uuid } });
        result = "pending (callback settles)";
      } else {
        await prisma.payment.updateMany({ where: { id: payment.id, status: "PENDING" }, data: { status: "FAILED", bankartUuid: charge.uuid } });
        result = `declined: ${charge.error}`;
      }
    } catch (err) {
      await prisma.payment.updateMany({ where: { id: payment.id, status: "PENDING" }, data: { status: "FAILED" } });
      result = `error: ${String(err)}`;
      console.error("[card-renewal] charge failed:", merchantTransactionId, err);
    }

    if (result.startsWith("declined") || result.startsWith("error")) {
      if (attempt >= MAX_AUTO_RENEW_ATTEMPTS) {
        await notifyFinalFailure(s.user.email, s.user.name, price.total, appUrl).catch((err) =>
          console.error("[card-renewal] failure email failed:", err),
        );
      }
    }
    outcomes.push({ email: s.user.email, daysLeft, attempt, result });
  }

  return { today, dryRun, outcomes };
}

async function notifyFinalFailure(email: string, name: string, amount: number, appUrl: string) {
  const resend = new Resend(process.env.RESEND_API_KEY);
  const from = process.env.RESEND_FROM_EMAIL ?? "noreply@smartstay.ba";
  const firstName = name.trim().split(/\s+/)[0] ?? "";
  const km = `${amount.toFixed(2).replace(".", ",")} KM`;
  await Promise.allSettled([
    resend.emails.send({
      from,
      to: email,
      replyTo: ADMIN_NOTIFY_EMAIL,
      subject: "SmartStay: automatska naplata karticom nije uspjela",
      html: `<p>Zdravo${firstName ? ` ${escapeHtml(firstName)}` : ""},</p>
<p>Pokušali smo naplatiti mjesečnu SmartStay pretplatu (${km}) sa vaše spremljene kartice, ali banka je odbila plaćanje (tri pokušaja).</p>
<p>Pretplatu možete obnoviti karticom ili virmanom ovdje: <a href="${appUrl}/dashboard/subscription">${appUrl}/dashboard/subscription</a></p>
<p>Pitanja? Samo odgovorite na ovaj email.</p>
<p>SmartStay tim</p>`,
    }),
    resend.emails.send({
      from,
      to: ADMIN_NOTIFY_EMAIL,
      subject: `Automatska naplata nije uspjela (3/3): ${email} — ${km}`,
      html: `<p>Kartica odbijena 3 puta za ${escapeHtml(email)} (${km}). Korisnik je dobio mail s linkom za ručnu obnovu.</p>`,
    }),
  ]);
}

function escapeHtml(s: string) {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}
