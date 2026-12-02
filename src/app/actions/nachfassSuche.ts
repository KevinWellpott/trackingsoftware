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

import { getAccessContext, listDataViewUsers, ownScopeFilter } from "@/lib/access";
import { berlinDateISO, formatTerminParts } from "@/lib/apptTime";
import { terminZustand, istInArbeitsmenge, type TerminZustand } from "@/lib/dranRegel";
import { heuteVorbeiOhneErgebnis, type NachfassArt } from "@/lib/nachfassRegel";
import { erinnererOf, ownerUserIdOfList } from "@/lib/personResolution";
import { createClient } from "@/lib/supabase/server";
import { columnGroupLocker, likeValue, passtZuSuche, phoneSearchTerms, tokenize } from "@/lib/suchText";
import { absageWirktNoch } from "@/lib/terminMeta";
import { DURATION_MIN } from "@/lib/termine";

export type NachfassSuchTreffer = {
  /** `${art}:${id}` — derselbe Schlüssel wie im Eingang; die Seite blendet doppelte aus. */
  key: string;
  art: NachfassArt;
  id: string;
  name: string;
  firma: string | null;
  /** „Erstgespräch“ · „Closing“ · „Telefon“ · „LinkedIn“. */
  typ: string;
  /** Kurzer Stand: „Termin steht“, „Tot“, „Rückruf“ … */
  stand: string;
  /** Der Satz, der die Frage beantwortet: wo ist er, und warum nicht in „Heute“? */
  grund: string;
  /** Steht im Eingang einer ANDEREN Person — dort ist er zu finden. */
  beiKollege: boolean;
  personName: string | null;
  href: string | null;
};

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

const SETTING_COLS =
  "id, lead_name, company, status, show_status, appointment_at, cancelled_at, cancel_outlook, no_show_resolution, " +
  "revived_at, next_recycle_at, recycle_excluded_at, assigned_user_id, created_by_user_id, conducted_by_user_id, phone";
const CLOSING_COLS =
  "id, lead_name, company, status, show_status, call_at, cancelled_at, cancel_outlook, no_show_resolution, " +
  "revived_at, next_recycle_at, recycle_excluded_at, assigned_user_id, created_by_user_id, conducted_by_user_id";

type TerminRow = {
  id: string;
  lead_name: string | null;
  company: string | null;
  status: string;
  show_status: "show" | "no_show" | null;
  appointment_at?: string | null;
  call_at?: string | null;
  cancelled_at: string | null;
  cancel_outlook: string | null;
  no_show_resolution: string | null;
  revived_at: string | null;
  next_recycle_at: string | null;
  recycle_excluded_at: string | null;
  assigned_user_id: string | null;
  created_by_user_id: string | null;
  conducted_by_user_id: string | null;
  phone?: string | null;
};

type ListenRel = { name: string | null; owner_name: string | null; created_by_user_id: string | null };

type LeadRow = {
  id: string;
  company: string | null;
  decider_name: string | null;
  phone: string | null;
  status: string;
  callback_at: string | null;
  next_recycle_at: string | null;
  recycle_excluded_at: string | null;
  list_id: string;
  phone_lists: ListenRel | ListenRel[] | null;
};

type KontaktRow = {
  id: string;
  name: string;
  company: string | null;
  answered: boolean | null;
  appointment_set: boolean | null;
  follow_up_number: number | null;
  next_follow_up_at: string | null;
  blocked_at: string | null;
  next_recycle_at: string | null;
  recycle_excluded_at: string | null;
  list_id: string;
  lists: ListenRel | ListenRel[] | null;
};

type SourceError = { code?: string | null; message?: string | null } | null;

function rel(r: ListenRel | ListenRel[] | null): ListenRel | null {
  return Array.isArray(r) ? r[0] ?? null : r;
}

function tagDe(iso: string): string {
  const [, m, d] = iso.slice(0, 10).split("-");
  return `${d}.${m}.`;
}

function kurz(iso: string): string {
  const t = formatTerminParts(iso);
  return t ? `${t.date} · ${t.time}` : iso;
}

