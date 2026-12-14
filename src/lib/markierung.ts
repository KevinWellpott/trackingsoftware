// Markierungen in „Heute“ (14.12.2026, Migration 0055) — die Regeln, ohne
// Datenbank und ohne React.
//
// Eine Markierung ist reine Information („In Absprache“, „Wartet auf
// Rückmeldung“ …). Sie ändert keine Fälligkeit, keine Gruppe und kein Badge
// und bleibt, bis jemand sie entfernt. Zwei Sichtbarkeiten:
//   privat        sieht nur, wer sie gesetzt hat
//   organisation  sieht jedes Mitglied, das den Lead sieht
// Je Lead höchstens eine Organisations-Markierung und je Person höchstens
// eine private (Eindeutigkeiten in 0055).
//
// Die Markierung folgt dem LEAD, nicht dem einzelnen Vorgang: Wer einen
// Rückruf markiert, sieht die Markierung später am Erstgespräch und am
// Closing dieses Leads. Dafür trägt jeder Eintrag seine Kette (eigener
// Vorgang zuerst, dann die Vorgänger); die nächstgelegene Markierung gewinnt.

import type { NachfassArt } from "@/lib/nachfassRegel";

export const MARKIER_LABELS = ["in_absprache", "wichtig", "wartet", "angebot"] as const;
export type MarkierLabel = (typeof MARKIER_LABELS)[number];

export const MARKIER_LABEL_TEXT: Record<MarkierLabel, string> = {
  in_absprache: "In Absprache",
  wichtig: "Wichtig",
  wartet: "Wartet auf Rückmeldung",
  angebot: "Angebot raus",
};

/** Kurzform für den Chip in der Zeile. */
export const MARKIER_LABEL_KURZ: Record<MarkierLabel, string> = {
  in_absprache: "In Absprache",
  wichtig: "Wichtig",
  wartet: "Wartet",
  angebot: "Angebot raus",
};

export type MarkierSichtbarkeit = "privat" | "organisation";

export const NOTIZ_MAX = 280;

export function istMarkierLabel(v: unknown): v is MarkierLabel {
  return typeof v === "string" && (MARKIER_LABELS as readonly string[]).includes(v);
}

export function istSichtbarkeit(v: unknown): v is MarkierSichtbarkeit {
  return v === "privat" || v === "organisation";
}

/** Eine Zeile aus `lead_markierungen`, wie der Loader sie liest. */
export type MarkierungRow = {
  id: string;
  setting_call_id: string | null;
  closing_call_id: string | null;
  contact_id: string | null;
  phone_lead_id: string | null;
  label: string;
  notiz: string | null;
  sichtbarkeit: string;
  created_by_user_id: string | null;
  updated_by_user_id: string | null;
  updated_at: string;
};

// Ein Literal (keine Verkettung) — nur so kann der Supabase-Client die Spalten typisieren.
export const MARKIERUNG_COLS =
  "id, setting_call_id, closing_call_id, contact_id, phone_lead_id, label, notiz, sichtbarkeit, created_by_user_id, updated_by_user_id, updated_at";

/** Was die Oberfläche von einer Markierung braucht. */
export type Markierung = {
  id: string;
  /** Der Vorgang, an dem sie hängt — bei geerbten ein Vorgänger. */
  art: NachfassArt;
  bezugId: string;
  label: MarkierLabel;
  notiz: string | null;
  sichtbarkeit: MarkierSichtbarkeit;
  /** Wer sie gesetzt hat. */
  vonName: string | null;
  /** Wer sie zuletzt geändert hat, falls jemand anderes. */
  geaendertVonName: string | null;
  geaendertAm: string;
  /** Hängt an einem Vorgänger (z. B. am Rückruf, aus dem das Erstgespräch wurde). */
  geerbt: boolean;
};

export type LeadMarkierungen = {
  organisation: Markierung | null;
  privat: Markierung | null;
};

export const KEINE_MARKIERUNG: LeadMarkierungen = { organisation: null, privat: null };

/** `${art}:${id}` der Zeile — derselbe Schlüssel wie im Eingang. */
export function markierungKey(r: Pick<MarkierungRow, "setting_call_id" | "closing_call_id" | "contact_id" | "phone_lead_id">): string | null {
  if (r.setting_call_id) return `setting:${r.setting_call_id}`;
  if (r.closing_call_id) return `closing:${r.closing_call_id}`;
  if (r.contact_id) return `contact:${r.contact_id}`;
  if (r.phone_lead_id) return `phone_lead:${r.phone_lead_id}`;
  return null;
}

function zerlege(key: string): { art: NachfassArt; id: string } | null {
  const i = key.indexOf(":");
  if (i < 0) return null;
  const art = key.slice(0, i);
  if (art !== "setting" && art !== "closing" && art !== "contact" && art !== "phone_lead") return null;
  return { art, id: key.slice(i + 1) };
}

