"use client";

// Einstellungen → Telefon: zwei Schalter je Person (Migration 0056).
// Wirkt nur auf den eigenen Call-Modus, nicht auf das Team.

import { useState, useTransition } from "react";
import { Toggle } from "@/components/ui/Toggle";
import { setTelefonSchalter } from "@/app/actions/telefonSchalter";
import type { TelefonSchalter, TelefonSchalterKey } from "@/lib/telefonSchalter";

const ZEILEN: { key: TelefonSchalterKey; titel: string; text: string }[] = [
  {
    key: "rueckruf",
    titel: "Rückruf",
    text: "Knopf „Rückruf“ im Call-Modus (Taste 5): Termin für den nächsten Anruf festlegen, der Lead steht dann zur Uhrzeit vorn in der Warteschlange.",
  },
  {
    key: "gatekeeper",
    titel: "Gatekeeper und Entscheider",
    text: "Abfragen „Gatekeeper erreicht?“ und „Entscheider erreicht?“ auf der Lead-Karte. Beides freiwillig.",
  },
];

export function TelefonSchalterKarte({ start, verfuegbar }: { start: TelefonSchalter; verfuegbar: boolean }) {
  const [werte, setWerte] = useState<TelefonSchalter>(start);
  const [meldung, setMeldung] = useState<{ text: string; fehler?: boolean } | null>(null);
  const [pending, startTransition] = useTransition();

  function umschalten(key: TelefonSchalterKey, an: boolean) {
    const vorher = werte;
    setWerte({ ...werte, [key]: an });
    setMeldung(null);
    startTransition(async () => {
      const res = await setTelefonSchalter(key, an);
      if (res.error) {
        setWerte(vorher);
        setMeldung({ text: res.error, fehler: true });
      }
    });
  }

  return (
    <div className="ts-karte">
      {!verfuegbar && (
        <div role="note" className="mv-meldung" data-fehler>
          Noch nicht freigeschaltet: Migration 0056 fehlt. Bis dahin bleibt der Call-Modus ohne Rückruf und Gatekeeper.
        </div>
      )}
      {ZEILEN.map((z) => (
        <div key={z.key} className="ts-zeile">
          <div className="ts-text">
            <strong>{z.titel}</strong>
            <span>{z.text}</span>
          </div>
          <Toggle
            checked={werte[z.key]}
            onChange={(an) => umschalten(z.key, an)}
            disabled={!verfuegbar || pending}
            label={`${z.titel} im Call-Modus`}
          />
        </div>
      ))}
      <p className="ts-hinweis">Gilt nur für dich. Jedes Mitglied schaltet für sich selbst.</p>
      {meldung && (
        <div role="alert" className="mv-meldung" data-fehler={meldung.fehler || undefined}>
          {meldung.text}
        </div>
      )}
    </div>
  );
}
