"use server";

import { createClient } from "@/lib/supabase/server";
import { getAccessContext } from "@/lib/access";
import { absageWirktNoch } from "@/lib/terminMeta";
import type { BelegterTermin } from "@/lib/terminKonflikt";

// Wie weit voraus der Kalender geladen wird. Der Dialer bietet Tage bis gut
// eine Woche an; das genaue Feld lässt beliebige Tage zu, deshalb großzügig.
const VORLAUF_TAGE = 120;

/**
 * Die stehenden Termine der Person, die gerade bucht — Grundlage der Warnung
 * „zu der Zeit liegt schon ein Termin" im Power-Dialer.
 *
 * Wessen Kalender: der des Buchenden (`access.user.id`), denn ihm wird das
 * neue Erstgespräch zugewiesen (`assignedUserForBooking`). Gezählt wird jeder
 * Termin, den er führt oder der ihm gehört: Zuweisung, „Durchgeführt von" und
 * — ohne Zuweisung — der Ersteller. Ein Termin eines Kollegen ist kein
 * Konflikt: Der Kollege sitzt an seinem eigenen Telefon.
 *
 * Nicht mitgezählt: wirksam abgesagte Termine und abgeschlossene Vorgänge
 * (tot, unqualifiziert, gewonnen, verloren) — die finden nicht statt.
 *
 * `null` heißt „nicht ermittelbar": Der Dialer zeigt dann keine Warnung statt
 * einer falschen Entwarnung.
 */
export async function loadBelegteTermine(): Promise<BelegterTermin[] | null> {
  const access = await getAccessContext();
  if (!access) return null;
  const me = access.user.id;
  const supabase = await createClient();

  const von = new Date(Date.now() - 2 * 3600_000).toISOString();
  const bis = new Date(Date.now() + VORLAUF_TAGE * 86_400_000).toISOString();
  const meins = `assigned_user_id.eq.${me},conducted_by_user_id.eq.${me},and(assigned_user_id.is.null,created_by_user_id.eq.${me})`;

  const [settingRes, closingRes] = await Promise.all([
    supabase
      .from("setting_calls")
      .select("id, appointment_at, company, lead_name, status, cancelled_at, revived_at, source_phone_lead_id")
      .eq("workspace_id", access.workspace_id)
      .gte("appointment_at", von)
      .lte("appointment_at", bis)
      .not("status", "in", "(dead,unqualifiziert)")
      .or(meins)
      .limit(1000),
    supabase
      .from("closing_calls")
      .select("id, call_at, company, lead_name, status, cancelled_at, revived_at")
      .eq("workspace_id", access.workspace_id)
      .gte("call_at", von)
      .lte("call_at", bis)
      .not("status", "in", "(gewonnen,verloren)")
      .or(meins)
      .limit(1000),
  ]);
  if (settingRes.error || closingRes.error) return null;

  type Row = {
    id: string;
    company: string | null;
    lead_name: string | null;
    cancelled_at: string | null;
    revived_at: string | null;
  };
  const termine: BelegterTermin[] = [];
  for (const r of (settingRes.data ?? []) as (Row & { appointment_at: string | null; source_phone_lead_id: string | null })[]) {
    if (!r.appointment_at || absageWirktNoch(r)) continue;
    termine.push({
      id: r.id,
      kind: "setting",
      at: r.appointment_at,
      name: r.company ?? r.lead_name,
      phoneLeadId: r.source_phone_lead_id,
    });
  }
  for (const r of (closingRes.data ?? []) as (Row & { call_at: string | null })[]) {
    if (!r.call_at || absageWirktNoch(r)) continue;
    termine.push({ id: r.id, kind: "closing", at: r.call_at, name: r.company ?? r.lead_name });
  }
  return termine;
}
