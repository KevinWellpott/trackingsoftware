// Die Filterleiste in „Heute“ (/nachfassen, 04.12.2026) — die Regeln, ohne
// Datenbank und ohne React.
//
// Fünf Achsen, jede optional:
//   Art      Erstgespräch · Closing · Rückruf · Lead (LinkedIn/Telefon aus der Wiedervorlage)
//   Stand    Ergebnis fehlt · Kein Termin · Abgesagt · No-Show · Erschienen · Nachfassen
//   Kontakt  Noch keiner · Zuletzt nicht erreicht · Zuletzt erreicht · Aufgeben vorgeschlagen
//   Person   nur in „Ganze Organisation“
//   Grund    nur in der Wiedervorlage (Recycling-Grund)
//   Markierung  In Absprache · Wichtig · Wartet · Angebot raus (14.12., eigene
//            oder der Organisation — src/lib/markierung.ts)
//
// Innerhalb einer Achse gilt ODER (No-Show ODER Nachfassen), zwischen den
// Achsen UND (Closing UND No-Show). Eine leere Achse filtert nichts.
//
// Der Filter SCHNEIDET nur, er rechnet nichts neu: Gruppe, Fälligkeit und
// „dran“ kommen unverändert aus src/lib/nachfassRegel.ts. Der Stand ist eine
// Lesart der Felder, die der Loader ohnehin liefert (`zustand`,
// `ergebnisFehlt`, `closingNachfassen`, `abgesagt`), keine zweite Ableitung
// des Termin-Zustands.

import { AUFGEBEN_AB_VERSUCHEN, versucheInFolge, type NachfassEintrag } from "@/lib/nachfassRegel";
import { RECYCLE_REASON_LABELS } from "@/lib/recycleCadence";
import type { TerminZustand } from "@/lib/dranRegel";
import { MARKIER_LABELS, MARKIER_LABEL_KURZ, labelsVon, type LeadMarkierungen, type MarkierLabel } from "@/lib/markierung";

export const FILTER_ART = ["setting", "closing", "rueckruf", "lead"] as const;
export type FilterArt = (typeof FILTER_ART)[number];

export const FILTER_STAND = ["ergebnis_fehlt", "kein_termin", "abgesagt", "no_show", "erschienen", "nachfassen"] as const;
export type FilterStand = (typeof FILTER_STAND)[number];

export const FILTER_KONTAKT = ["nie", "nicht_erreicht", "erreicht", "aufgeben"] as const;
export type FilterKontakt = (typeof FILTER_KONTAKT)[number];

export const ART_LABEL: Record<FilterArt, string> = {
  setting: "Erstgespräch",
  closing: "Closing",
  rueckruf: "Rückruf",
  lead: "Lead",
};

export const STAND_LABEL: Record<FilterStand, string> = {
  ergebnis_fehlt: "Ergebnis fehlt",
  kein_termin: "Kein Termin",
  abgesagt: "Abgesagt",
  no_show: "No-Show",
  erschienen: "Erschienen",
  nachfassen: "Nachfassen",
};

export const KONTAKT_LABEL: Record<FilterKontakt, string> = {
  nie: "Noch kein Kontakt",
  nicht_erreicht: "Zuletzt nicht erreicht",
  erreicht: "Zuletzt erreicht",
  aufgeben: `${AUFGEBEN_AB_VERSUCHEN}+ Versuche`,
};

export const FILTER_MARKIERUNG = MARKIER_LABELS;
export const MARKIERUNG_LABEL: Record<MarkierLabel, string> = MARKIER_LABEL_KURZ;

/** Schlüssel für „keine zuständige Person“ in der Personen-Achse. */
export const OHNE_PERSON = "ohne";

export type NachfassFilterAuswahl = {
  art: FilterArt[];
  stand: FilterStand[];
  kontakt: FilterKontakt[];
  person: string[];
  grund: string[];
  markierung: MarkierLabel[];
};

export const LEERER_FILTER: NachfassFilterAuswahl = { art: [], stand: [], kontakt: [], person: [], grund: [], markierung: [] };

export type FilterAchse = keyof NachfassFilterAuswahl;

/** Die URL-Parameter je Achse. */
export const FILTER_PARAM: Record<FilterAchse, string> = {
  art: "art",
  stand: "stand",
  kontakt: "kontakt",
  person: "person",
  grund: "grund",
  markierung: "markierung",
};

/** Was der Filter von einem Eintrag lesen muss — `NachfassAnzeige` erfüllt das. */
export type FilterbarerEintrag = NachfassEintrag & {
  zustand: TerminZustand | null;
  closingNachfassen: boolean;
  abgesagt: boolean;
  personId: string | null;
  recycle: { reason: string | null } | null;
  /** Fehlt bei Einträgen ohne geladene Markierungen — dann „nicht markiert“. */
  markierungen?: LeadMarkierungen | null;
};

