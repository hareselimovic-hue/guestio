import { NextRequest, NextResponse } from "next/server";
import { runCardRenewals } from "@/lib/card-renewal";

export const dynamic = "force-dynamic";

/**
 * GET/POST /api/cron/card-renewal  (Authorization: Bearer CRON_SECRET, ?dryRun=1)
 * Daily automatic monthly charge on stored cards (Bankart card-on-file): 1 day before expiry,
 * retry on the expiry day and the day after. NOT in vercel.json (Hobby plan: 2 crons) — the daily run
 * happens inside /api/cron/subscription-expiry; this endpoint is for manual runs and ?dryRun=1 checks.
 */
export async function GET(req: NextRequest) {
  return POST(req);
}

export async function POST(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const dryRun = req.nextUrl.searchParams.get("dryRun") === "1";
  const result = await runCardRenewals({ dryRun });
  return NextResponse.json(result);
}
