// Filterleiste in „Heute“ (04.12.2026) — die Regeln als Verhalten.

import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  LEERER_FILTER,
  filterInUrl,
  filtere,
  kontaktVon,
  optionsZahlen,
  parseFilterAuswahl,
  standVon,
  umschalten,
  wirksamerFilter,
  type FilterbarerEintrag,
  type NachfassFilterAuswahl,
} from "@/lib/nachfassFilter";

const P1 = "11111111-1111-4111-8111-111111111111";

function e(over: Partial<FilterbarerEintrag> & { key: string }): FilterbarerEintrag {
  return {
    quelle: "termin",
    art: "setting",
    id: over.key,
    name: over.key,
    firma: null,
    faelligAm: null,
    koernung: "tag",
    ergebnisFehlt: false,
    lebenszeichen: null,
    kontakte: [],
    zustand: "offen",
    closingNachfassen: false,
    abgesagt: false,
    personId: P1,
    recycle: null,
    ...over,
  };
}

const settingNoShow = e({ key: "s1", zustand: "no_show" });
const settingOffen = e({ key: "s2" });
const closingNachfassen = e({ key: "c1", art: "closing", zustand: "verlegt", closingNachfassen: true });
const closingNoShow = e({ key: "c2", art: "closing", zustand: "no_show", personId: null });
const rueckruf = e({ key: "r1", quelle: "rueckruf", art: "phone_lead", zustand: null, koernung: "minute" });
const lead = e({ key: "l1", quelle: "recycling", art: "contact", zustand: null, recycle: { reason: "fu_exhausted" } });
const alle = [settingNoShow, settingOffen, closingNachfassen, closingNoShow, rueckruf, lead];

const f = (over: Partial<NachfassFilterAuswahl>): NachfassFilterAuswahl => ({ ...LEERER_FILTER, ...over });
const keys = (l: FilterbarerEintrag[]) => l.map((x) => x.key);

describe("Stand eines Eintrags", () => {
  test("Ergebnis fehlt schlägt alles, Nachfassen schlägt die Absage", () => {
    assert.equal(standVon(e({ key: "x", ergebnisFehlt: true, zustand: "no_show" })), "ergebnis_fehlt");
    assert.equal(standVon(e({ key: "x", closingNachfassen: true, abgesagt: true })), "nachfassen");
    assert.equal(standVon(e({ key: "x", abgesagt: true })), "abgesagt");
    assert.equal(standVon(e({ key: "x", zustand: "show" })), "erschienen");
    assert.equal(standVon(e({ key: "x" })), "kein_termin");
  });
  test("Rückrufe und Wiedervorlagen haben keinen", () => {
    assert.equal(standVon(rueckruf), null);
    assert.equal(standVon(lead), null);
  });
});

describe("Filtern", () => {
  test("leer = alles", () => {
    assert.deepEqual(keys(filtere(alle, LEERER_FILTER)), keys(alle));
  });
  test("innerhalb einer Achse ODER", () => {
    assert.deepEqual(keys(filtere(alle, f({ stand: ["no_show", "nachfassen"] }))), ["s1", "c1", "c2"]);
  });
  test("zwischen den Achsen UND: Closing UND No-Show", () => {
    assert.deepEqual(keys(filtere(alle, f({ art: ["closing"], stand: ["no_show"] }))), ["c2"]);
  });
  test("ein Stand-Filter blendet Rückrufe aus", () => {
    assert.ok(!keys(filtere(alle, f({ stand: ["kein_termin"] }))).includes("r1"));
  });
  test("Person: ohne Zuständigen ist wählbar", () => {
    assert.deepEqual(keys(filtere(alle, f({ person: ["ohne"] }))), ["c2"]);
  });
  test("Grund aus der Wiedervorlage", () => {
    assert.deepEqual(keys(filtere(alle, f({ grund: ["fu_exhausted"] }))), ["l1"]);
  });
});

