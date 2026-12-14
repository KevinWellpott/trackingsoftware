// Markierungen in „Heute“ (14.12.2026, Migration 0055) — die Regeln als Verhalten.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";

import {
  KEINE_MARKIERUNG,
  ausserhalbKeys,
  idsNachArt,
  istMarkiert,
  labelsVon,
  markierungKey,
  markierungenFuer,
  nachKey,
  type MarkierungRow,
} from "@/lib/markierung";
import { LEERER_FILTER, filtere, parseFilterAuswahl, wirksamerFilter, type FilterbarerEintrag } from "@/lib/nachfassFilter";
import { GRUPPEN_REIHENFOLGE, REITER_GRUPPEN, parseReiter } from "@/lib/nachfassRegel";

const ICH = "11111111-1111-4111-8111-111111111111";
const KOLLEGE = "22222222-2222-4222-8222-222222222222";
const S1 = "aaaaaaaa-0000-4000-8000-000000000001";
const C1 = "aaaaaaaa-0000-4000-8000-000000000002";
const L1 = "aaaaaaaa-0000-4000-8000-000000000003";
const K1 = "aaaaaaaa-0000-4000-8000-000000000004";

const namen = new Map([
  [ICH, "Simon"],
  [KOLLEGE, "Kevin"],
]);

let n = 0;
function row(over: Partial<MarkierungRow>): MarkierungRow {
  n += 1;
  return {
    id: `m${n}`,
    setting_call_id: null,
    closing_call_id: null,
    contact_id: null,
    phone_lead_id: null,
    label: "in_absprache",
    notiz: null,
    sichtbarkeit: "organisation",
    created_by_user_id: ICH,
    updated_by_user_id: ICH,
    updated_at: "2026-12-14T09:00:00Z",
    ...over,
  };
}

describe("Schlüssel und Gruppierung", () => {
  test("der Schlüssel ist derselbe wie im Eingang", () => {
    assert.equal(markierungKey(row({ setting_call_id: S1 })), `setting:${S1}`);
    assert.equal(markierungKey(row({ closing_call_id: C1 })), `closing:${C1}`);
    assert.equal(markierungKey(row({ phone_lead_id: L1 })), `phone_lead:${L1}`);
    assert.equal(markierungKey(row({ contact_id: K1 })), `contact:${K1}`);
    assert.equal(markierungKey(row({})), null);
  });

  test("unbekannte Labels und Sichtbarkeiten fallen still weg", () => {
    const by = nachKey([row({ setting_call_id: S1, label: "quatsch" }), row({ setting_call_id: S1, sichtbarkeit: "team" })]);
    assert.equal(by.size, 0);
  });

  test("IDs je Art", () => {
    assert.deepEqual(idsNachArt([`setting:${S1}`, `phone_lead:${L1}`, "kaputt"]), {
      setting: [S1],
      closing: [],
      contact: [],
      phone_lead: [L1],
    });
  });
});

