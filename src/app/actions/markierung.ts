"use server";

// Markierungen in „Heute“ — die Schreibpfade (14.12.2026, Migration 0055).
//
// Geschrieben wird mit dem Client der angemeldeten Person: Die RLS aus 0055
// entscheidet, wer was darf (private Markierungen nur die eigene Person,
// Organisations-Markierungen jedes Mitglied, das den Lead sieht). Kein
// Service-Schlüssel.

import { revalidatePath } from "next/cache";
import { getAccessContext } from "@/lib/access";
import { createClient } from "@/lib/supabase/server";
import { NOTIZ_MAX, istMarkierLabel, istSichtbarkeit, type MarkierLabel, type MarkierSichtbarkeit } from "@/lib/markierung";
import type { NachfassArt } from "@/lib/nachfassRegel";

const TABELLE: Record<NachfassArt, "setting_calls" | "closing_calls" | "contacts" | "phone_leads"> = {
  setting: "setting_calls",
  closing: "closing_calls",
  contact: "contacts",
  phone_lead: "phone_leads",
};

const FK: Record<NachfassArt, "setting_call_id" | "closing_call_id" | "contact_id" | "phone_lead_id"> = {
  setting: "setting_call_id",
  closing: "closing_call_id",
  contact: "contact_id",
  phone_lead: "phone_lead_id",
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function istArt(v: unknown): v is NachfassArt {
  return v === "setting" || v === "closing" || v === "contact" || v === "phone_lead";
}

type DbFehler = { code?: string | null; message?: string | null } | null;

function fehlerText(err: DbFehler): string {
  const code = err?.code ?? "";
  // Tabelle fehlt: Migration 0055 noch nicht eingespielt.
  const msg = err?.message ?? "";
  if (code === "42P01" || code === "PGRST205" || (/lead_markierungen/.test(msg) && /does not exist|schema cache/.test(msg))) {
    return "Markierungen fehlen noch in der Datenbank (Migration 0055).";
  }
  if (code === "23505") return "Gerade hat jemand anderes diesen Lead markiert. Bitte die Seite neu laden.";
  if (code === "42501") return "Diese Markierung darfst du nicht ändern.";
  return "Die Markierung konnte nicht gespeichert werden.";
}

export type MarkierungEingabe = {
  /** Der Vorgang der Zeile — an ihm entsteht eine NEUE Markierung. */
  art: NachfassArt;
  id: string;
  /** Eine bestehende (auch geerbte) Markierung ändern statt neu anlegen. */
  markierungId?: string | null;
  sichtbarkeit: MarkierSichtbarkeit;
  label: MarkierLabel;
  notiz?: string | null;
};

export async function markierungSpeichern(input: MarkierungEingabe): Promise<{ error?: string }> {
  // Per direktem POST erreichbar — erst prüfen, dann vertrauen.
  if (!input || !istArt(input.art) || typeof input.id !== "string" || !UUID.test(input.id)) {
    return { error: "Ungültiger Lead." };
  }
  if (!istMarkierLabel(input.label)) return { error: "Unbekannte Markierung." };
  if (!istSichtbarkeit(input.sichtbarkeit)) return { error: "Unbekannte Sichtbarkeit." };
  if (input.markierungId != null && (typeof input.markierungId !== "string" || !UUID.test(input.markierungId))) {
    return { error: "Ungültige Markierung." };
  }
  const notizRoh = typeof input.notiz === "string" ? input.notiz.trim() : "";
  if (notizRoh.length > NOTIZ_MAX) return { error: `Die Notiz ist zu lang (höchstens ${NOTIZ_MAX} Zeichen).` };
  const notiz = notizRoh || null;

  const access = await getAccessContext();
  if (!access) return { error: "Nicht angemeldet." };
  const supabase = await createClient();
  const ich = access.user.id;
  const jetzt = new Date().toISOString();

  // Bestehende ändern — Label und Notiz; Bezug und Sichtbarkeit bleiben.
  if (input.markierungId) {
    const { data, error } = await supabase
      .from("lead_markierungen")
      .update({ label: input.label, notiz, updated_by_user_id: ich, updated_at: jetzt })
      .eq("id", input.markierungId)
      .eq("sichtbarkeit", input.sichtbarkeit)
      .select("id");
    if (error) return { error: fehlerText(error) };
    if (!data || data.length === 0) return { error: "Die Markierung gibt es nicht mehr. Bitte die Seite neu laden." };
    revalidatePath("/nachfassen");
    return {};
  }

  // Neu: nur an einem Vorgang der AKTIVEN Organisation.
  const { data: eltern } = await supabase
    .from(TABELLE[input.art])
    .select("id")
    .eq("id", input.id)
    .eq("workspace_id", access.workspace_id)
    .maybeSingle();
  if (!eltern) return { error: "Den Lead gibt es hier nicht (mehr)." };

  // Gibt es schon eine an diesem Vorgang (z. B. parallel gesetzt)? Dann die ändern.
  let vorhanden = supabase
    .from("lead_markierungen")
    .select("id")
    .eq(FK[input.art], input.id)
    .eq("sichtbarkeit", input.sichtbarkeit);
  if (input.sichtbarkeit === "privat") vorhanden = vorhanden.eq("created_by_user_id", ich);
  const { data: alt, error: altErr } = await vorhanden.limit(1).maybeSingle();
  if (altErr) return { error: fehlerText(altErr) };

  const { error } = alt
    ? await supabase
        .from("lead_markierungen")
        .update({ label: input.label, notiz, updated_by_user_id: ich, updated_at: jetzt })
        .eq("id", (alt as { id: string }).id)
    : await supabase.from("lead_markierungen").insert({
        [FK[input.art]]: input.id,
        label: input.label,
        notiz,
        sichtbarkeit: input.sichtbarkeit,
        created_by_user_id: ich,
        updated_by_user_id: ich,
        updated_at: jetzt,
      });
  if (error) return { error: fehlerText(error) };
  revalidatePath("/nachfassen");
  return {};
}

export async function markierungEntfernen(markierungId: string): Promise<{ error?: string }> {
  if (typeof markierungId !== "string" || !UUID.test(markierungId)) return { error: "Ungültige Markierung." };
  const access = await getAccessContext();
  if (!access) return { error: "Nicht angemeldet." };
  const supabase = await createClient();
  const { data, error } = await supabase.from("lead_markierungen").delete().eq("id", markierungId).select("id");
  if (error) return { error: fehlerText(error) };
  if (!data || data.length === 0) return { error: "Die Markierung gibt es nicht mehr oder du darfst sie nicht entfernen." };
  revalidatePath("/nachfassen");
  return {};
}
