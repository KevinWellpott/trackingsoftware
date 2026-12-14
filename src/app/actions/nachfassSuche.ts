"use server";

// Suche in „Heute“ (/nachfassen) — der Teil AUSSERHALB des Eingangs.
//
// Anlass (02.12.2026): Ein Lead war „in keiner Liste“ zu finden. Er stand im
// Eingang unter einem anderen Reiter — und hätte er gar nicht dort gestanden
// (Termin steht, tot, bei einem Kollegen), hätte die Seite dazu geschwiegen.
// Die Treffer IM Eingang filtert die Seite selbst aus den geladenen Zeilen
// (über alle Reiter). Diese Action beantwortet die zweite Frage: „Gibt es ihn
// überhaupt, und warum steht er nicht in ‚Heute‘?“
//
// Die Begründung rechnet mit denselben Bausteinen wie der Eingang
// (`terminZustand`, `istInArbeitsmenge`, `erinnererOf`,
// `heuteVorbeiOhneErgebnis`) — eine zweite Fassung von „steht in Heute“ wäre
// genau der Fehler, den docs §1 beschreibt.
//
// Fehler werden nie zu „nichts gefunden“ eingeebnet (Muster globalSearch):
// `failed` trägt die Unterscheidung in die Oberfläche.

//
// Die Begründung selbst steht seit 14.12.2026 in src/lib/nachfassBegruendung.ts
// — der Reiter „Markiert“ nutzt sie für markierte Leads außerhalb von „Heute“.

import { getAccessContext, listDataViewUsers, ownScopeFilter } from "@/lib/access";
import { berlinDateISO } from "@/lib/apptTime";
import {
  CLOSING_COLS,
  KONTAKT_COLS,
  LEAD_COLS,
  SETTING_COLS,
  begruende,
  type KontaktRow,
  type LeadRow,
  type NachfassSuchTreffer,
  type TerminRow,
} from "@/lib/nachfassBegruendung";
import { createClient } from "@/lib/supabase/server";
import { columnGroupLocker, likeValue, passtZuSuche, phoneSearchTerms, tokenize } from "@/lib/suchText";

export type { NachfassSuchTreffer } from "@/lib/nachfassBegruendung";

export type NachfassSuchErgebnis = {
  treffer: NachfassSuchTreffer[];
  /** Mindestens eine Quelle hat ihr Kandidaten-Limit ausgeschöpft. */
  truncated: boolean;
  failed: boolean;
};

const MIN_LEN = 2;
const MAX_LEN = 80;
/**
 * Kandidaten je Quelle. Bewusst mehr als angezeigt: Das lockere Muster
 * (Umlaute) holt auch Fremdtreffer, entschieden wird danach in JS.
 */
const KANDIDATEN = 120;
/** Angezeigt je Quelle. */
const JE_QUELLE = 15;

const TERMIN_SPALTEN = ["lead_name", "company"];
const LEAD_SPALTEN = ["company", "decider_name"];
const KONTAKT_SPALTEN = ["name", "company"];

type SourceError = { code?: string | null; message?: string | null } | null;