describe("markierungenFuer: die Markierung folgt dem Lead", () => {
  test("eigene Markierung am Vorgang selbst", () => {
    const by = nachKey([row({ setting_call_id: S1, label: "wichtig", notiz: "  Chef fragt  " })]);
    const m = markierungenFuer([`setting:${S1}`], by, ICH, namen);
    assert.equal(m.organisation?.label, "wichtig");
    assert.equal(m.organisation?.notiz, "Chef fragt");
    assert.equal(m.organisation?.vonName, "Simon");
    assert.equal(m.organisation?.geerbt, false);
    assert.equal(m.privat, null);
  });

  test("ein Closing erbt die Markierung seines Rückrufs — als geerbt gekennzeichnet", () => {
    const by = nachKey([row({ phone_lead_id: L1, label: "wartet" })]);
    const m = markierungenFuer([`closing:${C1}`, `setting:${S1}`, `phone_lead:${L1}`], by, ICH, namen);
    assert.equal(m.organisation?.label, "wartet");
    assert.equal(m.organisation?.geerbt, true);
    assert.equal(m.organisation?.art, "phone_lead");
    assert.equal(m.organisation?.bezugId, L1);
  });

  test("die nächstgelegene gewinnt", () => {
    const by = nachKey([row({ phone_lead_id: L1, label: "wartet" }), row({ closing_call_id: C1, label: "angebot" })]);
    const m = markierungenFuer([`closing:${C1}`, `phone_lead:${L1}`], by, ICH, namen);
    assert.equal(m.organisation?.label, "angebot");
    assert.equal(m.organisation?.geerbt, false);
  });

  test("privat zählt nur die eigene — fremde private bleiben unsichtbar", () => {
    const by = nachKey([
      row({ setting_call_id: S1, sichtbarkeit: "privat", created_by_user_id: KOLLEGE, label: "wichtig" }),
      row({ setting_call_id: S1, sichtbarkeit: "privat", created_by_user_id: ICH, label: "angebot" }),
    ]);
    const m = markierungenFuer([`setting:${S1}`], by, ICH, namen);
    assert.equal(m.privat?.label, "angebot");
    assert.equal(m.organisation, null);
    const kollege = markierungenFuer([`setting:${S1}`], by, KOLLEGE, namen);
    assert.equal(kollege.privat?.label, "wichtig");
  });

  test("Organisation und privat zugleich; Labels für den Filter ohne Doppel", () => {
    const by = nachKey([
      row({ setting_call_id: S1, label: "in_absprache" }),
      row({ setting_call_id: S1, sichtbarkeit: "privat", label: "in_absprache" }),
    ]);
    const m = markierungenFuer([`setting:${S1}`], by, ICH, namen);
    assert.ok(m.organisation && m.privat);
    assert.deepEqual(labelsVon(m), ["in_absprache"]);
    assert.ok(istMarkiert(m));
    assert.ok(!istMarkiert(KEINE_MARKIERUNG));
  });

  test("geändert von jemand anderem wird genannt, sonst nicht", () => {
    const by = nachKey([row({ setting_call_id: S1, updated_by_user_id: KOLLEGE })]);
    assert.equal(markierungenFuer([`setting:${S1}`], by, ICH, namen).organisation?.geaendertVonName, "Kevin");
    const by2 = nachKey([row({ setting_call_id: S1 })]);
    assert.equal(markierungenFuer([`setting:${S1}`], by2, ICH, namen).organisation?.geaendertVonName, null);
  });
});

describe("ausserhalbKeys: keine Markierung wird unsichtbar", () => {
  const by = nachKey([
    row({ setting_call_id: S1 }), // meine, Organisation
    row({ closing_call_id: C1, created_by_user_id: KOLLEGE }), // Kollege, Organisation
    row({ phone_lead_id: L1, sichtbarkeit: "privat", created_by_user_id: KOLLEGE }), // fremd privat
    row({ contact_id: K1, sichtbarkeit: "privat" }), // meine privat
  ]);

  test("„Meine“: eigene Organisations- und private Markierungen", () => {
    assert.deepEqual(ausserhalbKeys(by, new Set(), ICH, ICH).sort(), [`contact:${K1}`, `setting:${S1}`].sort());
  });

  test("„Ganze Organisation“: alle der Organisation plus die eigenen privaten", () => {
    assert.deepEqual(
      ausserhalbKeys(by, new Set(), ICH, null).sort(),
      [`closing:${C1}`, `contact:${K1}`, `setting:${S1}`].sort(),
    );
  });

  test("was in „Heute“ steht (auch über die Kette), steht nicht doppelt da", () => {
    assert.deepEqual(ausserhalbKeys(by, new Set([`setting:${S1}`, `contact:${K1}`]), ICH, ICH), []);
  });
});

