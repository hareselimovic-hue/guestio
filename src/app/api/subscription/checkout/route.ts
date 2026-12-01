import { NextRequest, NextResponse } from "next/server";
import { headers } from "next/headers";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { getAccountPrice } from "@/lib/account-price";
import { createDebitTransaction } from "@/lib/bankart";
import { REGISTER_PREFIX } from "@/lib/card-renewal";

export const dynamic = "force-dynamic";

// Save/update billing address, required once before the first card payment.
export async function PUT(req: NextRequest) {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { billingName, billingAddress, billingCity, billingPostcode, billingIdBroj } = await req.json();
  if (!billingName?.trim() || !billingAddress?.trim() || !billingCity?.trim() || !billingPostcode?.trim()) {
    return NextResponse.json({ error: "Popunite ime/naziv, adresu, grad i poštanski broj." }, { status: 400 });
  }

  const billing = {
    billingName: billingName.trim(),
    billingAddress: billingAddress.trim(),
    billingCity: billingCity.trim(),
    billingPostcode: billingPostcode.trim(),
    billingIdBroj: typeof billingIdBroj === "string" && billingIdBroj.trim() ? billingIdBroj.trim() : null,
  };
  const subscription = await prisma.subscription.upsert({
    where: { userId: session.user.id },
    update: billing,
    create: { userId: session.user.id, validUntil: new Date(), ...billing },
  });

  return NextResponse.json({ subscription });
}

// Create a Bankart debit transaction for a monthly subscription renewal.
export async function POST(req: NextRequest) {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  // Body is optional (older clients send none): { saveCard: true } = store the card for monthly auto-renewal
  const body = (await req.json().catch(() => null)) as { saveCard?: unknown } | null;
  const saveCard = body?.saveCard === true;

  const subscription = await prisma.subscription.findUnique({ where: { userId: session.user.id } });
  if (!subscription?.billingName || !subscription.billingAddress || !subscription.billingCity || !subscription.billingPostcode) {
    return NextResponse.json({ error: "Prvo popunite podatke za naplatu." }, { status: 400 });
  }

  // Apartments by count + each hotel by its room package (same prices as smartstay.ba)
  const price = await getAccountPrice(session.user.id);
  const merchantTransactionId = `${saveCard ? REGISTER_PREFIX : "SUB-"}${session.user.id}-${Date.now()}`;

  await prisma.payment.create({
    data: {
      userId: session.user.id,
      merchantTransactionId,
      propertyCount: price.propertyCount,
      planLabel: price.label,
      amount: price.total,
      currency: "BAM",
      status: "PENDING",
    },
  });

  const appUrl = process.env.NEXT_PUBLIC_APP_URL ?? "https://app.smartstay.ba";

  try {
    const { redirectUrl } = await createDebitTransaction({
      merchantTransactionId,
      amount: price.total.toFixed(2),
      currency: "BAM",
      successUrl: `${appUrl}/dashboard/subscription/checkout/result?status=success`,
      cancelUrl: `${appUrl}/dashboard/subscription/checkout/result?status=cancel`,
      errorUrl: `${appUrl}/dashboard/subscription/checkout/result?status=error`,
      callbackUrl: `${appUrl}/api/subscription/checkout/callback`,
      description: `SmartStay pretplata — ${price.label}`.slice(0, 120),
      language: "bs",
      withRegister: saveCard,
      customer: {
        email: session.user.email,
        firstName: subscription.billingName.split(" ")[0],
        lastName: subscription.billingName.split(" ").slice(1).join(" ") || subscription.billingName,
        billingAddress1: subscription.billingAddress,
        billingCity: subscription.billingCity,
        billingPostcode: subscription.billingPostcode,
        billingCountry: subscription.billingCountry,
      },
    });

    return NextResponse.json({ redirectUrl });
  } catch (err) {
    await prisma.payment.update({
      where: { merchantTransactionId },
      data: { status: "FAILED" },
    });
    console.error("[subscription/checkout] Bankart error:", err);
    return NextResponse.json({ error: "Plaćanje trenutno nije dostupno. Pokušajte ponovo kasnije." }, { status: 502 });
  }
}