export async function sucheImNachfassen(query: string): Promise<NachfassSuchErgebnis> {
  // Per direktem POST erreichbar — erst nach dieser Prüfung ein String.
  const q = (typeof query === "string" ? query : "").trim().slice(0, MAX_LEN);
  if (q.length < MIN_LEN) return { treffer: [], truncated: false, failed: false };

  const access = await getAccessContext();
  if (!access) return { treffer: [], truncated: false, failed: true };

  const supabase = await createClient();
  const ws = access.workspace_id;
  const nowMs = Date.now();
  const today = berlinDateISO(new Date(nowMs).toISOString());
  // Wessen „Heute“ gilt als „meins“? Dieselbe Person wie im Eingang.
  const ich = access.effective_user_id ?? access.user.id;
  // Bei eingeschränkter Sicht (Datensicht „eigene“ oder aktive Datensicht)
  // nur diese Person — sonst alles, was die Organisation sieht. Gerade das
  // ist der Punkt: Ein Lead beim Kollegen soll gefunden werden.
  const eingeschraenkt = access.effective_user_id;
  const listenScope = ownScopeFilter(access);

  const tokens = tokenize(q);
  const nummern = phoneSearchTerms(q);
  let failed = false;
  const unwrap = <T,>(label: string, res: { data: unknown; error: SourceError }): T[] => {
    if (res.error) {
      console.error(`sucheImNachfassen/${label}:`, res.error.message ?? res.error.code ?? "unbekannter Fehler");
      failed = true;
      return [];
    }
    return (res.data ?? []) as T[];
  };

  // Eine Telefonnummer wird nicht in Token zerlegt („0170 12 34“ ist eine
  // Nummer, keine drei Bedingungen).
  const gruppen = (spalten: string[], telefonSpalte: string | null): string[] =>
    nummern.length && telefonSpalte
      ? [[`${telefonSpalte}.ilike.${likeValue(q)}`, ...nummern.map((n) => `${telefonSpalte}.ilike.${likeValue(n)}`)].join(",")]
      : tokens.map((t) => columnGroupLocker(spalten, t));

  const personFilter = eingeschraenkt
    ? `assigned_user_id.eq.${eingeschraenkt},created_by_user_id.eq.${eingeschraenkt},conducted_by_user_id.eq.${eingeschraenkt}`
    : null;

  const settingQ = (() => {
    let sq = supabase.from("setting_calls").select(SETTING_COLS).eq("workspace_id", ws);
    for (const g of gruppen(TERMIN_SPALTEN, "phone")) sq = sq.or(g);
    if (personFilter) sq = sq.or(personFilter);
    return sq.order("appointment_at", { ascending: false, nullsFirst: false }).limit(KANDIDATEN);
  })();
  const closingQ = (() => {
    // Ein Closing trägt keine Nummer — bei einer Nummernsuche bleibt es leer.
    if (nummern.length) return Promise.resolve({ data: [], error: null });
    let cq = supabase.from("closing_calls").select(CLOSING_COLS).eq("workspace_id", ws);
    for (const g of gruppen(TERMIN_SPALTEN, null)) cq = cq.or(g);
    if (personFilter) cq = cq.or(personFilter);
    return cq.order("call_at", { ascending: false, nullsFirst: false }).limit(KANDIDATEN);
  })();
  const leadQ = (() => {
    let lq = supabase
      .from("phone_leads")
      .select(LEAD_COLS)
      .eq("workspace_id", ws);
    for (const g of gruppen(LEAD_SPALTEN, "phone")) lq = lq.or(g);
    if (listenScope) lq = lq.or(listenScope, { referencedTable: "phone_lists" });
    return lq.limit(KANDIDATEN);
  })();
  const kontaktQ = (() => {
    if (nummern.length) return Promise.resolve({ data: [], error: null });
    let kq = supabase
      .from("contacts")
      .select(KONTAKT_COLS)
      .eq("workspace_id", ws);
    for (const g of gruppen(KONTAKT_SPALTEN, null)) kq = kq.or(g);
    if (listenScope) kq = kq.or(listenScope, { referencedTable: "lists" });
    return kq.order("pitched_at", { ascending: false, nullsFirst: false }).limit(KANDIDATEN);
  })();

  const [settingRes, closingRes, leadRes, kontaktRes, members] = await Promise.all([
    settingQ,
    closingQ,
    leadQ,
    kontaktQ,
    listDataViewUsers(ws).catch(() => []),
  ]);

  // Das lockere Muster ist zu weit — hier entscheidet dieselbe Regel wie in der Seite.
  const settings = unwrap<TerminRow>("setting_calls", settingRes).filter((r) =>
    passtZuSuche(q, [r.lead_name, r.company], [r.phone]),
  );
  const closings = unwrap<TerminRow>("closing_calls", closingRes).filter((r) => passtZuSuche(q, [r.lead_name, r.company]));
  const leads = unwrap<LeadRow>("phone_leads", leadRes).filter((r) =>
    passtZuSuche(q, [r.company, r.decider_name], [r.phone]),
  );
  const kontakte = unwrap<KontaktRow>("contacts", kontaktRes).filter((r) => passtZuSuche(q, [r.name, r.company]));

  const truncated = [settingRes, closingRes, leadRes, kontaktRes].some(
    (r) => Array.isArray(r.data) && r.data.length >= KANDIDATEN,
  );

  const begruendet = await begruende(
    { supabase, ws, ich, today, nowMs, members },
    {
      settings: settings.slice(0, JE_QUELLE),
      closings: closings.slice(0, JE_QUELLE),
      leads: leads.slice(0, JE_QUELLE),
      kontakte: kontakte.slice(0, JE_QUELLE),
    },
  );

  return {
    treffer: begruendet.treffer,
    truncated: truncated || settings.length > JE_QUELLE || closings.length > JE_QUELLE || leads.length > JE_QUELLE || kontakte.length > JE_QUELLE,
    failed: failed || begruendet.failed,
  };
}
