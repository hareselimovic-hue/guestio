"use client";

import { Suspense, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { signUp } from "@/lib/auth-client";
import { trackProspect } from "@/components/ProspectTracker";
import { HOTELS_PUBLIC } from "@/lib/features";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PasswordInput } from "@/components/ui/password-input";
import { Label } from "@/components/ui/label";

function RegisterForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [name, setName] = useState("");
  // Prefilled when coming from the smartstay.ba landing page ("Kreiraj nalog" after leaving the email)
  const [email, setEmail] = useState(searchParams.get("email") ?? "");
  const [password, setPassword] = useState("");
  const [accountType, setAccountType] = useState<"APARTMENT" | "HOTEL">(searchParams.get("type") === "hotel" ? "HOTEL" : "APARTMENT");
  const [hotelName, setHotelName] = useState("");
  // Invited team members join an existing workspace, and owners claiming a ready-made guide (/preuzmi/…)
  // get theirs moved over — no apartment/hotel choice and no new hotel for either
  const redirectPath = searchParams.get("redirect") ?? "";
  const isInvite = redirectPath.startsWith("/invite/") || redirectPath.startsWith("/preuzmi/");
  // Apartment/Hotel choice only once hotel mode is public; until then the hotels page
  // links here with ?type=hotel (the server only grants hotel mode to hotel-page leads)
  const showTypeChoice = HOTELS_PUBLIC && !isInvite;
  const isHotel = showTypeChoice ? accountType === "HOTEL" : !isInvite && searchParams.get("type") === "hotel";
  const [error, setError] = useState("");
  const [userExists, setUserExists] = useState(false);
  const [loading, setLoading] = useState(false);

  // Only same-site paths — never an external URL from the query string
  const redirect =
    redirectPath.startsWith("/") && !redirectPath.startsWith("//") && !redirectPath.includes("\\") ? redirectPath : null;

  // Owner claiming a ready-made outreach guide (/preuzmi/<token>): the form speaks Bosnian and names the guide
  const claimToken = redirectPath.match(/^\/preuzmi\/([^/?#]+)/)?.[1] ?? null;
  const bs = claimToken !== null;
  const [guideName, setGuideName] = useState("");
  useEffect(() => {
    if (!claimToken) return;
    fetch(`/api/prospects/claim/${claimToken}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { name?: string } | null) => { if (d?.name) setGuideName(d.name); })
      .catch(() => {});
  }, [claimToken]);

  // Existing users sign in instead and come back to the same place (the claim page takes the guide over)
  const loginParams = new URLSearchParams();
  if (redirect) loginParams.set("redirect", redirect);
  if (email) loginParams.set("email", email);
  const loginQuery = loginParams.toString();
  const loginHref = loginQuery ? `/login?${loginQuery}` : "/login";

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setUserExists(false);
    setLoading(true);
    if (claimToken) trackProspect(claimToken, "register_submit");

    // callbackURL lets the server recognise workspace invites (/invite/<token>) — invited team members
    // may register without being on the whitelist
    // Name is optional when claiming a guide — fall back to the guide name or the email's local part
    // (never empty: the email field is required and type="email")
    const signUpName = bs ? name.trim() || guideName || email.split("@")[0] : name;
    const { error } = await signUp.email({ name: signUpName, email, password, ...(redirect ? { callbackURL: redirect } : {}) });

    if (error) {
      const code = String((error as { code?: unknown }).code ?? "");
      if (bs && (code.startsWith("USER_ALREADY_EXISTS") || /already exists/i.test(error.message ?? ""))) {
        setUserExists(true);
      } else if (bs) {
        setError(`Otvaranje naloga nije uspjelo. Pokušajte ponovo ili nam pišite na info@smartstay.ba.${error.message ? ` (${error.message})` : ""}`);
      } else {
        setError(error.message ?? "Registration failed. Please try again.");
      }
      setLoading(false);
      return;
    }

    // Signed in right after signup — hotels: remember the type, create the hotel and open its guide.
    // Best-effort: if anything fails, the dashboard's "Create your hotel" step picks it up.
    if (isHotel) {
      try {
        const acc = await fetch("/api/account", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ accountType: "HOTEL" }),
        });
        if (!acc.ok) throw new Error("no hotel access");
        const res = await fetch("/api/properties", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: hotelName.trim(), kind: "HOTEL" }),
        });
        if (res.ok) {
          const hotel = await res.json();
          router.push(`/dashboard/hotel?property=${hotel.id}&tab=guide`);
          return;
        }
      } catch {}
    }

    router.push(redirect ?? "/dashboard");
  }

  return (
    <div>
      <div className="mb-8">
        <h1 className="text-2xl font-bold text-ink mb-1">
          {bs ? "Otvorite nalog i preuzmite vodič" : isHotel && !showTypeChoice ? "Create your hotel account" : "Create an account"}
        </h1>
        {bs && guideName && <p className="text-navy font-semibold mb-1">Vodič: {guideName}</p>}
        <p className="text-ink-2 text-sm">
          {bs
            ? "Vodič prelazi na vaš nalog sa svim sadržajem. Prvih 30 dana besplatno."
            : isHotel && !showTypeChoice ? "Hotel guide, room QR codes and reception requests — 30 days free" : "Start creating digital guides for your guests"}
        </p>
      </div>

      <form onSubmit={handleSubmit} className="space-y-5">
        {showTypeChoice && <div className="space-y-1.5">
          <Label className="text-ink font-medium text-sm">I manage</Label>
          <div className="grid grid-cols-2 gap-2">
            {([
              ["APARTMENT", "Apartments", "Holiday rentals, one guide per place"],
              ["HOTEL", "Hotel", "Rooms, reception requests, room service"],
            ] as const).map(([value, title, sub]) => (
              <button
                key={value}
                type="button"
                onClick={() => setAccountType(value)}
                className={`text-left rounded-xl border-2 px-3 py-2.5 transition-colors ${
                  accountType === value ? "border-orange bg-orange-50/60" : "border-line hover:border-line-strong"
                }`}
              >
                <p className="text-sm font-semibold text-ink">{title}</p>
                <p className="text-xs text-ink-2 leading-snug mt-0.5">{sub}</p>
              </button>
            ))}
          </div>
        </div>}

        {isHotel && (
          <div className="space-y-1.5">
            <Label htmlFor="hotelName" className="text-ink font-medium text-sm">
              Hotel name
            </Label>
            <Input
              id="hotelName"
              type="text"
              placeholder="e.g. Grand Hotel"
              value={hotelName}
              onChange={(e) => setHotelName(e.target.value)}
              required
              className="border-line focus:border-navy h-11"
            />
          </div>
        )}

        <div className="space-y-1.5">
          <Label htmlFor="name" className="text-ink font-medium text-sm">
            {bs ? "Ime i prezime (neobavezno)" : "Full name"}
          </Label>
          <Input
            id="name"
            type="text"
            placeholder={bs ? "Ime Prezime" : "John Smith"}
            value={name}
            onChange={(e) => setName(e.target.value)}
            required={!bs}
            className="border-line focus:border-navy h-11"
          />
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="email" className="text-ink font-medium text-sm">
            {bs ? "Email" : "Email address"}
          </Label>
          <Input
            id="email"
            type="email"
            placeholder={bs ? "vi@email.com" : "you@email.com"}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
            className="border-line focus:border-navy h-11"
          />
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="password" className="text-ink font-medium text-sm">
            {bs ? "Lozinka (najmanje 8 znakova)" : "Password"}
          </Label>
          <PasswordInput
            id="password"
            autoComplete="new-password"
            placeholder={bs ? "Najmanje 8 znakova" : "Minimum 8 characters"}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
            minLength={8}
            className="border-line focus:border-navy h-11"
          />
        </div>

        {userExists && (
          <p className="text-sm text-red-600 bg-red-50 px-3 py-2 rounded-md">
            Nalog s ovim emailom već postoji.{" "}
            <Link href={loginHref} className="font-semibold underline">
              Prijavite se
            </Link>{" "}
            i vodič prelazi na taj nalog.
          </p>
        )}

        {error && (
          <p className="text-sm text-red-600 bg-red-50 px-3 py-2 rounded-md">
            {error}
          </p>
        )}

        {bs && (
          <p className="text-xs text-ink-2">
            Bez kartice. Nakon 30 dana ništa ne plaćate ako ne nastavite.
          </p>
        )}

        <Button
          type="submit"
          disabled={loading}
          className="w-full bg-orange hover:bg-orange-dark text-white font-semibold h-11"
        >
          {bs
            ? loading ? "Otvaramo nalog…" : "Otvori nalog i preuzmi vodič"
            : loading ? "Creating account..." : "Create account"}
        </Button>
      </form>

      <p className="text-sm text-ink-2 text-center mt-6">
        {bs ? "Imate nalog?" : "Already have an account?"}{" "}
        <Link href={loginHref} className="text-orange font-medium hover:underline">
          {bs ? "Prijavite se" : "Sign in"}
        </Link>
      </p>
    </div>
  );
}

export default function RegisterPage() {
  return (
    <Suspense>
      <RegisterForm />
    </Suspense>
  );
}