// ── Lesarten eines Eintrags ───────────────────────────────────────────────

export function artVon(e: Pick<NachfassEintrag, "quelle" | "art">): FilterArt {
  if (e.quelle === "rueckruf") return "rueckruf";
  if (e.art === "setting") return "setting";
  if (e.art === "closing") return "closing";
  // LinkedIn-Kontakt oder toter Telefon-Lead aus der Wiedervorlage.
  return "lead";
}

/**
 * Der Stand eines Termins — dieselbe Reihenfolge wie das Badge der Zeile
 * (src/lib/nachfassenData.ts): Ergebnis fehlt vor Nachfassen vor Absage vor
 * dem Zustand. `null` für Rückrufe und Wiedervorlagen: Die haben keinen
 * Termin-Stand, ein gesetzter Stand-Filter blendet sie deshalb aus.
 */
export function standVon(e: FilterbarerEintrag): FilterStand | null {
  if (e.quelle !== "termin") return null;
  if (e.ergebnisFehlt) return "ergebnis_fehlt";
  if (e.closingNachfassen) return "nachfassen";
  if (e.abgesagt) return "abgesagt";
  if (e.zustand === "no_show") return "no_show";
  if (e.zustand === "show") return "erschienen";
  if (e.zustand === "offen") return "kein_termin";
  return null;
}

/**
 * Kontakt-Lage aus dem Protokoll des Eingangs (neuestes zuerst). „Aufgeben“
 * ist dieselbe Schwelle, ab der die Zeile selbst „aufgeben?“ vorschlägt —
 * ein Eintrag kann deshalb zugleich „Zuletzt nicht erreicht“ und „Aufgeben“
 * sein.
 */
export function kontaktVon(e: Pick<NachfassEintrag, "kontakte">): FilterKontakt[] {
  const neuester = e.kontakte[0];
  if (!neuester) return ["nie"];
  const out: FilterKontakt[] = [neuester.ergebnis === "erreicht" ? "erreicht" : "nicht_erreicht"];
  if (versucheInFolge(e.kontakte) >= AUFGEBEN_AB_VERSUCHEN) out.push("aufgeben");
  return out;
}

export function personVon(e: Pick<FilterbarerEintrag, "personId">): string {
  return e.personId ?? OHNE_PERSON;
}

export function grundVon(e: Pick<FilterbarerEintrag, "recycle">): string | null {
  return e.recycle ? e.recycle.reason ?? "sonstiges" : null;
}

export function grundLabel(code: string): string {
  return RECYCLE_REASON_LABELS[code] ?? code;
}

// ── Prüfen ────────────────────────────────────────────────────────────────

function passtAchse(e: FilterbarerEintrag, achse: FilterAchse, werte: readonly string[]): boolean {
  if (werte.length === 0) return true;
  switch (achse) {
    case "art":
      return werte.includes(artVon(e));
    case "stand": {
      const s = standVon(e);
      return s !== null && werte.includes(s);
    }
    case "kontakt":
      return kontaktVon(e).some((k) => werte.includes(k));
    case "person":
      return werte.includes(personVon(e));
    case "grund": {
      const g = grundVon(e);
      return g !== null && werte.includes(g);
    }
    case "markierung":
      return labelsVon(e.markierungen).some((l) => werte.includes(l));
  }
}

/** Passt der Eintrag? `ohne` lässt eine Achse aus — für die Zahlen an den Optionen. */
export function passtZuFilter(e: FilterbarerEintrag, f: NachfassFilterAuswahl, ohne?: FilterAchse): boolean {
  for (const achse of Object.keys(FILTER_PARAM) as FilterAchse[]) {
    if (achse === ohne) continue;
    if (!passtAchse(e, achse, f[achse])) return false;
  }
  return true;
}

export function filtere<T extends FilterbarerEintrag>(eintraege: readonly T[], f: NachfassFilterAuswahl): T[] {
  return istLeer(f) ? [...eintraege] : eintraege.filter((e) => passtZuFilter(e, f));
}

/**
 * Wie viele Einträge eine Option bringen würde — gerechnet mit allen ANDEREN
 * Achsen, so wie gefiltert ist. Die Zahl an „No-Show“ sagt damit, wie viele
 * Zeilen der Klick zeigt, nicht wie viele es insgesamt gibt.
 */