describe("Reiter und Filter", () => {
  test("„Markiert“ ist ein Reiter über alle Gruppen", () => {
    assert.equal(parseReiter("markiert"), "markiert");
    assert.deepEqual([...REITER_GRUPPEN.markiert], [...GRUPPEN_REIHENFOLGE]);
    // Fällig bleibt unverändert — das Badge zählt nichts Neues.
    assert.deepEqual([...REITER_GRUPPEN.faellig], ["ergebnis_fehlt", "ueberfaellig", "heute"]);
  });

  test("die Markierungs-Achse liest die Adresse und filtert", () => {
    const f = parseFilterAuswahl({ markierung: "wartet,quatsch" });
    assert.deepEqual(f.markierung, ["wartet"]);
    const basis: FilterbarerEintrag = {
      key: "a",
      quelle: "termin",
      art: "setting",
      id: "a",
      name: "A",
      firma: null,
      faelligAm: null,
      koernung: "tag",
      ergebnisFehlt: false,
      lebenszeichen: null,
      kontakte: [],
      zustand: "offen",
      closingNachfassen: false,
      abgesagt: false,
      personId: null,
      recycle: null,
    };
    const markiert = {
      ...basis,
      key: "b",
      markierungen: markierungenFuer([`setting:${S1}`], nachKey([row({ setting_call_id: S1, label: "wartet" })]), ICH, namen),
    };
    assert.deepEqual(
      filtere([basis, markiert], { ...LEERER_FILTER, markierung: ["wartet"] }).map((e) => e.key),
      ["b"],
    );
  });

  test("in „Markiert“ gilt jede Art, die Markierung wirkt überall", () => {
    const f = { ...LEERER_FILTER, art: ["lead" as const, "rueckruf" as const], markierung: ["wichtig" as const] };
    assert.deepEqual(wirksamerFilter(f, { wiedervorlage: false, alle: false, markiert: true }).art, ["lead", "rueckruf"]);
    assert.deepEqual(wirksamerFilter(f, { wiedervorlage: false, alle: false }).art, ["rueckruf"]);
    assert.deepEqual(wirksamerFilter(f, { wiedervorlage: true, alle: false }).markierung, ["wichtig"]);
  });
});

describe("Migration 0055", () => {
  const sql = readFileSync("supabase/migrations/20260404000055_lead_markierungen.sql", "utf8");

  test("genau ein Bezug, feste Labels, zwei Sichtbarkeiten", () => {
    assert.match(sql, /num_nonnulls\(setting_call_id, closing_call_id, contact_id, phone_lead_id\) = 1/);
    assert.match(sql, /label in \('in_absprache', 'wichtig', 'wartet', 'angebot'\)/);
    assert.match(sql, /sichtbarkeit in \('privat', 'organisation'\)/);
  });

  test("je Lead eine Organisations-Markierung, je Person eine private", () => {
    assert.match(sql, /unique index if not exists lead_markierungen_org_uniq\s+on public\.lead_markierungen \(bezug\) where sichtbarkeit = 'organisation'/);
    assert.match(sql, /unique index if not exists lead_markierungen_privat_uniq\s+on public\.lead_markierungen \(bezug, created_by_user_id\) where sichtbarkeit = 'privat'/);
  });

  test("RLS: privat sieht nur, wer sie gesetzt hat; kein workspace-FK; anon draußen", () => {
    assert.match(sql, /enable row level security/);
    const policies = sql.match(/create policy lead_markierungen_(select|insert|update|delete)/g) ?? [];
    assert.equal(policies.length, 4);
    assert.ok((sql.match(/sichtbarkeit = 'organisation' or created_by_user_id = \(select auth\.uid\(\)\)/g) ?? []).length >= 3);
    assert.doesNotMatch(sql, /references public\.workspaces/);
    assert.match(sql, /revoke all on public\.lead_markierungen from anon/);
  });
});

describe("Verdrahtung", () => {
  const loader = readFileSync("src/lib/nachfassenData.ts", "utf8");
  const eingang = readFileSync("src/components/nachfassen/NachfassEingang.tsx", "utf8");
  const action = readFileSync("src/app/actions/markierung.ts", "utf8");

  test("Badge und Dashboard laden keine Markierungen", () => {
    assert.match(loader, /if \(!schlank\) \{\s+const markRows/);
  });

  test("die Schreibpfade laufen unter der RLS der Person, ohne Service-Schlüssel", () => {
    assert.doesNotMatch(action, /createAdminClient|supabase\/admin/);
    assert.match(action, /from\("lead_markierungen"\)/);
  });

  test("Markier-Spalte und Taste M in jeder Zeile", () => {
    assert.match(eingang, /<MarkierKnopf art=\{e\.art\}/);
    assert.match(eingang, /\["j", "k", "e", "t", "m"\]/);
  });
});