describe("Kontakt-Lage", () => {
  const n = (t: string) => ({ ergebnis: "nicht_erreicht" as const, created_at: t });
  test("ohne Protokoll: noch kein Kontakt", () => {
    assert.deepEqual(kontaktVon({ kontakte: [] }), ["nie"]);
  });
  test("der neueste Eintrag zählt", () => {
    assert.deepEqual(kontaktVon({ kontakte: [{ ergebnis: "erreicht", created_at: "2" }, n("1")] }), ["erreicht"]);
  });
  test("ab fünf Versuchen in Folge zusätzlich „aufgeben“", () => {
    assert.deepEqual(kontaktVon({ kontakte: [n("5"), n("4"), n("3"), n("2"), n("1")] }), ["nicht_erreicht", "aufgeben"]);
  });
});

describe("Zahlen an den Optionen", () => {
  test("gerechnet mit den ANDEREN Achsen", () => {
    const z = optionsZahlen(alle, f({ art: ["closing"], stand: ["no_show"] }), "stand");
    assert.equal(z.get("no_show"), 1, "nur Closing-No-Shows");
    assert.equal(z.get("nachfassen"), 1);
    assert.equal(z.get("kein_termin"), undefined);
    const a = optionsZahlen(alle, f({ art: ["closing"], stand: ["no_show"] }), "art");
    assert.equal(a.get("setting"), 1, "Klick auf Erstgespräch brächte den Setting-No-Show");
  });
});

describe("Wirksamkeit je Ansicht", () => {
  const voll = f({ stand: ["no_show"], grund: ["preis"], person: [P1], art: ["closing"] });
  test("Wiedervorlage: kein Stand, aber Grund", () => {
    const w = wirksamerFilter(voll, { wiedervorlage: true, alle: false });
    assert.deepEqual(w, f({ art: ["closing"], grund: ["preis"] }));
  });
  test("eine Art, die es in der Ansicht nicht gibt, filtert dort nicht", () => {
    const g = f({ art: ["lead", "closing"] });
    assert.deepEqual(wirksamerFilter(g, { wiedervorlage: false, alle: false }).art, ["closing"]);
    assert.deepEqual(wirksamerFilter(f({ art: ["rueckruf"] }), { wiedervorlage: true, alle: false }).art, []);
  });
  test("sonst: Stand, kein Grund; Person nur in „Ganze Organisation“", () => {
    assert.deepEqual(wirksamerFilter(voll, { wiedervorlage: false, alle: true }), f({ art: ["closing"], stand: ["no_show"], person: [P1] }));
  });
});

describe("Adresse", () => {
  test("liest Listen, verwirft Unbekanntes", () => {
    const p = parseFilterAuswahl({ art: "closing,quatsch", stand: "no_show", person: `${P1},keine-uuid`, grund: "Preis!" });
    assert.deepEqual(p, f({ art: ["closing"], stand: ["no_show"], person: [P1] }));
  });
  test("alter Schalter ?quelle= wird zur Art", () => {
    assert.deepEqual(parseFilterAuswahl({ quelle: "termin" }).art, ["setting", "closing"]);
    assert.deepEqual(parseFilterAuswahl({ quelle: "rueckruf" }).art, ["rueckruf"]);
    assert.deepEqual(parseFilterAuswahl({ quelle: "termin", art: "closing" }).art, ["closing"], "neuer Parameter gewinnt");
  });
  test("Hin und zurück, ohne den alten Parameter", () => {
    const url = new URL("https://x.test/nachfassen?quelle=termin&reiter=wartet");
    const filter = umschalten(f({ art: ["setting"] }), "stand", "no_show");
    filterInUrl(url, filter);
    assert.equal(url.searchParams.get("quelle"), null);
    assert.equal(url.searchParams.get("reiter"), "wartet");
    assert.deepEqual(parseFilterAuswahl(Object.fromEntries(url.searchParams)), filter);
  });
});
