"use server";

// Telefon-Schalter der angemeldeten Person setzen (Migration 0056).
// Jeder ändert nur seine EIGENE Zeile: Die ID kommt aus der Sitzung, nie vom
// Client; zusätzlich greift `profiles_update_own` in der RLS.

import { revalidatePath } from "next/cache";
import { getAccessContext } from "@/lib/access";
import { createClient } from "@/lib/supabase/server";
import { TELEFON_SCHALTER_SPALTE, type TelefonSchalterKey } from "@/lib/telefonSchalter";

export async function setTelefonSchalter(key: TelefonSchalterKey, an: boolean): Promise<{ error?: string }> {
  const spalte = TELEFON_SCHALTER_SPALTE[key];
  if (!spalte || typeof an !== "boolean") return { error: "Ungültige Einstellung." };
  const access = await getAccessContext();
  if (!access) return { error: "Nicht angemeldet." };

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("profiles")
    .update({ [spalte]: an })
    .eq("user_id", access.user.id)
    .select("user_id");
  if (error) {
    // 42703 = Spalte fehlt → Migration 0056 noch nicht eingespielt.
    if (error.code === "42703") return { error: "Die Einstellung ist noch nicht freigeschaltet (Migration 0056 fehlt)." };
    return { error: error.message };
  }
  if (!data || data.length === 0) return { error: "Profil nicht gefunden." };

  revalidatePath("/settings");
  revalidatePath("/telefon", "layout");
  return {};
}