/** Zeilen nach Schlüssel — ungültige (unbekanntes Label, kein Bezug) fallen still weg. */
export function nachKey(rows: readonly MarkierungRow[]): Map<string, MarkierungRow[]> {
  const out = new Map<string, MarkierungRow[]>();
  for (const r of rows) {
    if (!istMarkierLabel(r.label) || !istSichtbarkeit(r.sichtbarkeit)) continue;
    const key = markierungKey(r);
    if (!key) continue;
    const list = out.get(key) ?? [];
    list.push(r);
    out.set(key, list);
  }
  return out;
}

function anzeige(r: MarkierungRow, key: string, geerbt: boolean, nameById: ReadonlyMap<string, string>): Markierung | null {
  const z = zerlege(key);
  if (!z || !istMarkierLabel(r.label) || !istSichtbarkeit(r.sichtbarkeit)) return null;
  const von = r.created_by_user_id ? nameById.get(r.created_by_user_id) ?? null : null;
  const geaendert =
    r.updated_by_user_id && r.updated_by_user_id !== r.created_by_user_id ? nameById.get(r.updated_by_user_id) ?? null : null;
  return {
    id: r.id,
    art: z.art,
    bezugId: z.id,
    label: r.label,
    notiz: r.notiz?.trim() ? r.notiz.trim() : null,
    sichtbarkeit: r.sichtbarkeit,
    vonName: von,
    geaendertVonName: geaendert,
    geaendertAm: r.updated_at,
    geerbt,
  };
}

/**
 * Die Markierungen eines Eintrags. `kette` = Schlüssel des Eintrags selbst
 * zuerst, dann seine Vorgänger (Erstgespräch eines Closings, Telefon-Lead
 * oder LinkedIn-Kontakt eines Termins). Je Sichtbarkeit gewinnt die
 * nächstgelegene. Privat zählt nur, was `ich` gesetzt hat — die RLS lässt
 * ohnehin nichts anderes durch, das hier ist die zweite Sicherung.
 */
export function markierungenFuer(
  kette: readonly (string | null | undefined)[],
  byKey: ReadonlyMap<string, readonly MarkierungRow[]>,
  ich: string,
  nameById: ReadonlyMap<string, string>,
): LeadMarkierungen {
  const out: LeadMarkierungen = { organisation: null, privat: null };
  const schluessel = kette.filter((k): k is string => Boolean(k));
  schluessel.forEach((key, i) => {
    for (const r of byKey.get(key) ?? []) {
      if (r.sichtbarkeit === "organisation" && !out.organisation) out.organisation = anzeige(r, key, i > 0, nameById);
      if (r.sichtbarkeit === "privat" && r.created_by_user_id === ich && !out.privat) out.privat = anzeige(r, key, i > 0, nameById);
    }
  });
  return out;
}

export function istMarkiert(m: LeadMarkierungen | null | undefined): boolean {
  return Boolean(m && (m.organisation || m.privat));
}

/** Labels eines Eintrags (Organisation und privat) — für den Filter. */
export function labelsVon(m: LeadMarkierungen | null | undefined): MarkierLabel[] {
  if (!m) return [];
  const out: MarkierLabel[] = [];
  if (m.organisation) out.push(m.organisation.label);
  if (m.privat && !out.includes(m.privat.label)) out.push(m.privat.label);
  return out;
}

/**
 * Welche Markierungen eines Schlüssels von keinem Eintrag erfasst sind — die
 * stehen im Reiter „Markiert“ unter „Nicht in Heute“. `nurVon` = nur
 * Markierungen dieser Person (Ansicht „Meine“); `null` = alle sichtbaren
 * (Ansicht „Ganze Organisation“).
 */
export function ausserhalbKeys(
  byKey: ReadonlyMap<string, readonly MarkierungRow[]>,
  erfasst: ReadonlySet<string>,
  ich: string,
  nurVon: string | null,
): string[] {
  const out: string[] = [];
  for (const [key, rows] of byKey) {
    if (erfasst.has(key)) continue;
    const relevant = rows.some(
      (r) =>
        (r.sichtbarkeit === "privat" && r.created_by_user_id === ich) ||
        (r.sichtbarkeit === "organisation" && (nurVon === null || r.created_by_user_id === nurVon)),
    );
    if (relevant) out.push(key);
  }
  return out;
}

/** IDs je Art aus Schlüsseln — für die Nachschläge des Loaders. */
export function idsNachArt(keys: readonly string[]): Record<NachfassArt, string[]> {
  const out: Record<NachfassArt, string[]> = { setting: [], closing: [], contact: [], phone_lead: [] };
  for (const k of keys) {
    const z = zerlege(k);
    if (z) out[z.art].push(z.id);
  }
  return out;
}
