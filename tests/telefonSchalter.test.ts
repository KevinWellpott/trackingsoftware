// Telefon-Schalter je Person (16.12.2026, Migration 0056): Rückruf und
// Gatekeeper/Entscheider im Call-Modus, jeder schaltet für sich, Standard aus.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, test } from "node:test";

import { TELEFON_SCHALTER_AUS, TELEFON_SCHALTER_SPALTE } from "@/lib/telefonSchalter";

function read(relative: string): string {
  return readFileSync(fileURLToPath(new URL(`../${relative}`, import.meta.url)), "utf8").replace(/\r\n/g, "\n");
}

const MIGRATION = read("supabase/migrations/20260404000056_telefon_schalter.sql");
const ACTION = read("src/app/actions/telefonSchalter.ts");
const LIB = read("src/lib/telefonSchalter.ts");
const RUNNER = read("src/components/telefon/CallModeRunner.tsx");
const TEL_PAGE = read("src/app/(dashboard)/telefon/[listId]/page.tsx");
const SETTINGS = read("src/app/(dashboard)/settings/page.tsx");

describe("Speicherung je Person", () => {
  test("zwei Spalten an profiles, Standard aus, nicht NULL", () => {
    assert.match(MIGRATION, /add column if not exists dialer_rueckruf\s+boolean not null default false/);
    assert.match(MIGRATION, /add column if not exists dialer_gatekeeper boolean not null default false/);
    assert.deepEqual(TELEFON_SCHALTER_AUS, { rueckruf: false, gatekeeper: false });
    assert.deepEqual(TELEFON_SCHALTER_SPALTE, { rueckruf: "dialer_rueckruf", gatekeeper: "dialer_gatekeeper" });
  });

  test("die Action ändert nur die EIGENE Zeile — die ID kommt aus der Sitzung", () => {
    assert.match(ACTION, /\.eq\("user_id", access\.user\.id\)/);
    assert.ok(!/userId\s*[:,)]/.test(ACTION.split("export async function setTelefonSchalter")[1].split("{")[0]), "Action nimmt eine fremde User-ID an");
    assert.ok(!ACTION.includes("createAdminClient"), "Schalter laufen über die RLS, nicht den Service-Key");
  });

  test("fehlende Migration heißt „aus“, nicht Absturz", () => {
    assert.match(LIB, /if \(error\) return \{ \.\.\.TELEFON_SCHALTER_AUS, verfuegbar: false \}/);
    assert.match(ACTION, /42703/);
  });
});

describe("Verdrahtung", () => {
  test("Call-Modus bekommt die Schalter der ANGEMELDETEN Person, nicht der Datensicht", () => {
    assert.match(TEL_PAGE, /loadTelefonSchalter\(supabase, access\.user\.id\)/);
    assert.match(TEL_PAGE, /schalter=\{\{ rueckruf: schalter\.rueckruf, gatekeeper: schalter\.gatekeeper \}\}/);
    assert.match(SETTINGS, /loadTelefonSchalter\(sb, access\.user\.id\)/);
    assert.match(SETTINGS, /<TelefonSchalterKarte/);
  });

  test("ohne Prop bleibt der Dialer wie seit dem 28.11.", () => {
    assert.match(RUNNER, /schalter = TELEFON_SCHALTER_AUS,/);
  });

  test("Taste 5 öffnet Rückruf nur mit eingeschaltetem Schalter", () => {
    assert.match(RUNNER, /e\.key === OUTCOME_KEYS\.rueckruf && schalter\.rueckruf/);
  });

  test("Dock bekommt eine Spalte mehr, wenn Rückruf an ist", () => {
    assert.match(RUNNER, /className="cm-outs" data-rueckruf=\{schalter\.rueckruf \? "" : undefined\}/);
  });
});
