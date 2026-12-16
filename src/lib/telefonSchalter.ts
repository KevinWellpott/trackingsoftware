// Telefon-Schalter je Nutzer (Migration 0056, Auftrag 16.12.2026).
//
// Zwei Bedienelemente, die am 28.11. aus dem Call-Modus gefallen sind, kann
// jede Person für sich wieder einschalten:
//   · rueckruf   → Knopf „Rückruf“ (Taste 5) im Ergebnis-Dock
//   · gatekeeper → Abfragen „Gatekeeper erreicht?“ und „Entscheider erreicht?“
// Gespeichert an `profiles` (eine Zeile je Login). Standard: beides aus.

import type { createClient } from "@/lib/supabase/server";

type Client = Awaited<ReturnType<typeof createClient>>;

export type TelefonSchalter = {
  rueckruf: boolean;
  gatekeeper: boolean;
};

export type TelefonSchalterKey = keyof TelefonSchalter;

export const TELEFON_SCHALTER_AUS: TelefonSchalter = { rueckruf: false, gatekeeper: false };

/** Spalte in `profiles` je Schalter. */
export const TELEFON_SCHALTER_SPALTE: Record<TelefonSchalterKey, "dialer_rueckruf" | "dialer_gatekeeper"> = {
  rueckruf: "dialer_rueckruf",
  gatekeeper: "dialer_gatekeeper",
};

/**
 * Liest die Schalter der angemeldeten Person. Fail-soft: Fehlt Migration 0056
 * (oder die Zeile), gilt „aus“ — der Dialer läuft dann genau wie vorher.
 * `verfuegbar: false` heißt „Spalten fehlen“, nicht „ausgeschaltet“.
 */
export async function loadTelefonSchalter(
  supabase: Client,
  userId: string,
): Promise<TelefonSchalter & { verfuegbar: boolean }> {
  const { data, error } = await supabase
    .from("profiles")
    .select("dialer_rueckruf, dialer_gatekeeper")
    .eq("user_id", userId)
    .maybeSingle();
  if (error) return { ...TELEFON_SCHALTER_AUS, verfuegbar: false };
  const row = data as { dialer_rueckruf: boolean | null; dialer_gatekeeper: boolean | null } | null;
  return {
    rueckruf: row?.dialer_rueckruf === true,
    gatekeeper: row?.dialer_gatekeeper === true,
    verfuegbar: true,
  };
}
