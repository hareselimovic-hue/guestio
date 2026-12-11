import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { cardLabelFromCallback, verifyCallbackSignature } from "@/lib/bankart";
import {
  MAX_AUTO_RENEW_ATTEMPTS,
  notifyFinalFailure,
  RECURRING_PREFIX,
  REGISTER_PREFIX,
  saveRegisteredCard,
  settleCardPayment,
} from "@/lib/card-renewal";

export const dynamic = "force-dynamic";

// Server-to-server postback from Bankart with the transaction result.
export async function POST(req: NextRequest) {
  const rawBody = await req.text();

  const verified = verifyCallbackSignature({
    rawBody,
    signatureHeader: req.headers.get("x-signature"),
    contentType: req.headers.get("content-type"),
    dateHeader: req.headers.get("date"),
    path: req.nextUrl.pathname,
  });

  if (!verified) {
    return new NextResponse("Invalid signature", { status: 401 });
  }

  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return new NextResponse("Invalid JSON", { status: 400 });
  }

  const merchantTransactionId = payload.merchantTransactionId as string | undefined;
  const transactionType = String(payload.transactionType ?? "");
  // Bankart callback field is `result`: OK (final success) | ERROR (final failure) | PENDING (not final yet).
  const result = String(payload.result ?? "");
  const bankartUuid = (payload.uuid as string | undefined) ?? null;

  // Refunds, chargebacks etc. also arrive here — they must never extend a subscription.
  if (transactionType !== "DEBIT") {
    console.warn("[bankart callback] non-debit notification acknowledged, no action:", transactionType, result, merchantTransactionId);
    return ack();
  }

  if (!merchantTransactionId) {
    return new NextResponse("Missing merchantTransactionId", { status: 400 });
  }

  const payment = await prisma.payment.findUnique({
    where: { merchantTransactionId },
    include: { user: { select: { email: true } } },
  });
  if (!payment) {
    console.error("[bankart callback] unknown merchantTransactionId:", merchantTransactionId);
    return new NextResponse("Unknown transaction", { status: 404 });
  }

  if (result === "PENDING") {
    return ack();
  }

  if (result !== "OK") {
    const failed = await prisma.payment.updateMany({
      where: { id: payment.id, status: "PENDING" },
      data: { status: "FAILED", bankartUuid },
    });
    console.warn("[bankart callback] payment failed:", merchantTransactionId, payload.code, payload.message);

    // Async decline of the last automatic charge in the period → same "naplata nije uspjela" email as
    // the cron's synchronous path. Only if THIS call flipped PENDING → FAILED (count 1), so duplicate
    // callbacks or the cron having already marked it FAILED (and emailed) can't send it twice.
    if (failed.count > 0 && merchantTransactionId.startsWith(RECURRING_PREFIX)) {
      try {
        const sub = await prisma.subscription.findUnique({
          where: { userId: payment.userId },
          select: { validUntil: true, autoRenewFor: true, autoRenewAttempts: true, user: { select: { email: true, name: true } } },
        });
        if (
          sub &&
          sub.autoRenewAttempts >= MAX_AUTO_RENEW_ATTEMPTS &&
          sub.autoRenewFor?.getTime() === sub.validUntil.getTime()
        ) {
          const appUrl = process.env.NEXT_PUBLIC_APP_URL ?? "https://app.smartstay.ba";
          await notifyFinalFailure(sub.user.email, sub.user.name, payment.amount, appUrl);
        }
      } catch (err) {
        console.error("[bankart callback] failure email failed:", err);
      }
    }
    return ack();
  }

  const paidAmount = Number(payload.amount);
  if (payload.currency !== payment.currency || !(Math.abs(paidAmount - payment.amount) < 0.005)) {
    // Money moved but doesn't match what we charged — never auto-extend; leave PENDING for manual review.
    console.error("[bankart callback] amount/currency mismatch, NOT extending subscription", {
      merchantTransactionId,
      expected: `${payment.amount} ${payment.currency}`,
      received: `${payload.amount} ${payload.currency}`,
    });
    return ack();
  }

  // Claims the PENDING row atomically (duplicate callbacks / the cron's own FINISHED handling can't
  // extend twice), extends the subscription and sends the invoice.
  const period = await settleCardPayment(payment.id, bankartUuid);

  // First payment with "automatska naplata" ticked: its uuid is the registration for later charges
  if (period && bankartUuid && merchantTransactionId.startsWith(REGISTER_PREFIX)) {
    try {
      await saveRegisteredCard(payment.userId, bankartUuid, cardLabelFromCallback(payload));
    } catch (err) {
      console.error("[bankart callback] saving card failed:", err);
    }
  }

  return ack();
}

// Bankart requires HTTP 200 with body "OK"; anything else makes it retry the notification.
function ack() {
  return new NextResponse("OK", { status: 200, headers: { "Content-Type": "text/plain" } });
}
