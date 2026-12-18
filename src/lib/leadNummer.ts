// Die Nummer des Leads — in jeder Phase, wenn es sie gibt.
//
// Vorgabe (18.12.2026): „dass die Nummer eines Leads immer angezeigt wird,
// egal ob Setting, Closing etc., wenn es sie gibt". Bis hierher stand sie nur
// an einem Telefon-Termin (`setting_calls.phone`) und in „Heute"; ein Closing
// hat gar keine eigene Spalte, ein Termin aus LinkedIn zeigte nichts.
//
// Die Nummer wird beim Lesen aufgelöst, nicht gespeichert — dieselbe Kette wie
// die Kontaktwege in „Heute" (nachfassenData.ts):
//   1. die Nummer am Erstgespräch (`setting_calls.phone`, Einwahl bzw. beim
//      Buchen aus dem Telefon-Lead übernommen),
//   2. sonst die des Telefon-Leads (`source_phone_lead_id`),
//   3. sonst die des LinkedIn-Kontakts (`source_contact_id`).
// Ein Closing erbt die Kette von seinem Erstgespräch (`setting_call_id`).
//
// Fehlt eine Nachschlag-Abfrage, bleibt die Nummer leer statt die Seite zu
// sprengen — sie ist eine Anzeige, keine Voraussetzung.

/** Virtuelles Feld an Setting- und Closing-Zeilen; steht in keiner Spalte. */
export type MitLeadNummer = { lead_phone?: string | null };

export type SettingQuelle = {
  id: string;
  phone?: string | null;
  source_contact_id?: string | null;
  source_phone_lead_id?: string | null;
};

type ClosingQuelle = { id: string; setting_call_id?: string | null };

type Nummern = { id: string; phone: string | null };

function sauber(v: string | null | undefined): string | null {
  const t = v?.trim();
  return t ? t : null;
}

/** Reine Auflösung — ohne Datenbank, damit sie testbar bleibt. */
export function leadNummerVon(
  s: SettingQuelle | undefined,
  leadPhone: Map<string, string | null>,
  contactPhone: Map<string, string | null>,
): string | null {
  if (!s) return null;
  return (
    sauber(s.phone) ??
    (s.source_phone_lead_id ? sauber(leadPhone.get(s.source_phone_lead_id)) : null) ??
    (s.source_contact_id ? sauber(contactPhone.get(s.source_contact_id)) : null)
  );
}

// Bewusst schmal typisiert: Der Supabase-Client ist generisch über das
// Schema, hier wird nur `from().select().in()` gebraucht.
type Abfrage = {
  from: (t: string) => {
    select: (cols: string) => { in: (col: string, ids: string[]) => PromiseLike<{ data: unknown; error: unknown }> };
  };
};

async function stueckweise<R>(supabase: Abfrage, tabelle: string, cols: string, ids: string[]): Promise<R[]> {
  const eindeutig = [...new Set(ids)];
  if (eindeutig.length === 0) return [];
  const teile: string[][] = [];
  for (let i = 0; i < eindeutig.length; i += 200) teile.push(eindeutig.slice(i, i + 200));
  const res = await Promise.all(teile.map((teil) => supabase.from(tabelle).select(cols).in("id", teil)));
  return res.flatMap((r) => ((r.data ?? []) as R[]));
}

/**
 * Setzt `lead_phone` an jeder übergebenen Zeile (verändert sie in place).
 * Lädt nur nach, was die Zeilen selbst nicht tragen: fehlende Erstgespräche
 * der Closings und Leads/Kontakte der Settings ohne eigene Nummer.
 */
export async function ergaenzeLeadNummern(
  supabase: unknown,
  settings: (SettingQuelle & MitLeadNummer)[],
  closings: (ClosingQuelle & MitLeadNummer)[],
): Promise<void> {
  const db = supabase as Abfrage;
  try {
    const settingById = new Map<string, SettingQuelle>(settings.map((s) => [s.id, s]));
    const fehlend = closings
      .map((c) => c.setting_call_id)
      .filter((id): id is string => Boolean(id) && !settingById.has(id as string));
    const nachgeladen = await stueckweise<SettingQuelle>(
      db,
      "setting_calls",
      "id, phone, source_contact_id, source_phone_lead_id",
      fehlend,
    ).catch(() => []);
    for (const s of nachgeladen) settingById.set(s.id, s);

    const ohneEigene = [...settingById.values()].filter((s) => !sauber(s.phone));
    const [leads, contacts] = await Promise.all([
      stueckweise<Nummern>(
        db,
        "phone_leads",
        "id, phone",
        ohneEigene.map((s) => s.source_phone_lead_id).filter((v): v is string => Boolean(v)),
      ).catch(() => []),
      stueckweise<Nummern>(
        db,
        "contacts",
        "id, phone",
        ohneEigene.map((s) => s.source_contact_id).filter((v): v is string => Boolean(v)),
      ).catch(() => []),
    ]);
    const leadPhone = new Map(leads.map((l) => [l.id, l.phone]));
    const contactPhone = new Map(contacts.map((c) => [c.id, c.phone]));

    for (const s of settings) s.lead_phone = leadNummerVon(s, leadPhone, contactPhone);
    for (const c of closings) {
      c.lead_phone = c.setting_call_id
        ? leadNummerVon(settingById.get(c.setting_call_id), leadPhone, contactPhone)
        : null;
    }
  } catch {
    // Anzeige, keine Voraussetzung — ohne Nummer weiter.
  }
}

/** `tel:`-Link aus einer angezeigten Nummer. */
export function telHref(phone: string): string {
  return `tel:${phone.replace(/[^\d+]/g, "")}`;
}
