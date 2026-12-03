// „Falsch qualifiziert" im Closing (Migration 0053).
//
// Der Closer markiert ein Closing so, wenn der Lead schon im Erstgespräch
// hätte aussortiert werden müssen. Zwei Folgen müssen überall gleich gelten,
// sonst zeigt jede Seite eine andere Abschlussrate:
//   1. Der Fall zählt beim SETTER (Setting-Tab, Vergleichsseite).
//   2. Er fällt aus dem Nenner der Abschlussrate des Closers (Closing-Tab,
//      Funnel-Tab, Vergleichsseite).
//
// Tabs und Mapper ziehen Server-Importe nach sich und werden deshalb am
// Quelltext geprüft — dieselbe Bauart wie vergleichNenner.test.ts.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, test } from "node:test";

import {
  CLOSING_LOST_REASON_CHOICES,
  CLOSING_LOST_REASON_CODES,
  CLOSING_LOST_REASON_LABELS,
  istFalschQualifiziert,
} from "@/lib/types";
import { RECYCLE_REASON_LABELS } from "@/lib/recycleCadence";
import { metricOf, metricSources } from "@/lib/compare/metrics";

const read = (rel: string): string =>
  readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8").replace(/\r\n/g, "\n");

describe("Der Code", () => {
  test("ist ein gültiger Verlustgrund mit Label, auch für das Recycling-Badge", () => {
    assert.ok(CLOSING_LOST_REASON_CODES.includes("falsch_qualifiziert"));
    assert.equal(CLOSING_LOST_REASON_LABELS.falsch_qualifiziert, "Falsch qualifiziert");
    assert.equal(RECYCLE_REASON_LABELS.falsch_qualifiziert, "Falsch qualifiziert");
  });

  test("steht NICHT in der Auswahl von „Verloren“ — dafür gibt es den eigenen Knopf", () => {
    assert.ok(!CLOSING_LOST_REASON_CHOICES.includes("falsch_qualifiziert"));
    assert.equal(CLOSING_LOST_REASON_CHOICES.length, CLOSING_LOST_REASON_CODES.length - 1);
  });

  test("istFalschQualifiziert verlangt Verloren UND den Code", () => {
    assert.equal(istFalschQualifiziert({ status: "verloren", lost_reason_code: "falsch_qualifiziert" }), true);
    assert.equal(istFalschQualifiziert({ status: "verloren", lost_reason_code: "falsche_zielgruppe" }), false);
    // Nach „Ergebnis zurücksetzen" oder einem neuen Ergebnis bleibt ein alter
    // Code nicht wirksam stehen.
    assert.equal(istFalschQualifiziert({ status: "gewonnen", lost_reason_code: "falsch_qualifiziert" }), false);
    assert.equal(istFalschQualifiziert({ status: "verloren", lost_reason_code: null }), false);
  });

  test("Migration 0053 erlaubt den Code und lässt den Recycling-CHECK aus 0033 stehen", () => {
    const sql = read("../supabase/migrations/20260404000053_closing_falsch_qualifiziert.sql");
    assert.match(sql, /'kein_fit', 'falsch_qualifiziert', 'sonstiges'/);
    // Gelöscht wird nur, was GENAU auf der einen Spalte sitzt — der CHECK
    // „falsche_zielgruppe/kein_fit nie mit Datum" sitzt auf zweien.
    assert.match(sql, /c\.conkey = array\[a\.attnum\]/);
  });
});

describe("Abschlussrate des Closers — ohne „Falsch qualifiziert“, überall gleich", () => {
  test("Vergleichsseite: Nenner ist closing_win_base, gefüllt aus den Closings", () => {
    const m = metricOf("winrate");
    assert.ok(m);
    assert.equal(m.den, "closing_win_base");
    assert.deepEqual(metricSources(m), ["closing"]);
    assert.match(
      read("../src/lib/compare/facts.ts"),
      /closing_win_base: r\.show_status === "show" && !istFalschQualifiziert\(r\) \? 1 : 0,/,
    );
  });

  test("Closing-Tab: Kachel, Tabelle, Vorperiode und Verlauf rechnen über winRateOf / winBase", () => {
    const tab = read("../src/components/analyse/tabs/ClosingTab.tsx");
    assert.match(tab, /return pct\(t\.won, t\.shows - t\.falschQualiShows\);/);
    assert.match(tab, /const winRate = winRateOf\(sum\);/);
    assert.match(tab, /const prevWinRate = winRateOf\(prev\);/);
    assert.match(tab, /winRate: winRateOf\(t\),/);
    assert.match(tab, /denominator: winBaseByBucket,/);
    // Keine Stelle rechnet die Abschlussrate noch gegen die rohen Shows.
    assert.doesNotMatch(tab, /pct\((sum|t|prev)\.won, (sum|t|prev)\.shows\)/);
  });

  test("Funnel-Tab: die Abschlussrate im Verlauf rechnet gegen winBase", () => {
    const tab = read("../src/components/analyse/tabs/FunnelTab.tsx");
    assert.match(tab, /label: "Abschlussrate", kind: "rate", values: byBucket\.won, denominator: byBucket\.winBase/);
    assert.match(tab, /if \(show && !istFalschQualifiziert\(r\)\) addBucket\(byBucket\.winBase, day\);/);
  });
});

describe("Beim Setter gezählt", () => {
  test("Setting-Tab: falsch qualifiziert ÷ qualifiziert, am Setting gebucht", () => {
    const tab = read("../src/components/analyse/tabs/SettingTab.tsx");
    assert.match(tab, /falschQuali: pct\(t\.falschQuali, t\.quali\),/);
    assert.match(tab, /isQualified\(r\) && falschQualiSettings\.has\(r\.id\)/);
  });

  test("Vergleichsseite: dieselbe Quote, Quelle ist die Setting-Zeile", () => {
    const m = metricOf("falsch_quali_quote");
    assert.ok(m);
    assert.equal(m.num, "setting_falsch_quali");
    assert.equal(m.den, "setting_quali");
    assert.deepEqual(metricSources(m), ["setting"]);
  });
});
