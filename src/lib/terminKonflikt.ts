// Liegt zu der Zeit schon ein Termin? — die Warnung beim Terminlegen im
// Power-Dialer (Wunsch 01.12.2026: „man soll eine Warnung bekommen, wenn zu
// der Zeit schon ein Termin liegt").
//
// Bewusst eine WARNUNG, keine Sperre: Zwei Termine zur selben Zeit sind
// meistens ein Versehen, aber nicht immer (ein Closing, das Simon führt,
// während Kevin ein Erstgespräch legt, ist dessen Kalender nicht).
//
// Rein und ohne DB, damit die Regel testbar bleibt; die Termine liefert
// `loadBelegteTermine()` (app/actions/terminKonflikt.ts).

import { berlinInputToIso, toBerlinSlot } from "@/lib/apptTime";
import { DURATION_MIN, type TerminKind } from "@/lib/termine";

export type BelegterTermin = {
  id: string;
  kind: TerminKind;
  /** Beginn, ISO-UTC. */
  at: string;
  /** Firma oder Name — was in der Warnung steht. */
  name: string | null;
  /** Telefon-Lead, aus dem ein Erstgespräch stammt (zum Ausnehmen beim Neu-Terminieren). */
  phoneLeadId?: string | null;
};

export type TerminKonflikt = BelegterTermin & {
  /** "10:00–10:30" in Berliner Zeit. */
  zeit: string;
};

function hhmm(min: number): string {
  const m = ((min % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

/**
 * Alle belegten Termine, die sich mit einem neuen Termin ab `berlinInput`
 * (datetime-local, Berliner Wandzeit) überschneiden. Ein Termin, der genau
 * endet, wenn der neue beginnt, ist KEINE Überschneidung (10:00–10:30 und
 * 10:30–11:00 liegen hintereinander).
 */
export function findeTerminKonflikte(
  berlinInput: string,
  belegt: readonly BelegterTermin[],
  opts: { kind?: TerminKind; ohnePhoneLeadId?: string | null } = {},
): TerminKonflikt[] {
  const iso = berlinInputToIso(berlinInput);
  if (!iso) return [];
  const start = Date.parse(iso);
  if (Number.isNaN(start)) return [];
  const ende = start + DURATION_MIN[opts.kind ?? "setting"] * 60_000;

  const treffer: TerminKonflikt[] = [];
  for (const t of belegt) {
    if (opts.ohnePhoneLeadId && t.phoneLeadId === opts.ohnePhoneLeadId) continue;
    const tStart = Date.parse(t.at);
    if (Number.isNaN(tStart)) continue;
    const tEnde = tStart + DURATION_MIN[t.kind] * 60_000;
    if (tStart < ende && start < tEnde) {
      const slot = toBerlinSlot(t.at);
      const zeit = slot ? `${hhmm(slot.startMin)}–${hhmm(slot.startMin + DURATION_MIN[t.kind])}` : "";
      treffer.push({ ...t, zeit });
    }
  }
  return treffer.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}
