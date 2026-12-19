import Anthropic from "@anthropic-ai/sdk";
import { after } from "next/server";
import { Resend } from "resend";
import { ADMIN_EMAIL } from "@/lib/features";

/**
 * "AI is down" alarm. Every place that calls Claude reports its failure here: it is logged, and the admin
 * gets an email, at most one per kind of failure per 6 hours (same window as the Resend idempotency key,
 * so parallel Vercel instances don't each send their own).
 * The email only says what failed and where: never the guest's question, the prompt or the model's output.
 */

const WINDOW_MS = 6 * 3_600_000;

type Kind = "credit" | "key" | "busy" | "other";

const TEXT: Record<Kind, { subject: string; what: string }> = {
  credit: { subject: "AI ne radi: nema kredita", what: "Anthropic nalog aplikacije nema kredita. Dok se ne dopuni (Anthropic Console → Billing), AI u aplikaciji ne radi." },
  key: { subject: "AI ne radi: problem s API ključem", what: "Anthropic odbija API ključ aplikacije (nedostaje, pogrešan je ili ugašen). Dok se ne ispravi, AI u aplikaciji ne radi." },
  busy: { subject: "AI greška: servis nedostupan ili preopterećen", what: "Anthropic nije odgovorio ili je preopterećen. Često prođe samo od sebe; ako mail stigne ponovo, treba provjeriti." },
  other: { subject: "AI greška: zahtjev nije uspio", what: "AI zahtjev je pao ili je odgovor bio neupotrebljiv. Može biti jednokratno; ako mail stigne ponovo, treba provjeriti." },
};

function classify(err: unknown): Kind {
  const msg = err instanceof Error ? err.message : String(err);
  if (/credit balance|billing_error/i.test(msg)) return "credit";
  if (/authentication method/i.test(msg)) return "key"; // the SDK itself, when no key is set
  if (!(err instanceof Anthropic.APIError)) return "other";
  if (err.status === 401 || err.status === 403) return "key";
  if (err.status === undefined || err.status === 429 || err.status >= 500) return "busy";
  return "other";
}

/** Window in which this instance already sent the alarm, per kind of failure */
const sentIn = new Map<Kind, number>();

async function sendAlert(kind: Kind, where: string, status: number | undefined) {
  const bucket = Math.floor(Date.now() / WINDOW_MS);
  if (sentIn.get(kind) === bucket) return;
  if (!process.env.RESEND_API_KEY || process.env.NODE_ENV !== "production") return;
  sentIn.set(kind, bucket);
  try {
    const t = TEXT[kind];
    const { error } = await new Resend(process.env.RESEND_API_KEY).emails.send({
      from: process.env.RESEND_FROM_EMAIL ?? "noreply@smartstay.ba",
      to: ADMIN_EMAIL,
      subject: t.subject,
      html: `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;max-width:520px;margin:0 auto;padding:24px;color:#262626;">
<p style="margin:0 0 12px;font-size:20px;font-weight:700;">${t.subject}</p>
<p style="margin:0 0 12px;font-size:15px;line-height:1.6;">${t.what}</p>
<p style="margin:0 0 12px;font-size:15px;line-height:1.6;"><b>Gdje je puklo:</b> ${where}${status ? ` (HTTP ${status})` : ""}</p>
<p style="margin:0 0 12px;font-size:15px;line-height:1.6;">AI koriste: chat asistent za goste, prevodi vodiča i čitanje oglasa u vodič.</p>
<p style="margin:0;font-size:12px;color:#9A9A95;">Za istu vrstu greške stiže najviše jedan mail u 6 sati. Detalji su u Vercel logu, traži „[ai]“.</p>
</div>`,
    }, { idempotencyKey: `ai-alert-${kind}-${bucket}` });
    // Another instance already sent this window's email → nothing to do
    if (error && !error.name.includes("idempotent_request")) throw new Error(error.message);
  } catch (e) {
    sentIn.delete(kind); // not sent: the next failure tries again
    console.error("[ai] alert email failed:", e);
  }
}

/** Logs a failed AI call and alerts the admin after the response is sent. Never throws, never waits. `where` is a fixed label, no user data. */
export function reportAiError(where: string, err: unknown): void {
  try {
    const kind = classify(err);
    console.error(`[ai] ${where} failed (${kind}):`, err);
    const status = err instanceof Anthropic.APIError ? err.status : undefined;
    const send = () => sendAlert(kind, where, status);
    try {
      after(send);
    } catch {
      void send(); // outside a request
    }
  } catch (e) {
    console.error("[ai] alert failed:", e);
  }
}
