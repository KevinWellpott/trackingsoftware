// Nummer des Leads in jeder Phase (18.12.2026): „egal ob Setting, Closing
// etc., wenn es sie gibt". Geprüft wird die Kette Termin → Telefon-Lead →
// LinkedIn-Kontakt und dass ein Closing sie über sein Erstgespräch erbt.

import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { ergaenzeLeadNummern, leadNummerVon, telHref } from "@/lib/leadNummer";
import { buildEvents } from "@/lib/termine";
import type { ClosingCall, SettingCall } from "@/lib/types";

describe("leadNummerVon", () => {
  const leads = new Map([["l1", "+49 170 111"]]);
  const kontakte = new Map([["k1", "0171 222"]]);

  test("Nummer am Termin geht vor", () => {
    assert.equal(
      leadNummerVon({ id: "s", phone: "030 999", source_phone_lead_id: "l1" }, leads, kontakte),
      "030 999",
    );
  });

  test("sonst Telefon-Lead, dann LinkedIn-Kontakt", () => {
    assert.equal(leadNummerVon({ id: "s", phone: null, source_phone_lead_id: "l1" }, leads, kontakte), "+49 170 111");
    assert.equal(leadNummerVon({ id: "s", phone: "  ", source_contact_id: "k1" }, leads, kontakte), "0171 222");
  });

  test("ohne Quelle keine Nummer", () => {
    assert.equal(leadNummerVon({ id: "s" }, leads, kontakte), null);
    assert.equal(leadNummerVon(undefined, leads, kontakte), null);
  });
});

/** Minimaler Stand-in für den Supabase-Client: from().select().in(). */
function fakeDb(tabellen: Record<string, Record<string, unknown>[]>) {
  return {
    from: (t: string) => ({
      select: () => ({
        in: async (_col: string, ids: string[]) => ({
          data: (tabellen[t] ?? []).filter((r) => ids.includes(r.id as string)),
          error: null,
        }),
      }),
    }),
  };
}

describe("ergaenzeLeadNummern", () => {
  test("Setting aus LinkedIn bekommt die Kontakt-Nummer, Closing erbt über nachgeladenes Setting", async () => {
    const db = fakeDb({
      contacts: [{ id: "k1", phone: "0171 222" }],
      phone_leads: [{ id: "l1", phone: "+49 170 111" }],
      setting_calls: [{ id: "s2", phone: null, source_contact_id: null, source_phone_lead_id: "l1" }],
    });
    const settings: { id: string; phone: string | null; source_contact_id: string | null; lead_phone?: string | null }[] = [
      { id: "s1", phone: null, source_contact_id: "k1" },
    ];
    const closings: { id: string; setting_call_id: string | null; lead_phone?: string | null }[] = [
      { id: "c1", setting_call_id: "s1" },
      { id: "c2", setting_call_id: "s2" },
      { id: "c3", setting_call_id: null },
    ];
    await ergaenzeLeadNummern(db, settings, closings);
    assert.equal(settings[0].lead_phone, "0171 222");
    assert.equal(closings[0].lead_phone, "0171 222");
    assert.equal(closings[1].lead_phone, "+49 170 111");
    assert.equal(closings[2].lead_phone, null);
  });

  test("ein kaputter Client lässt die Seite stehen", async () => {
    const settings: { id: string; lead_phone?: string | null }[] = [{ id: "s1" }];
    await ergaenzeLeadNummern({ from: () => { throw new Error("weg"); } }, settings, []);
    assert.equal(settings[0].lead_phone, null);
  });
});

describe("TerminEvent.phone", () => {
  test("Closing zeigt die geerbte Nummer, Setting fällt auf lead_phone zurück", () => {
    const setting = {
      id: "s1",
      lead_name: "A",
      company: null,
      status: "offen",
      show_status: null,
      appointment_at: null,
      phone: null,
      lead_phone: "0171 222",
    } as unknown as SettingCall;
    const closing = {
      id: "c1",
      lead_name: "A",
      company: null,
      status: "offen",
      show_status: null,
      call_at: null,
      lead_phone: "0171 222",
    } as unknown as ClosingCall;
    const { ohneTermin } = buildEvents([setting], [closing], new Map(), "2026-12-18", null);
    assert.deepEqual(
      ohneTermin.map((e) => [e.kind, e.phone]),
      [
        ["setting", "0171 222"],
        ["closing", "0171 222"],
      ],
    );
  });

  test("tel-Link ohne Leer- und Trennzeichen", () => {
    assert.equal(telHref("+49 (170) 111-22"), "tel:+4917011122");
  });
});
