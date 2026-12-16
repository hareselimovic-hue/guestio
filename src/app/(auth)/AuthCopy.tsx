"use client";

import { usePathname, useSearchParams } from "next/navigation";

// The auth layout is a Server Component (no searchParams), so the framing copy that depends on the
// query string lives here. Owners claiming a ready-made outreach guide (/register?redirect=/preuzmi/…)
// see it in Bosnian, same as the form; everyone else keeps English. Wrap in <Suspense> (useSearchParams).

const TAGLINE_EN = "Guest guides made simple";
const TAGLINE_BS = "Digitalni vodič za vaše goste";

function useClaimBs() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  return pathname === "/register" && /^\/preuzmi\/[^/?#]+/.test(searchParams.get("redirect") ?? "");
}

// Suspense fallbacks (English, same as before)
export function AuthTaglineEn() {
  return <>{TAGLINE_EN}</>;
}

export function AuthTagline() {
  return <>{useClaimBs() ? TAGLINE_BS : TAGLINE_EN}</>;
}

export function AuthQuoteEn() {
  return <>&ldquo;Everything your guest needs —<br />in one link.&rdquo;</>;
}

export function AuthQuote() {
  return useClaimBs() ? <>&ldquo;Sve što gost treba —<br />u jednom linku.&rdquo;</> : <AuthQuoteEn />;
}
