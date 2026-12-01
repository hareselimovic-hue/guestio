"use client";

import { useState } from "react";
import { RefreshCw, Loader2 } from "lucide-react";

/** Shown while a card is stored for monthly automatic renewal; lets the user cancel it. */
export default function AutoRenewCard({ cardLabel, nextChargeDate, amount }: {
  cardLabel: string | null;
  /** DD.MM.YYYY. — one day before the current period ends */
  nextChargeDate: string;
  amount: number;
}) {
  const [active, setActive] = useState(true);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function cancel() {
    setError("");
    setBusy(true);
    try {
      const res = await fetch("/api/subscription/auto-renew", { method: "DELETE" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? "Otkazivanje nije uspjelo.");
      setActive(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Otkazivanje nije uspjelo.");
    } finally {
      setBusy(false);
      setConfirming(false);
    }
  }

  if (!active) {
    return (
      <div className="bg-white rounded-2xl border border-line px-6 py-5 text-sm text-ink-2">
        Automatska naplata je otkazana i kartica je uklonjena. Trenutni period ostaje plaćen; sljedeći put obnovite ručno.
      </div>
    );
  }

  return (
    <div className="bg-white rounded-2xl border border-line p-6 space-y-3">
      <div className="flex items-center gap-2">
        <RefreshCw className="w-5 h-5 text-green-600" />
        <p className="font-semibold text-ink">Automatska naplata je uključena</p>
      </div>
      <p className="text-sm text-ink-2">
        {cardLabel ?? "Spremljena kartica"} · sljedeća naplata <strong className="text-ink">{nextChargeDate}</strong>{" "}
        (oko {amount.toFixed(2).replace(".", ",")} KM, po broju objekata tog dana). Fakturu dobijate na email.
      </p>
      {error && <p className="text-sm text-red-600 bg-red-50 rounded-lg px-3 py-2">{error}</p>}
      {confirming ? (
        <div className="flex flex-col sm:flex-row gap-2">
          <button
            onClick={cancel}
            disabled={busy}
            className="flex-1 inline-flex items-center justify-center gap-2 bg-red-600 hover:bg-red-700 disabled:opacity-60 text-white font-semibold text-sm px-4 py-2.5 rounded-xl"
          >
            {busy && <Loader2 className="w-4 h-4 animate-spin" />}
            Da, otkaži automatsku naplatu
          </button>
          <button
            onClick={() => setConfirming(false)}
            disabled={busy}
            className="flex-1 border border-line hover:bg-canvas text-ink font-semibold text-sm px-4 py-2.5 rounded-xl"
          >
            Ne, zadrži
          </button>
        </div>
      ) : (
        <button onClick={() => setConfirming(true)} className="text-sm font-medium text-ink-2 hover:text-ink underline">
          Otkaži automatsku naplatu
        </button>
      )}
    </div>
  );
}
