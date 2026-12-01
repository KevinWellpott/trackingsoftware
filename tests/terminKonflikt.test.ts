// Warnung „zu der Zeit liegt schon ein Termin" im Power-Dialer
// (src/lib/terminKonflikt.ts). Neue Termine aus dem Dialer sind Erstgespräche
// (30 min), ein stehendes Closing dauert 60 min. Dezember = UTC+1.

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { findeTerminKonflikte, type BelegterTermin } from "@/lib/terminKonflikt";

const setting10: BelegterTermin = { id: "s1", kind: "setting", at: "2026-12-03T09:00:00.000Z", name: "Muster GmbH", phoneLeadId: "lead-a" };
const closing14: BelegterTermin = { id: "c1", kind: "closing", at: "2026-12-03T13:00:00.000Z", name: "Beispiel AG" };
const belegt = [setting10, closing14];

describe("findeTerminKonflikte", () => {
  test("gleiche Uhrzeit ist ein Konflikt, mit Berliner Zeitspanne", () => {
    const k = findeTerminKonflikte("2026-12-03T10:00", belegt);
    assert.equal(k.length, 1);
    assert.equal(k[0].id, "s1");
    assert.equal(k[0].zeit, "10:00–10:30");
  });

  test("halb überlappend ist ein Konflikt", () => {
    assert.equal(findeTerminKonflikte("2026-12-03T09:45", belegt).length, 1);
    assert.equal(findeTerminKonflikte("2026-12-03T10:15", belegt).length, 1);
  });

  test("direkt hintereinander ist KEIN Konflikt", () => {
    assert.equal(findeTerminKonflikte("2026-12-03T10:30", belegt).length, 0);
    assert.equal(findeTerminKonflikte("2026-12-03T09:30", belegt).length, 0);
  });

  test("ein Closing belegt eine ganze Stunde", () => {
    const k = findeTerminKonflikte("2026-12-03T14:45", belegt);
    assert.equal(k.length, 1);
    assert.equal(k[0].zeit, "14:00–15:00");
    assert.equal(findeTerminKonflikte("2026-12-03T15:00", belegt).length, 0);
  });

  test("anderer Tag, leere Eingabe und ungültige Eingabe: keine Warnung", () => {
    assert.equal(findeTerminKonflikte("2026-12-04T10:00", belegt).length, 0);
    assert.equal(findeTerminKonflikte("", belegt).length, 0);
    assert.equal(findeTerminKonflikte("2026-12-03", belegt).length, 0);
  });

  test("der eigene Termin desselben Leads zählt beim Neu-Terminieren nicht", () => {
    assert.equal(findeTerminKonflikte("2026-12-03T10:00", belegt, { ohnePhoneLeadId: "lead-a" }).length, 0);
    assert.equal(findeTerminKonflikte("2026-12-03T10:00", belegt, { ohnePhoneLeadId: "lead-b" }).length, 1);
  });
});
