import { NextResponse } from "next/server";
import { headers } from "next/headers";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { deregisterCard } from "@/lib/bankart";

export const dynamic = "force-dynamic";

/**
 * DELETE /api/subscription/auto-renew — "Otkaži automatsku naplatu".
 * Stops monthly charges immediately (DB first), then removes the stored card at Bankart (best effort).
 * The current period stays paid; turning it back on = next card payment with the box ticked.
 */
export async function DELETE() {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const sub = await prisma.subscription.findUnique({ where: { userId: session.user.id } });
  if (!sub) return NextResponse.json({ error: "Pretplata ne postoji." }, { status: 404 });

  const registrationId = sub.bankartRegistrationId;
  await prisma.subscription.update({
    where: { userId: session.user.id },
    data: { autoRenew: false, bankartRegistrationId: null, cardLabel: null, autoRenewFor: null, autoRenewAttempts: 0 },
  });

  if (registrationId) {
    try {
      await deregisterCard({ merchantTransactionId: `DEREG-${session.user.id}-${Date.now()}`, referenceUuid: registrationId });
    } catch (err) {
      // Card is already unusable for us (id deleted from DB); log for manual cleanup at Bankart
      console.error("[auto-renew] Bankart deregister failed:", registrationId, err);
    }
  }

  return NextResponse.json({ autoRenew: false });
}