export function optionsZahlen<T extends FilterbarerEintrag>(
  eintraege: readonly T[],
  f: NachfassFilterAuswahl,
  achse: FilterAchse,
): Map<string, number> {
  const out = new Map<string, number>();
  const plus = (k: string) => out.set(k, (out.get(k) ?? 0) + 1);
  for (const e of eintraege) {
    if (!passtZuFilter(e, f, achse)) continue;
    switch (achse) {
      case "art":
        plus(artVon(e));
        break;
      case "stand": {
        const s = standVon(e);
        if (s) plus(s);
        break;
      }
      case "kontakt":
        for (const k of kontaktVon(e)) plus(k);
        break;
      case "person":
        plus(personVon(e));
        break;
      case "grund": {
        const g = grundVon(e);
        if (g) plus(g);
        break;
      }
      case "markierung":
        for (const l of labelsVon(e.markierungen)) plus(l);
        break;
    }
  }
  return out;
}

export function istLeer(f: NachfassFilterAuswahl): boolean {
  return (Object.keys(FILTER_PARAM) as FilterAchse[]).every((a) => f[a].length === 0);
}

export function aktiveAnzahl(f: NachfassFilterAuswahl): number {
  return (Object.keys(FILTER_PARAM) as FilterAchse[]).reduce((n, a) => n + f[a].length, 0);
}

export function umschalten(f: NachfassFilterAuswahl, achse: FilterAchse, wert: string): NachfassFilterAuswahl {
  const alt = f[achse] as string[];
  const neu = alt.includes(wert) ? alt.filter((w) => w !== wert) : [...alt, wert];
  return { ...f, [achse]: neu };
}

// ── Adresse ───────────────────────────────────────────────────────────────

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const GRUND = /^[a-z_]{1,40}$/;

function liste(raw: string | string[] | null | undefined): string[] {
  const s = Array.isArray(raw) ? raw.join(",") : raw ?? "";
  return [...new Set(s.split(",").map((v) => v.trim()).filter(Boolean))].slice(0, 30);
}

function nur<T extends string>(werte: string[], erlaubt: readonly T[]): T[] {
  return werte.filter((w): w is T => (erlaubt as readonly string[]).includes(w));
}

/**
 * Liest den Filter aus der Adresse. Unbekannte Werte fallen still weg — ein
 * alter Link soll die Seite öffnen, nicht abweisen. Der frühere Schalter
 * `?quelle=termin|rueckruf` wird auf die Art abgebildet.
 */
export function parseFilterAuswahl(sp: Record<string, string | string[] | undefined>): NachfassFilterAuswahl {
  const art = nur(liste(sp.art), FILTER_ART);
  if (art.length === 0) {
    const alt = Array.isArray(sp.quelle) ? sp.quelle[0] : sp.quelle;
    if (alt === "termin") art.push("setting", "closing");
    else if (alt === "rueckruf") art.push("rueckruf");
  }
  return {
    art,
    stand: nur(liste(sp.stand), FILTER_STAND),
    kontakt: nur(liste(sp.kontakt), FILTER_KONTAKT),
    person: liste(sp.person).filter((p) => p === OHNE_PERSON || UUID.test(p)),
    grund: liste(sp.grund).filter((g) => GRUND.test(g)),
    markierung: nur(liste(sp.markierung), FILTER_MARKIERUNG),
  };
}

/** Schreibt den Filter in eine Adresse; der alte `quelle`-Parameter fällt dabei weg. */
export function filterInUrl(url: URL, f: NachfassFilterAuswahl): void {
  url.searchParams.delete("quelle");
  for (const achse of Object.keys(FILTER_PARAM) as FilterAchse[]) {
    const p = FILTER_PARAM[achse];
    if (f[achse].length) url.searchParams.set(p, f[achse].join(","));
    else url.searchParams.delete(p);
  }
}

/**
 * Was davon in der aktuellen Ansicht wirkt. Der Stand gilt nur für Termine,
 * der Grund und die Art „Lead“ nur in der Wiedervorlage, „Rückruf“ nur
 * außerhalb, die Person nur in „Ganze Organisation“. Ein Wert, der hier nichts bewegen kann, bleibt in der
 * Adresse stehen (beim Zurückwechseln greift er wieder), filtert aber nicht:
 * Sonst wäre die Wiedervorlage nach „Stand: No-Show“ leer, ohne dass ein
 * sichtbarer Regler es erklärt.
 */
export function wirksamerFilter(
  f: NachfassFilterAuswahl,
  ansicht: { wiedervorlage: boolean; alle: boolean; markiert?: boolean },
): NachfassFilterAuswahl {
  return {
    // Rückrufe gibt es nur außerhalb der Wiedervorlage, Leads nur in ihr —
    // „Markiert“ zeigt alle Gruppen, dort gilt jede Art.
    art: ansicht.markiert ? f.art : f.art.filter((a) => (ansicht.wiedervorlage ? a !== "rueckruf" : a !== "lead")),
    stand: ansicht.wiedervorlage ? [] : f.stand,
    kontakt: f.kontakt,
    person: ansicht.alle ? f.person : [],
    grund: ansicht.wiedervorlage ? f.grund : [],
    markierung: f.markierung,
  };
}
