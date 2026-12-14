// „Warum steht er nicht in ‚Heute‘?“ — die Begründung je Vorgang.
//
// Herausgelöst aus der Suche (src/app/actions/nachfassSuche.ts, 02.12.2026),
// damit zwei Stellen DENSELBEN Satz sagen: die Suche außerhalb von „Heute“ und
// seit 14.12.2026 der Reiter „Markiert“ (markierte Leads, die gerade nicht in
// „Heute“ stehen). Die Begründung rechnet mit denselben Bausteinen wie der
// Eingang (`terminZustand`, `istInArbeitsmenge`, `erinnererOf`,
// `heuteVorbeiOhneErgebnis`) — eine zweite Fassung von „steht in Heute“ wäre
// genau der Fehler, den docs §1 beschreibt.

import { formatTerminParts } from "@/lib/apptTime";
import { terminZustand, istInArbeitsmenge, type TerminZustand } from "@/lib/dranRegel";
import { heuteVorbeiOhneErgebnis, type NachfassArt } from "@/lib/nachfassRegel";
import { erinnererOf, ownerUserIdOfList } from "@/lib/personResolution";
import type { createClient } from "@/lib/supabase/server";
import { absageWirktNoch } from "@/lib/terminMeta";
import { DURATION_MIN } from "@/lib/termine";

type Client = Awaited<ReturnType<typeof createClient>>;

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

export const SETTING_COLS =
  "id, lead_name, company, status, show_status, appointment_at, cancelled_at, cancel_outlook, no_show_resolution, " +
  "revived_at, next_recycle_at, recycle_excluded_at, assigned_user_id, created_by_user_id, conducted_by_user_id, phone";
export const CLOSING_COLS =
  "id, lead_name, company, status, show_status, call_at, cancelled_at, cancel_outlook, no_show_resolution, " +
  "revived_at, next_recycle_at, recycle_excluded_at, assigned_user_id, created_by_user_id, conducted_by_user_id";
export const LEAD_COLS =
  "id, company, decider_name, phone, status, callback_at, next_recycle_at, recycle_excluded_at, list_id, " +
  "phone_lists!list_id!inner(name, owner_name, created_by_user_id)";
export const KONTAKT_COLS =
  "id, name, company, answered, appointment_set, follow_up_number, next_follow_up_at, blocked_at, " +
  "next_recycle_at, recycle_excluded_at, list_id, lists!inner(name, owner_name, created_by_user_id)";

export type TerminRow = {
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

export type LeadRow = {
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

export type KontaktRow = {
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

export type BegruendungKontext = {
  supabase: Client;
  ws: string;
  /** Wessen „Heute“ als „meins“ gilt — dieselbe Person wie im Eingang. */
  ich: string;
  today: string;
  nowMs: number;
  members: { user_id: string; username: string }[];
};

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

/**
 * Begründet je Vorgang, wo er steht und warum (nicht) in „Heute“. Sortiert:
 * zuerst, was in einem „Heute“ steht, dann stehende Termine, dann der Rest —
 * innerhalb gleichen Rangs in der Reihenfolge der Eingabe.
 */
export async function begruende(
  ctx: BegruendungKontext,
  rows: { settings: TerminRow[]; closings: TerminRow[]; leads: LeadRow[]; kontakte: KontaktRow[] },
): Promise<{ treffer: NachfassSuchTreffer[]; failed: boolean }> {
  const { supabase, ws, ich, today, nowMs, members } = ctx;
  const { settings, closings, leads, kontakte } = rows;
  let failed = false;

  const nameById = new Map(members.map((m) => [m.user_id, m.username]));
  const idByName = new Map(members.map((m) => [m.username, m.user_id]));
  const nameVon = (id: string | null) => (id ? nameById.get(id) ?? null : null);

  // Aus der Ablage neu angesetzt? Dann ist die alte Zeile Historie (docs §1).
  const sIds = settings.map((r) => r.id);
  const cIds = closings.map((r) => r.id);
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
      console.error("nachfassBegruendung/nachfolger:", error.message);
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
    ...settings.map((r) => ({ art: "setting" as const, r })),
    ...closings.map((r) => ({ art: "closing" as const, r })),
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
  for (const l of leads) {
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
  for (const c of kontakte) {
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

  const sortiert = treffer
    .map((t, i) => ({ t, i }))
    .sort((a, b) => a.t.rang - b.t.rang || a.i - b.i)
    .map(({ t }) => {
      const { rang: _rang, ...rest } = t;
      void _rang;
      return rest;
    });

  return { treffer: sortiert, failed };
}