/** Was nach einem Ende mit dem Lead passiert: gesperrt, Wiedervorlage ab …, oder nichts. */
function wiedervorlage(
  r: { next_recycle_at: string | null; recycle_excluded_at: string | null },
  today: string,
  /** Gehört der Lead jemand anderem, steht die fällige Wiedervorlage in DESSEN „Heute“. */
  beiName: string | null = null,
): string {
  if (r.recycle_excluded_at) return "gesperrt, wird nie wieder vorgelegt";
  if (!r.next_recycle_at) return "keine Wiedervorlage geplant";
  const tag = r.next_recycle_at.slice(0, 10);
  if (tag > today) return `kommt am ${tagDe(tag)} als Wiedervorlage zurück`;
  return beiName ? `steht im Reiter „Wiedervorlage“ bei ${beiName}` : "steht im Reiter „Wiedervorlage“";
}

const ENDE_LABEL: Partial<Record<TerminZustand, string>> = {
  tot: "Tot",
  kein_close: "Kein Close",
  nicht_qualifiziert: "Nicht qualifiziert",
  close: "Gewonnen",
  qualifiziert: "Qualifiziert",
  closing_gelegt: "Closing gelegt",
};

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
      .select(
        "id, company, decider_name, phone, status, callback_at, next_recycle_at, recycle_excluded_at, list_id, " +
          "phone_lists!list_id!inner(name, owner_name, created_by_user_id)",
      )
      .eq("workspace_id", ws);
    for (const g of gruppen(LEAD_SPALTEN, "phone")) lq = lq.or(g);
    if (listenScope) lq = lq.or(listenScope, { referencedTable: "phone_lists" });
    return lq.limit(KANDIDATEN);
  })();
  const kontaktQ = (() => {
    if (nummern.length) return Promise.resolve({ data: [], error: null });
    let kq = supabase
      .from("contacts")
      .select(
        "id, name, company, answered, appointment_set, follow_up_number, next_follow_up_at, blocked_at, " +
          "next_recycle_at, recycle_excluded_at, list_id, lists!inner(name, owner_name, created_by_user_id)",
      )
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

  const nameById = new Map(members.map((m) => [m.user_id, m.username]));
  const idByName = new Map(members.map((m) => [m.username, m.user_id]));
  const nameVon = (id: string | null) => (id ? nameById.get(id) ?? null : null);

  // Aus der Ablage neu angesetzt? Dann ist die alte Zeile Historie (docs §1).
  const sIds = settings.slice(0, JE_QUELLE).map((r) => r.id);
  const cIds = closings.slice(0, JE_QUELLE).map((r) => r.id);
  const nachfolgerS = new Set<string>();
  const nachfolgerC = new Set<string>();
  if (sIds.length || cIds.length) {
    const ors = [
      ...(sIds.length ? [`revived_from_setting_call_id.in.(${sIds.join(",")})`] : []),
      ...(cIds.length ? [`revived_from_closing_call_id.in.(${cIds.join(",")})`] : []),
    ].join(",");
    const { data, error } = await supabase
      .from("setting_calls")
      .select("revived_from_setting_call_id, revived_from_closing_call_id")
      .eq("workspace_id", ws)
      .or(ors);
    if (error) {
      console.error("sucheImNachfassen/nachfolger:", error.message);
      failed = true;
    }
    for (const r of (data ?? []) as { revived_from_setting_call_id: string | null; revived_from_closing_call_id: string | null }[]) {
      if (r.revived_from_setting_call_id) nachfolgerS.add(r.revived_from_setting_call_id);
      if (r.revived_from_closing_call_id) nachfolgerC.add(r.revived_from_closing_call_id);
    }
  }

  const treffer: (NachfassSuchTreffer & { rang: number })[] = [];

  // ── Termine ─────────────────────────────────────────────────
  const termine: { art: "setting" | "closing"; r: TerminRow }[] = [
    ...settings.slice(0, JE_QUELLE).map((r) => ({ art: "setting" as const, r })),
    ...closings.slice(0, JE_QUELLE).map((r) => ({ art: "closing" as const, r })),
  ];
  for (const { art, r } of termine) {
    const at = (art === "setting" ? r.appointment_at : r.call_at) ?? null;
    const hatNachfolger = art === "setting" ? nachfolgerS.has(r.id) : nachfolgerC.has(r.id);
    const zustand = terminZustand(
      {
        kind: art,
        status: r.status,
        showStatus: r.show_status,
        at,
        cancelledAt: r.cancelled_at,
        cancelOutlook: r.cancel_outlook,
        noShowResolution: r.no_show_resolution,
        revivedAt: r.revived_at,
        hatNachfolger,
      },
      today,
      nowMs,
    );
    const closingNachfassen = art === "closing" && r.status === "nachfassen";
    const heuteVorbei = heuteVorbeiOhneErgebnis({
      at,
      dauerMin: DURATION_MIN[art],
      status: r.status,
      showStatus: r.show_status,
      abgesagt: absageWirktNoch(r, hatNachfolger),
      today,
      nowMs,
    });
    // Dieselbe Bedingung wie im Loader (src/lib/nachfassenData.ts).
    const imEingang = istInArbeitsmenge(zustand) || closingNachfassen || heuteVorbei;
    const person = erinnererOf(r, zustand);
    const personName = nameVon(person);
    const typ = art === "setting" ? "Erstgespräch" : "Closing";

    let stand: string;
    let grund: string;
    let beiKollege = false;
    let rang = 3;
    if (imEingang) {
      stand = closingNachfassen ? "Nachfassen" : zustand === "no_show" ? "No-Show" : "offen";
      if (person && person !== ich) {
        beiKollege = true;
        rang = 0;
        grund = `Steht in „Heute“ bei ${personName ?? "einer anderen Person"} — dort wird er erinnert.`;
      } else if (!person) {
        rang = 0;
        grund = "Steht in „Heute“, aber niemandem zugeordnet — über „Ganze Organisation“ zu finden.";
        beiKollege = true;
      } else {
        rang = 0;
        grund = "Steht in deinem „Heute“ — bitte die Seite neu laden.";
      }
    } else if (zustand === "verlegt") {
      stand = "Termin steht";
      rang = 1;
      grund = at
        ? `Termin am ${kurz(at)} — er steht im Kalender, nicht in „Heute“. Nach dem Termin kommt er zurück, falls kein Ergebnis eingetragen ist.`
        : "Ein Termin steht — im Kalender.";
    } else if (zustand === "qualifiziert" || zustand === "closing_gelegt") {
      stand = ENDE_LABEL[zustand]!;
      rang = 2;
      grund = "Ins Closing weitergegangen — die Arbeit hängt am Closing.";
    } else if (zustand === "close") {
      stand = "Gewonnen";
      grund = "Abgeschlossen — kein Nachfassen nötig.";
    } else {
      stand = ENDE_LABEL[zustand] ?? zustand;
      const abgesagt = absageWirktNoch(r, hatNachfolger) && r.cancel_outlook === "ohne_aussicht";
      const noShowOhne = r.no_show_resolution === "ohne_antwort";
      const warum = hatNachfolger
        ? "Neu angesetzt — die Arbeit hängt am neuen Erstgespräch"
        : abgesagt
          ? "Abgesagt ohne Aussicht"
          : noShowOhne
            ? "Nicht erschienen, keine Antwort"
            : stand;
      grund = `${warum} — ${wiedervorlage(r, today, person && person !== ich ? personName : null)}.`;
    }

    treffer.push({
      key: `${art}:${r.id}`,
      art,
      id: r.id,
      name: r.lead_name?.trim() || r.company?.trim() || "Ohne Namen",
      firma: r.lead_name?.trim() ? r.company : null,
      typ,
      stand,
      grund,
      beiKollege,
      personName,
      href: art === "setting" ? `/setting/${r.id}?from=nachfassen` : `/closing/${r.id}?from=nachfassen`,
      rang,
    });
  }

  // ── Telefon-Leads ───────────────────────────────────────────
  for (const l of leads.slice(0, JE_QUELLE)) {
    const liste = rel(l.phone_lists);
    const owner = ownerUserIdOfList(liste, idByName);
    const listName = liste?.name ?? "ohne Liste";
    let stand: string;
    let grund: string;
    let beiKollege = false;
    let rang = 3;
    switch (l.status) {
      case "rueckruf":
        stand = "Rückruf";
        rang = 0;
        if (owner && owner !== ich) {
          beiKollege = true;
          grund = `Rückruf${l.callback_at ? ` am ${kurz(l.callback_at)}` : ""} — steht in „Heute“ bei ${nameVon(owner) ?? liste?.owner_name ?? "einer anderen Person"}.`;
        } else {
          grund = l.callback_at
            ? `Rückruf am ${kurz(l.callback_at)} — steht in deinem „Heute“, bitte die Seite neu laden.`
            : "Rückruf ohne Zeitpunkt — in der Rückruf-Liste, nicht in „Heute“.";
        }
        break;
      case "aktiv":
        stand = "Offen";
        grund = `Noch nicht durch — in der Telefonliste „${listName}“.`;
        break;
      case "nicht_erreicht":
        stand = "Nicht erreicht";
        grund = `Nicht erreicht — in der Liste „${listName}“, nicht in „Heute“.`;
        break;
      case "kein_termin":
        stand = "Kein Termin";
        grund = `Wollte keinen Termin — in der Liste „${listName}“.`;
        break;
      case "termin":
        stand = "Termin";
        rang = 2;
        grund = "Termin gelegt — siehe das Erstgespräch.";
        break;
      case "dead":
        stand = "Tot";
        grund = `Tot — ${wiedervorlage(l, today, owner && owner !== ich ? nameVon(owner) : null)}.`;
        break;
      default:
        stand = l.status;
        grund = `In der Telefonliste „${listName}“.`;
    }
    treffer.push({
      key: `phone_lead:${l.id}`,
      art: "phone_lead",
      id: l.id,
      name: l.company?.trim() || l.decider_name?.trim() || "Ohne Namen",
      firma: l.company?.trim() ? l.decider_name : null,
      typ: "Telefon",
      stand,
      grund,
      beiKollege,
      personName: nameVon(owner) ?? liste?.owner_name ?? null,
      href: `/telefon/${l.list_id}?lead=${l.id}&from=nachfassen`,
      rang,
    });
  }

  // ── LinkedIn-Kontakte ───────────────────────────────────────
  for (const c of kontakte.slice(0, JE_QUELLE)) {
    const liste = rel(c.lists);
    const owner = ownerUserIdOfList(liste, idByName);
    const listName = liste?.name ?? "ohne Liste";
    let stand: string;
    let grund: string;
    let rang = 3;
    if (c.blocked_at) {
      stand = "Blockiert";
      grund = "Hat dich auf LinkedIn blockiert.";
    } else if (c.appointment_set) {
      stand = "Termin";
      rang = 2;
      grund = "Termin gelegt — siehe das Erstgespräch.";
    } else if (c.answered) {
      stand = "Geantwortet";
      grund = `Hat geantwortet — in der LinkedIn-Liste „${listName}“.`;
    } else if (c.follow_up_number === 3) {
      stand = "3 Follow-ups";
      grund = `Nach drei Follow-ups ohne Antwort — ${wiedervorlage(c, today, owner && owner !== ich ? nameVon(owner) : null)}.`;
    } else {
      stand = c.follow_up_number ? `FU${c.follow_up_number}` : "Gepitcht";
      grund = c.next_follow_up_at
        ? `Follow-up ${(c.follow_up_number ?? 0) + 1} am ${tagDe(c.next_follow_up_at)} — in der LinkedIn-Liste „${listName}“, nicht in „Heute“.`
        : `In der LinkedIn-Liste „${listName}“.`;
    }
    treffer.push({
      key: `contact:${c.id}`,
      art: "contact",
      id: c.id,
      name: c.name,
      firma: c.company,
      typ: "LinkedIn",
      stand,
      grund,
      beiKollege: false,
      personName: nameVon(owner) ?? liste?.owner_name ?? null,
      href: `/lists/${c.list_id}`,
      rang,
    });
  }

  // Zuerst, was in einem „Heute“ steht, dann stehende Termine, dann der Rest —
  // innerhalb gleichen Rangs in der Reihenfolge der Abfragen (jüngste zuerst).
  const sortiert = treffer
    .map((t, i) => ({ t, i }))
    .sort((a, b) => a.t.rang - b.t.rang || a.i - b.i)
    .map(({ t }) => {
      const { rang: _rang, ...rest } = t;
      void _rang;
      return rest;
    });

  return {
    treffer: sortiert,
    truncated: truncated || settings.length > JE_QUELLE || closings.length > JE_QUELLE || leads.length > JE_QUELLE || kontakte.length > JE_QUELLE,
    failed,
  };
}
