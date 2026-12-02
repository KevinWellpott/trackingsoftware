// Suche in „Heute“ — die Regeln für Suchbegriffe (src/lib/suchText.ts).
// Anlass: „Ömer Hüseyin“ war über „omer huseyin“ nicht zu finden.

import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { columnGroupLocker, falten, likeValue, lockeresMuster, passtZuSuche, phoneSearchTerms, tokenize } from "@/lib/suchText";

describe("falten", () => {
  test("Umlaute, ß und türkische Buchstaben auf die Grundform", () => {
    assert.equal(falten("Ömer Hüseyin"), "omer huseyin");
    assert.equal(falten("Straße"), "strasse");
    assert.equal(falten("Şahin Çelik Doğan Yılmaz"), "sahin celik dogan yilmaz");
  });
  test("Umschreibung ue/oe/ae gilt wie der Umlaut", () => {
    assert.equal(falten("Mueller"), falten("Müller"));
    assert.equal(falten("Goetz"), falten("Götz"));
  });
});

describe("passtZuSuche", () => {
  test("findet über Umlaute hinweg, in beide Richtungen", () => {
    assert.ok(passtZuSuche("omer huseyin", ["Ömer Hüseyin"]));
    assert.ok(passtZuSuche("Hüseyin", ["Huseyin GmbH"]));
    assert.ok(passtZuSuche("mueller", ["Müller"]));
  });
  test("alle Token müssen vorkommen, jedes darf in einem anderen Feld stehen", () => {
    assert.ok(passtZuSuche("ömer titan", ["Ömer Hüseyin", "Titan Bau"]));
    assert.ok(!passtZuSuche("ömer schmidt", ["Ömer Hüseyin", "Titan Bau"]));
  });
  test("leere oder fehlende Felder stören nicht", () => {
    assert.ok(passtZuSuche("hüseyin", [null, "Ömer Hüseyin", undefined]));
    assert.ok(!passtZuSuche("   ", ["Ömer"]));
  });
  test("Telefonnummer ziffernweise mit Ländervorwahl", () => {
    assert.ok(passtZuSuche("0170 1234567", ["Ömer"], ["+491701234567"]));
    assert.ok(!passtZuSuche("0170 999", ["Ömer"], ["+491701234567"]));
  });
  test("Fremdtreffer des lockeren Musters fallen hier heraus", () => {
    // „_m_r“ träfe in SQL auch „Sommer“ — die JS-Regel nicht.
    assert.ok(!passtZuSuche("omer", ["Sommer GmbH"]));
  });
});

describe("lockeresMuster", () => {
  test("mehrdeutige Buchstaben werden zu _, Umlaute und Umschreibungen zu %", () => {
    assert.equal(lockeresMuster("huseyin"), '"%h__ey_n%"');
    assert.equal(lockeresMuster("Müller"), '"%m%ller%"');
    assert.equal(lockeresMuster("mueller"), '"%m%ller%"');
  });
  test("kurze oder eindeutige Token bekommen kein lockeres Muster", () => {
    assert.equal(lockeresMuster("om"), null);
    assert.equal(lockeresMuster("berlin"), '"%berl_n%"');
    assert.equal(lockeresMuster("kemp"), null);
  });
  test("LIKE-Zeichen im Begriff bleiben literal", () => {
    assert.equal(lockeresMuster("50%x_b"), null);
    assert.equal(likeValue("50%"), '"%50\\\\%%"');
  });
  test("die ODER-Gruppe enthält das genaue und das lockere Muster je Spalte", () => {
    const g = columnGroupLocker(["lead_name", "company"], "huseyin");
    assert.equal(
      g,
      'lead_name.ilike."%huseyin%",lead_name.ilike."%h__ey_n%",company.ilike."%huseyin%",company.ilike."%h__ey_n%"',
    );
  });
});

describe("tokenize und Telefon", () => {
  test("höchstens vier Token", () => {
    assert.deepEqual(tokenize("a b  c d e"), ["a", "b", "c", "d"]);
  });
  test("Nummern-Varianten", () => {
    assert.deepEqual(phoneSearchTerms("0170 12 34").sort(), ["01701234", "491701234"].sort());
    assert.deepEqual(phoneSearchTerms("Ömer"), []);
  });
});
