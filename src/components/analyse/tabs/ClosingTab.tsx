import type { CSSProperties, ReactNode } from "react";
import {
  BarChart3, CalendarCheck, ChevronRight, CreditCard, Euro, Eye, FileSignature, Filter, PieChart,
  Receipt, Timer, TrendingUp, Trophy, Users, Wallet, XCircle,
} from "lucide-react";
import type { AccessContext } from "@/lib/access";
import { createClient } from "@/lib/supabase/server";
import { berlinDateISO } from "@/lib/apptTime";
import { loadClosingCalls, loadSettingCalls } from "@/lib/analyseData";
import {
  NUM, bucketIndex, buildBuckets, bucketOf, closingEffDate, closingShowRate, eur, fmtPct, pct,
  settingEffDate, type Granularity,
} from "@/lib/analyse";
import { gespraechsPersonIn } from "@/lib/personResolution";
import { AnalyseSection } from "@/components/analyse/AnalyseSection";
import { ComparisonTable, type ComparisonRow } from "@/components/analyse/ComparisonTable";
import { Footnote, MetricTable, StatRow, type MetricColumn, type MetricRow } from "@/components/analyse/AnalyseTables";
import { BucketBarChart } from "@/components/analyse/AnalyseCharts";
import { CumulativeProgressChart } from "@/components/analyse/CumulativeProgressChart";
import { DistBars, DonutChart, KpiHero, QuoteColumns, KpiRow } from "@/components/analyse/AnalyseViz";
import { CLOSING_LOST_REASON_CODES, CLOSING_LOST_REASON_LABELS, istFalschQualifiziert } from "@/lib/types";

// Closing-Flow: Closing-Termine → Shows → Abschluss → Umsatz.
// Ein einziger Fetch deckt aktuelles UND Vorperioden-Fenster ab — der Split
// passiert in JS über closingEffDate.
//
// Oben stehen sechs Zahlen: Termine, Show-Quote, Abschlussrate — darunter die
// drei Geld-Kacheln Umsatz/Meeting, Ø-Deal und Umsatz. Sechs statt fünf, weil
// fünf Kacheln auf 3+2 umbrechen und die Leitzahl dann allein in der zweiten
// Reihe stand; der Ø-Deal lag ohnehin nur als Nebensatz im Aufklapper und
// füllt die sechste Stelle, ohne eine neue Rechnung mitzubringen.
// Darunter die zwei Fragen, die daraus folgen — wer holt die Cash-Termine,
// und woran sterben die verlorenen Deals. Alles Weitere liegt eingeklappt
// unter „Mehr Auswertungen".
//
// Genau EINE Leitzahl je Tab (`lead` an KpiHero): hier „Umsatz". Sie ist das
// Ergebnis, auf das die fünf anderen Kacheln zulaufen, und die einzige Zahl
// des Tabs, die außerhalb des Vertriebs jemanden interessiert. Sie steht
// zuletzt, weil der Trichter dorthin läuft — nicht davon weg.
//
// Die Setting-Calls kommen mit dazu, aber nicht als Kennzahl: sie liefern den
// Termin, gegen den die Abschluss-Geschwindigkeit gerechnet wird.
//
// Was hier bewusst NICHT (mehr) steht: eine Quellen-Tabelle. Gefragt war „durch
// WEN kamen die Termine" (das ist der Vergleich unten), nicht „woher" — und die
// Herkunft rechnet der Funnel-Tab als einziger in einer Zeile bis zum Umsatz
// durch. Drei Quellen-Tabellen im Analysebereich waren zwei zu viel.
//
// Ebenfalls entfallen: „Erinnerungs-Disziplin" und „Welcher Touch wirkt am
// stärksten?". Beide zählten `reminder_touches` und hatten als Gegenstand eine
// Kaskaden-Stufenlogik, die es mit dem Nachfass-Rückbau nicht mehr gibt — eine
// Quote über Stufen, die niemand mehr erzeugt, misst den Altbestand und danach
// nichts. Dieselbe Streichung im Setting-Tab.
//
// Personenachse: `personIn` (Zuweisung vor Ersteller). Beim Closing wog der
// alte Weg über `created_by_user_id` besonders schwer — ein Closing entsteht
// nur über „Qualifiziert" im Setting und wurde damit faktisch immer von
// derselben Person angelegt.

type Member = { user_id: string; username: string };

// Sammelzeile für Closings, deren Person nicht (mehr) zur Organisation gehört.
// Wortgleich mit dem Übersichts-Tab, damit beide dieselbe Gesamtsumme zeigen.
const OHNE = "Ohne Zuordnung";

/** Verlorene Deals ohne gesetzten Code — ehrlicher als sie auf „Sonstiges" zu buchen. */
const LOST_UNSET = "__ohne";

type Totals = {
  closings: number;
  /**
   * Abgesagte Termine — eine Teilmenge von `closings`, kein eigener Topf.
   *
   * „Closing-Termine" bleibt bewusst die volle Menge inklusive der abgesagten
   * (Kapazitätsfrage, docs §5); der Abzug greift nur im Nenner der Show-Quote,
   * wo eine Absage sonst als Nicht-Erschienen zählte.
   */
  abgesagt: number;
  shows: number;
  /** Erfasste No-Shows — mit `shows` der Nenner der Show-Quote (N10). */
  noShows: number;
  /**
   * Vergangene, nicht abgesagte Closings ohne jedes Ergebnis (Status „offen").
   * Sie stehen neben der Abschlussrate, weil sie sie drücken, ohne dass ein
   * Deal verloren wäre (Live-Test 26.11., N9).
   */
  ohneErgebnis: number;
  won: number;
  lost: number;
  /**
   * „Falsch qualifiziert" (Migration 0053) — eine Teilmenge von `lost`. Der
   * Fall geht auf das Erstgespräch zurück, nicht auf das Closing: Er zählt
   * beim Setter (Setting-Tab) und fällt aus dem Nenner der Abschlussrate.
   * `falschQualiShows` ist der Teil davon, der in `shows` steckt.
   */
  falschQuali: number;
  falschQualiShows: number;
  revenue: number;
};

const ZERO = (): Totals => ({
  closings: 0, abgesagt: 0, shows: 0, noShows: 0, ohneErgebnis: 0, won: 0, lost: 0,
  falschQuali: 0, falschQualiShows: 0, revenue: 0,
});

/**
 * Abschlussrate = gewonnen ÷ (Shows ohne „Falsch qualifiziert"). Ein Lead, der
 * schon im Erstgespräch hätte aussortiert werden müssen, war für den Closer
 * nicht gewinnbar — im Nenner drückte er dessen Quote für einen Fehler, den er
 * nicht gemacht hat. Dieselbe Regel steht im Funnel-Tab und auf der
 * Vergleichsseite (`closing_win_base`).
 */
function winRateOf(t: Pick<Totals, "won" | "shows" | "falschQualiShows">): number | null {
  return pct(t.won, t.shows - t.falschQualiShows);
}

/** Gegen die entschiedenen Deals — ebenfalls ohne „Falsch qualifiziert". */
function winDecidedOf(t: Pick<Totals, "won" | "lost" | "falschQuali">): number | null {
  return pct(t.won, t.won + t.lost - t.falschQuali);
}

const INT = new Intl.NumberFormat("de-DE");

// Abschluss-Geschwindigkeit: Tage vom Setting-Termin bis zum Closing-Gespräch.
const SPEED_BOUNDS = [0, 2, 7, 14, 30] as const;
const SPEED_LABELS = ["Selber Tag", "1–2 Tage", "3–7 Tage", "8–14 Tage", "15–30 Tage", "> 30 Tage"];

// Deal-Größen in Euro.
const SIZE_BOUNDS = [2000, 5000, 10000, 25000] as const;
const SIZE_LABELS = ["≤ 2k", "2–5k", "5–10k", "10–25k", "> 25k"];

// ── Info-Texte ───────────────────────────────────────────────
// Die Methodik-Erklärungen standen bis hierher als Fußnote unter jeder
// Sektion und verlängerten sie dauerhaft um drei bis sechs Zeilen. Sie liegen
// jetzt hinter dem Info-Icon am Sektionstitel — dieselbe Information, aber
// dort abrufbar, wo die Frage entsteht.
//
// `InfoText` setzt nur die Absätze; Schriftgröße und Farbe bringt das Popover
// mit (InfoPopover). Der Abstand kommt über `gap`, damit der letzte Absatz
// unten keinen überzähligen Rand gegen die Polsterung des Popovers setzt.
function InfoText({ children }: { children: ReactNode }) {
  return <div style={{ display: "flex", flexDirection: "column", gap: "var(--sp-4)" }}>{children}</div>;
}

const INFO_P: CSSProperties = { margin: 0 };
const INFO_STRONG: CSSProperties = { fontWeight: 600 };

/** %-Änderung vs. Vorperiode für Zähl-/EUR-KPIs; Vorwert 0 → null. */
function pctChange(cur: number, prev: number): number | null {
  if (prev === 0) return null;
  return Math.round(((cur - prev) / prev) * 1000) / 10;
}

/** Prozentpunkt-Differenz zweier Quoten; fehlende Basis (null) → null. */
function ppDelta(cur: number | null, prev: number | null): number | null {
  if (cur === null || prev === null) return null;
  return Math.round((cur - prev) * 10) / 10;
}

/** Umsatz je Closing-TERMIN — nicht je gewonnenem Deal (das ist der Ø-Deal). */
function revenuePerMeeting(revenue: number, closings: number): number | null {
  if (closings === 0) return null;
  return Math.round(revenue / closings);
}

/** "01.07. – 31.07." — Fußnote des Fortschritts-Charts. */
function rangeLabelOf(from: string, to: string): string {
  const d = (iso: string) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}.`;
  return `${d(from)} – ${d(to)}`;
}

/**
 * Aufklappbarer Bereich für die Detail-Auswertungen.
 *
 * Der Auftraggeber wollte den zweiten Teil des Tabs „erstmal" weghaben — nicht
 * für immer. Ein `<details>` kostet nichts (kein State, kein Client-JS) und
 * hält die Rechenwege am Leben; sie zu löschen hieße, sie beim nächsten „doch
 * wieder" komplett neu zu bauen.
 *
 * Alle Sektionen DARIN starten zugeklappt (`defaultOpen={false}`). Vorher riss
 * ein Klick sechs Sektionen gleichzeitig auf und verdreifachte die Seitenlänge
 * — genau das ließ den Tab überladen wirken. Damit ein zugeklappter Balken
 * trotzdem eine Entscheidung erlaubt, trägt jede Sektion ihre Menge bzw. ihren
 * Kernwert in der Meta-Zeile: ohne Zahl weiß niemand, ob dahinter 40 Zeilen
 * oder nichts steht.
 */
function MoreAnalyses({ meta, children }: { meta: string; children: ReactNode }) {
  return (
    <details className="fade-up" style={{ animationDelay: "560ms" }}>
      <summary
        className="collapse-summary"
        style={{
          display: "flex",
          alignItems: "center",
          gap: "var(--sp-4)",
          padding: "var(--sp-5) var(--sp-7)",
          cursor: "pointer",
          userSelect: "none",
          background: "var(--surface-1)",
        }}
      >
        <ChevronRight size={14} className="collapse-chevron" style={{ color: "var(--text-muted)", flexShrink: 0 }} />
        <span className="eyebrow">Mehr Auswertungen</span>
        <span className="eyebrow eyebrow-muted" style={{ marginLeft: "auto" }}>
          {meta}
        </span>
      </summary>
      <div style={{ display: "flex", flexDirection: "column", gap: "var(--sp-8)" }}>{children}</div>
    </details>
  );
}

export async function ClosingTab({
  access,
  from,
  to,
  prevFrom,
  prevTo,
  granularity,
  selectedMembers,
  canCompare,
  allSelected = false,
}: {
  access: AccessContext;
  from: string;
  to: string;
  selectedMembers: Member[];
  canCompare: boolean;
  prevFrom?: string;
  prevTo?: string;
  granularity?: Granularity;
  /**
   * `true`, wenn kein Personenfilter aktiv ist (alle Mitglieder ausgewählt).
   * Nur dann bekommen Closings ohne auflösbare Person eine „Ohne
   * Zuordnung"-Zeile; mit aktivem Filter wäre das ein Wiedereinschleusen
   * abgewählter Zeilen.
   */
  allSelected?: boolean;
}) {
  const supabase = await createClient();
  const hasPrev = Boolean(prevFrom && prevTo);

  const [allRows, settings] = await Promise.all([
    loadClosingCalls(supabase, access, canCompare),
    loadSettingCalls(supabase, access, canCompare),
  ]);
  const buckets = buildBuckets(from, to, granularity);
  // „Ohne Ergebnis" zählt nur Termine, die schon stattgefunden haben.
  const heuteTag = berlinDateISO(new Date().toISOString());

  // Setting-Index: Herkunft + Termin für Velocity und Quellen-Zuordnung.
  const settingById = new Map(settings.map((s) => [s.id, s]));

  const selectedIds = new Set(selectedMembers.map((m) => m.user_id));
  const nameById = new Map(selectedMembers.map((m) => [m.user_id, m.username]));

  const totals = new Map<string, Totals>();
  const revPerUser: Record<string, Record<string, number>> = {};
  // Lazy, weil "Ohne Zuordnung" erst entsteht, wenn eine solche Zeile auftaucht.
  const ensure = (name: string): Totals => {
    let t = totals.get(name);
    if (!t) {
      t = ZERO();
      totals.set(name, t);
      revPerUser[name] = {};
    }
    return t;
  };
  for (const m of selectedMembers) ensure(m.username);

  // Verlustgründe über den CODE (Migration 0029) statt über den Freitext:
  // „zu teuer", „Preis", „Budget nicht da" waren drei Balken mit je Häufigkeit
  // 1 — als Statistik unbrauchbar. Zusätzlich je Person, damit sichtbar wird,
  // an welchem Einwand WER hängenbleibt.
  const lostByCode = new Map<string, number>();
  const lostByCodePerson = new Map<string, Map<string, number>>();
  // Zahlungsarten gewonnener Deals: case-insensitiv dedupliziert,
  // erste Schreibweise gewinnt als Anzeige-Label.
  const paymentTypes = new Map<string, { label: string; value: number }>();
  const statusCounts = { offen: 0, gewonnen: 0, verloren: 0, nachfassen: 0 };

  // Zuwächse je Bucket für den Fortschritts-Chart (die Komponente kumuliert selbst).
  const closingsByBucket: Record<string, number> = {};
  const showsByBucket: Record<string, number> = {};
  const winBaseByBucket: Record<string, number> = {};
  const wonByBucket: Record<string, number> = {};
  const revenueByBucket: Record<string, number> = {};

  // Schnitte
  const speedCells = SPEED_LABELS.map(() => ({ n: 0, won: 0, lost: 0 }));
  let speedUnknown = 0;
  const sizeBins = SIZE_LABELS.map(() => ({ n: 0, revenue: 0 }));
  let signatureYes = 0;
  let signatureKnown = 0;
  const startLead: number[] = [];

  const prev = ZERO();

  for (const r of allRows) {
    const day = closingEffDate(r);

    // Zuweisung schlägt Ersteller. Kein Treffer heißt entweder "bewusst
    // abgewählt" (Personenfilter aktiv → raus) oder "Person gehört nicht mehr
    // zur Organisation" (kein Filter → sichtbar unter OHNE, statt Umsatz und
    // Gesamtsumme still zu kürzen).
    const uid = gespraechsPersonIn(r, selectedIds);
    if (!uid && !allSelected) continue;
    const name = uid ? nameById.get(uid)! : OHNE;

    // ── Vorperioden-Fenster ────────────────────────────────────
    if (hasPrev && day >= prevFrom! && day <= prevTo!) {
      prev.closings += 1;
      if (r.show_status === "show") prev.shows += 1;
      if (r.status === "gewonnen") {
        prev.won += 1;
        prev.revenue += NUM(r.deal_volume);
      }
      if (r.status === "verloren") prev.lost += 1;
      if (istFalschQualifiziert(r)) {
        prev.falschQuali += 1;
        if (r.show_status === "show") prev.falschQualiShows += 1;
      }
      continue;
    }

    // ── Aktuelles Fenster ──────────────────────────────────────
    if (day < from || day > to) continue;

    const t = ensure(name);
    t.closings += 1;
    // Eine Absage lässt `status` und `show_status` unangetastet (docs §3) —
    // im vollen Nenner der Show-Quote stünde sie damit als garantierte Null,
    // und die Quote sänke mit jeder erfassten Absage, ohne dass sich am
    // Vertrieb etwas ändert. Deshalb hier mitgezählt und unten abgezogen.
    if (r.absage_wirkt) t.abgesagt += 1;
    if (r.show_status === "show") t.shows += 1;
    if (r.show_status === "no_show") t.noShows += 1;
    if (!r.absage_wirkt && r.status === "offen" && day <= heuteTag) t.ohneErgebnis += 1;
    statusCounts[r.status] += 1;

    const bk = bucketOf(day, from, to, granularity);
    closingsByBucket[bk] = (closingsByBucket[bk] ?? 0) + 1;
    if (r.show_status === "show") showsByBucket[bk] = (showsByBucket[bk] ?? 0) + 1;
    // Nenner der Abschlussrate im Verlauf: Shows ohne „Falsch qualifiziert".
    if (r.show_status === "show" && !istFalschQualifiziert(r)) {
      winBaseByBucket[bk] = (winBaseByBucket[bk] ?? 0) + 1;
    }
    if (istFalschQualifiziert(r)) {
      t.falschQuali += 1;
      if (r.show_status === "show") t.falschQualiShows += 1;
    }

    // Das zugehörige Setting — nur noch für die Abschluss-Geschwindigkeit.
    // (Die Herkunft hing ebenfalls hier; sie wird im Funnel-Tab ausgewertet.)
    const setting = r.setting_call_id ? settingById.get(r.setting_call_id) : undefined;

    // Abschluss-Geschwindigkeit: Setting-Termin → Closing-Gespräch.
    const settingDay = setting ? settingEffDate(setting) : null;
    if (settingDay && r.call_at) {
      const diff = Math.max(
        Math.round((new Date(`${day}T12:00:00Z`).getTime() - new Date(`${settingDay}T12:00:00Z`).getTime()) / 86400000),
        0,
      );
      const cell = speedCells[bucketIndex(diff, SPEED_BOUNDS)];
      cell.n += 1;
      if (r.status === "gewonnen") cell.won += 1;
      if (r.status === "verloren") cell.lost += 1;
    } else {
      speedUnknown += 1;
    }

    if (r.status === "gewonnen") {
      t.won += 1;
      const vol = NUM(r.deal_volume);
      t.revenue += vol;
      wonByBucket[bk] = (wonByBucket[bk] ?? 0) + 1;
      revPerUser[name][bk] = (revPerUser[name][bk] ?? 0) + vol;
      revenueByBucket[bk] = (revenueByBucket[bk] ?? 0) + vol;

      const bin = sizeBins[bucketIndex(vol, SIZE_BOUNDS)];
      bin.n += 1;
      bin.revenue += vol;

      if (r.signature_received !== null) {
        signatureKnown += 1;
        if (r.signature_received) signatureYes += 1;
      }
      const lead = r.contract_start
        ? Math.round((new Date(`${r.contract_start}T12:00:00Z`).getTime() - new Date(`${day}T12:00:00Z`).getTime()) / 86400000)
        : null;
      if (lead !== null) startLead.push(lead);

      const rawPayment = (r.payment_type ?? "").trim();
      const label = rawPayment || "Ohne Angabe";
      const key = label.toLowerCase();
      const entry = paymentTypes.get(key);
      if (entry) entry.value += 1;
      else paymentTypes.set(key, { label, value: 1 });
    }
    if (r.status === "verloren") {
      t.lost += 1;
      const code = r.lost_reason_code ?? LOST_UNSET;
      lostByCode.set(code, (lostByCode.get(code) ?? 0) + 1);
      let perPerson = lostByCodePerson.get(code);
      if (!perPerson) {
        perPerson = new Map<string, number>();
        lostByCodePerson.set(code, perPerson);
      }
      perPerson.set(name, (perPerson.get(name) ?? 0) + 1);
    }
  }

  const names = selectedMembers.map((m) => m.username);
  // Die OHNE-Zeile erscheint nur, wenn sie im Zeitraum wirklich etwas zählt.
  if ((totals.get(OHNE)?.closings ?? 0) > 0) names.push(OHNE);

  const sum = ZERO();
  for (const name of names) {
    const t = totals.get(name)!;
    sum.closings += t.closings;
    sum.abgesagt += t.abgesagt;
    sum.shows += t.shows;
    sum.noShows += t.noShows;
    sum.ohneErgebnis += t.ohneErgebnis;
    sum.won += t.won;
    sum.lost += t.lost;
    sum.falschQuali += t.falschQuali;
    sum.falschQualiShows += t.falschQualiShows;
    sum.revenue += t.revenue;
  }

  // ── KPI-Werte + Deltas ───────────────────────────────────────
  // NENNER (Show-Quote): Closings mit erfasstem Ergebnis (N10, siehe
  // `closingShowRate`). Wie viele ohne Eintrag sind, steht daneben.
  const showRate = closingShowRate(sum.shows, sum.noShows);
  // NEUER NENNER (Abschlussrate): die SHOWS. Vorher wurde gegen
  // „gewonnen + verloren" gerechnet; das wirft jeden noch offenen Deal aus dem
  // Nenner und schönt die Quote systematisch — ein Zeitraum ohne einen einzigen
  // Verlust stand auf 100 %, obwohl zehn Termine unentschieden lagen.
  //
  // Seit Migration 0053 ohne „Falsch qualifiziert" (`winRateOf`).
  const winRate = winRateOf(sum);
  // Zusätzlich gegen die ENTSCHIEDENEN Deals (N9): Bei vielen Closings ohne
  // Ergebnis misst die Rate gegen die Shows vor allem die Erfassung.
  const winDecided = winDecidedOf(sum);
  const revPerMeeting = revenuePerMeeting(sum.revenue, sum.closings);
  const avgDeal = sum.won === 0 ? null : Math.round(sum.revenue / sum.won);

  // Kein `prevShowRate` mehr: Die Show-Quote zeigt keinen Vorperioden-Chip,
  // solange sie aus dem Ergebnis abgeleitet wird (siehe Kachel). `prev.shows`
  // wird weiter mitgezählt — es trägt den Nenner der Vorperioden-Abschlussrate
  // und wäre auch die Basis, wenn der Chip zurückkommt.
  const prevWinRate = winRateOf(prev);
  const prevRevPerMeeting = revenuePerMeeting(prev.revenue, prev.closings);

  const closingsSpark = buckets.map((b) => closingsByBucket[b.key] ?? 0);
  const revenueSpark = buckets.map((b) => revenueByBucket[b.key] ?? 0);
  const medianStartLead =
    startLead.length === 0 ? null : [...startLead].sort((a, b) => a - b)[Math.floor(startLead.length / 2)];

  const tableRows: ComparisonRow[] = names.map((name) => {
    const t = totals.get(name)!;
    return {
      name,
      values: {
        closings: t.closings,
        showRate: closingShowRate(t.shows, t.noShows),
        winRate: winRateOf(t),
        winDecided: winDecidedOf(t),
        falschQuali: t.falschQuali,
        ohneErgebnis: t.ohneErgebnis,
        revPerMeeting: revenuePerMeeting(t.revenue, t.closings),
        revenue: t.revenue,
      },
    };
  });

  const average = {
    closings: sum.closings,
    showRate,
    winRate,
    winDecided,
    falschQuali: sum.falschQuali,
    ohneErgebnis: sum.ohneErgebnis,
    revPerMeeting,
    revenue: sum.revenue,
  };

  // ── Win / Loss (Donut) ───────────────────────────────────────
  const winLossData = [
    { name: "Gewonnen", value: statusCounts.gewonnen, color: "var(--success)" },
    { name: "Verloren", value: statusCounts.verloren, color: "var(--danger)" },
    { name: "Nachfassen", value: statusCounts.nachfassen, color: "var(--warning)" },
    { name: "Offen", value: statusCounts.offen, color: "var(--viz-2)" },
  ].filter((d) => d.value > 0);

  // ── Verlustgründe: Rangliste + Matrix Kategorie × Person ─────
  const lostCodeLabel = (code: string): string =>
    code === LOST_UNSET
      ? "Ohne Angabe"
      : CLOSING_LOST_REASON_LABELS[code as keyof typeof CLOSING_LOST_REASON_LABELS] ?? code;

  // Reihenfolge: Häufigkeit zuerst — die Rangliste IST die Aussage.
  const lostCodesRanked = [...CLOSING_LOST_REASON_CODES, LOST_UNSET]
    .filter((code) => (lostByCode.get(code) ?? 0) > 0)
    .sort((a, b) => (lostByCode.get(b) ?? 0) - (lostByCode.get(a) ?? 0));

  const reasonItems = lostCodesRanked.map((code) => ({
    label: lostCodeLabel(code),
    value: lostByCode.get(code) ?? 0,
    color: "var(--danger)",
  }));

  // Personen als Spalten. Der Schlüssel trägt ein Präfix, damit ein Nutzername
  // wie „gesamt" nicht die Summenspalte überschreibt.
  const matrixColumns: MetricColumn[] = [
    ...names.map((name) => ({ key: `p:${name}`, label: name, format: "int" as const })),
    { key: "gesamt", label: "Gesamt", format: "int" as const, emphasis: true },
  ];
  const matrixRows: MetricRow[] = lostCodesRanked.map((code) => {
    const perPerson = lostByCodePerson.get(code);
    const values: Record<string, number | null> = { gesamt: lostByCode.get(code) ?? 0 };
    for (const name of names) values[`p:${name}`] = perPerson?.get(name) ?? 0;
    return {
      key: code,
      label: lostCodeLabel(code),
      share: sum.lost === 0 ? null : (lostByCode.get(code) ?? 0) / sum.lost,
      color: "var(--danger)",
      values,
    };
  });
  const matrixTotal: Record<string, number> = { gesamt: sum.lost };
  for (const name of names) matrixTotal[`p:${name}`] = totals.get(name)!.lost;

  const sizeRows: MetricRow[] = SIZE_LABELS.map((label, i) => ({
    key: label,
    label,
    share: sum.won === 0 ? null : sizeBins[i].n / sum.won,
    values: {
      n: sizeBins[i].n,
      anteil: pct(sizeBins[i].n, sum.won),
      revenue: sizeBins[i].revenue,
      revenueShare: pct(sizeBins[i].revenue, sum.revenue),
    },
  })).filter((r) => (r.values.n as number) > 0);

  const paymentItems = [...paymentTypes.values()]
    .sort((a, b) => b.value - a.value)
    .map((p) => ({ label: p.label, value: p.value, color: "var(--viz-1)" }));

  return (
    <>
      {/* ── KPI-Heroes: die sechs Zahlen des Closing-Flows ────────
             Reihe 1 = der Trichter (Menge, Show, Abschluss), Reihe 2 = das
             Geld (je Termin, je Deal, gesamt). Sechs Kacheln gehen im Raster
             als 3+3 auf; die fünf von vorher brachen auf 3+2 und ließen die
             wichtigste Zahl allein in der zweiten Reihe stehen. */}
      <KpiRow>
        <KpiHero
          label="Closing-Termine"
          value={sum.closings}
          format="int"
          delta={pctChange(sum.closings, prev.closings)}
          spark={closingsSpark}
          icon={<CalendarCheck size={15} />}
          index={0}
        />
        {/* Nenner = Closings mit erfasstem Ergebnis (N10); die Zeile darunter
            nennt, auf wie vielen die Quote beruht. */}
        <KpiHero
          label="Show-Quote"
          value={showRate}
          format="pct"
          delta={null}
          deltaLabel={`${INT.format(sum.shows)} von ${INT.format(sum.shows + sum.noShows)} mit Eintrag`}
          icon={<Eye size={15} />}
          index={1}
        />
        {/* Gegen die Shows, mit Vorperiode. Die Zeile darunter nennt die Rate
            gegen die entschiedenen Deals und die Closings ohne Ergebnis — erst
            beide zusammen sagen, ob verloren oder nur nicht eingetragen wurde
            (N9). */}
        <KpiHero
          label="Abschlussrate"
          value={winRate}
          format="pct"
          delta={ppDelta(winRate, prevWinRate)}
          deltaLabel={`vs. Vorperiode (pp) · entschieden ${fmtPct(winDecided)} · ${INT.format(sum.ohneErgebnis)} ohne Ergebnis${
            sum.falschQuali > 0 ? ` · ohne ${INT.format(sum.falschQuali)} falsch qualifiziert` : ""
          }`}
          icon={<Trophy size={15} />}
          index={2}
        />
        <KpiHero
          label="Umsatz pro Meeting"
          value={revPerMeeting}
          format="eur"
          delta={
            revPerMeeting === null || prevRevPerMeeting === null
              ? null
              : pctChange(revPerMeeting, prevRevPerMeeting)
          }
          icon={<Receipt size={15} />}
          index={3}
        />
        {/* Aus dem Aufklapper hochgeholt (war eine Zeile in „Vertrag &
            Abwicklung"). Bewusst OHNE Delta: Der Ø-Deal stand dort nie mit
            Vorperiode, und bei wenigen Abschlüssen springt er ohnehin um
            zweistellige Prozente, sobald ein einziger großer Deal dazukommt —
            ein Chip daran wäre erfundene Bewegung. Der Wert selbst ist
            unverändert Umsatz ÷ gewonnene Deals. */}
        <KpiHero
          label="Ø-Deal"
          value={avgDeal}
          format="eur"
          icon={<Wallet size={15} />}
          index={4}
        />
        {/* Leitzahl des Tabs (Glasfläche + --fs-3xl): das Ergebnis, auf das
            die fünf Kacheln davor zulaufen. Sie steht am Ende der Reihe, weil
            der Trichter dorthin läuft — und nur EINE Kachel darf sie tragen,
            sonst hebt sich wieder nichts ab. */}
        <KpiHero
          label="Umsatz"
          value={sum.revenue}
          format="eur"
          delta={pctChange(sum.revenue, prev.revenue)}
          spark={revenueSpark}
          tone="success"
          icon={<Euro size={15} />}
          index={5}
          lead
        />
      </KpiRow>

      {/* ── Vergleich ──────────────────────────────────────────────
             NICHT zuklappbar: Zusammen mit der KPI-Reihe darüber ist das die
             Kernaussage des Tabs. Wer sie wegklappen könnte, hätte eine leere
             Seite — und das ist keine Übersichtlichkeit. */}
      <div className="fade-up" style={{ animationDelay: "240ms" }}>
        <AnalyseSection
          title="Vergleich"
          icon={Filter}
          meta="Termine · Show · Abschluss · Umsatz"
          info={
            <InfoText>
              <p style={INFO_P}>
                <strong style={INFO_STRONG}>Show-Quote</strong> = erschienen ÷ Closings mit erfasstem Ergebnis
                (erschienen oder nicht erschienen) — wie am Erstgespräch. Closings ohne jeden Eintrag stehen nicht
                im Nenner; wie viele es sind, nennt die Spalte &bdquo;Ohne Ergebnis&ldquo;.
              </p>
              <p style={INFO_P}>
                <strong style={INFO_STRONG}>Abschlussrate</strong> = gewonnen ÷ erschienen. Ein noch offener
                Deal drückt die Quote, statt aus dem Nenner zu fallen: Die frühere Rechnung gegen
                &bdquo;gewonnen + verloren&ldquo; stand in einem Zeitraum ohne einen einzigen Verlust auf 100 %,
                obwohl zehn Termine unentschieden lagen. Daneben steht sie gegen die{" "}
                <em>entschiedenen</em> Deals (gewonnen + verloren): Liegen beide weit auseinander, fehlen
                Ergebnisse, nicht Abschlüsse.
              </p>
              <p style={INFO_P}>
                <strong style={INFO_STRONG}>Falsch qualifiziert</strong> zählt nicht in die Abschlussrate. Der
                Lead hätte schon im Erstgespräch aussortiert werden müssen, also war er für den Closer nicht zu
                gewinnen. Die Spalte nennt, wie viele Closings deshalb aus dem Nenner fallen. Angerechnet wird der
                Fall dem Setter im Setting-Tab.
              </p>
              <p style={INFO_P}>
                <strong style={INFO_STRONG}>Umsatz/Meeting</strong> = Umsatz ÷ Closing-Termine, also je
                gebuchtem Gespräch. Der Umsatz je <em>gewonnenem</em> Deal steht als Kachel
                &bdquo;Ø-Deal&ldquo; direkt daneben — zwei verschiedene Nenner, deshalb zwei Kacheln.
              </p>
            </InfoText>
          }
        >
          <ComparisonTable
            columns={[
              { key: "closings", label: "Closings", format: "int" },
              { key: "showRate", label: "Show-Quote", format: "pct", deltaVsAvg: true },
              { key: "winRate", label: "Abschlussrate", format: "pct", deltaVsAvg: true },
              { key: "winDecided", label: "Abschluss entschieden", format: "pct" },
              { key: "falschQuali", label: "Falsch qualifiziert", format: "int" },
              { key: "ohneErgebnis", label: "Ohne Ergebnis", format: "int" },
              { key: "revPerMeeting", label: "Umsatz/Meeting", format: "eur" },
              { key: "revenue", label: "Umsatz", format: "eur" },
            ]}
            rows={tableRows}
            average={average}
            averageLabel="Gesamt"
          />
        </AnalyseSection>
      </div>

      {/* ── Fortschritt ────────────────────────────────────────────
             Startet zugeklappt: ein Verlaufs-Chart beantwortet keine Frage,
             die man beim Öffnen der Seite stellt — er beantwortet die zweite. */}
      <div className="fade-up" style={{ animationDelay: "280ms" }}>
        <AnalyseSection
          title="Fortschritt im Zeitraum"
          icon={TrendingUp}
          // Menge zuerst: Ein zugeklappter Balken „kumuliert" verrät nicht, ob
          // dahinter eine Kurve oder eine leere Achse steckt.
          meta={`${INT.format(sum.closings)} Closings · kumuliert`}
          collapsible
          defaultOpen={false}
          info={
            <InfoText>
              <p style={INFO_P}>
                Die Kurven kumulieren über den Zeitraum: Sie steigen, solange etwas dazukommt, und laufen flach,
                wenn nichts passiert.
              </p>
              <p style={INFO_P}>
                Der Umsatz fehlt hier bewusst — Euro und Stückzahlen auf einer Achse machen jede Mengenkurve
                platt. Der Umsatzverlauf steht unter &bdquo;Mehr Auswertungen&ldquo;.
              </p>
            </InfoText>
          }
        >
          <CumulativeProgressChart
            buckets={buckets}
            series={[
              { key: "closings", label: "Closings", kind: "count", values: closingsByBucket, defaultOn: true },
              { key: "shows", label: "Shows", kind: "count", values: showsByBucket, defaultOn: true },
              { key: "won", label: "Gewonnen", kind: "count", values: wonByBucket, defaultOn: true },
              {
                key: "winRate",
                label: "Abschlussrate",
                kind: "rate",
                values: wonByBucket,
                denominator: winBaseByBucket,
              },
            ]}
            rangeLabel={rangeLabelOf(from, to)}
          />
        </AnalyseSection>
      </div>

      {/* ── Verlustgründe ──────────────────────────────────────────
             Beide starten offen, und zwar GEMEINSAM: Die zwei Karten stehen in
             einem Raster nebeneinander und werden auf gleiche Höhe gezogen —
             eine offene neben einer geschlossenen ergäbe eine leere Karte.
             Offen, weil „woran sterben die Deals" die dritte Frage des Tabs
             ist und der Auftraggeber sie ausdrücklich sichtbar behalten wollte. */}
      <div className="analyse-row">
        <div className="fade-up" style={{ display: "grid", animationDelay: "400ms" }}>
          <AnalyseSection
            title="Top-Einwände"
            icon={XCircle}
            meta={`${INT.format(sum.lost)} verloren`}
            collapsible
            info={
              <InfoText>
                <p style={INFO_P}>
                  Gezählt wird der codierte Verlustgrund, nicht der Freitext daneben: Als Freitext hatte jeder
                  Grund die Häufigkeit 1 — &bdquo;zu teuer&ldquo;, &bdquo;Preis&ldquo; und &bdquo;Budget nicht
                  da&ldquo; waren drei Balken.
                </p>
              </InfoText>
            }
          >
            <DistBars items={reasonItems} />
            {/* Bleibt als Fußnote stehen: Sie qualifiziert den angezeigten
                Balken selbst. Ohne sie liest man „Sonstiges ist der häufigste
                Einwand" als Befund statt als Altlast. */}
            <Footnote>
              Bestandsdaten stehen alle auf &bdquo;Sonstiges&ldquo; — der Balken ist entsprechend aufgebläht,
              bis die betroffenen Closings von Hand nachgepflegt sind.
            </Footnote>
          </AnalyseSection>
        </div>
        <div className="fade-up" style={{ display: "grid", animationDelay: "440ms" }}>
          <AnalyseSection
            title="Einwand × Person"
            icon={Users}
            // Größe der Matrix statt Fragesatz — sie sagt, ob hier eine
            // Rangfolge steht oder eine Zeile mit drei Nullen.
            meta={`${matrixRows.length} Einwände × ${names.length} Personen`}
            collapsible
            info={
              <InfoText>
                <p style={INFO_P}>
                  &bdquo;Falsche Zielgruppe&ldquo; ist der einzige Grund, der nicht das Closing bewertet,
                  sondern das Setting davor: Häuft er sich bei einer Person, wird dort falsch qualifiziert —
                  nicht schlecht abgeschlossen.
                </p>
              </InfoText>
            }
          >
            <MetricTable
              label="Einwand"
              columns={matrixColumns}
              rows={matrixRows}
              total={matrixTotal}
              minWidth={320 + names.length * 110}
              emptyHint="Im Zeitraum keine verlorenen Deals."
            />
          </AnalyseSection>
        </div>
      </div>

      {/* ── Alles Weitere: eingeklappt ──────────────────────────
             Auftraggeber: „rest kann raus erstmal, unnötig". Das „erstmal"
             ist der Grund, warum es hier steht statt gelöscht zu sein. */}
      <MoreAnalyses meta="Umsatzverlauf · Win/Loss · Geschwindigkeit · Deal-Größen · Vertrag · Zahlungsarten">
        <div className="analyse-row" data-split="chart">
          <AnalyseSection
            title="Umsatz im Verlauf"
            icon={BarChart3}
            // Summe statt Beschreibung: Wer zugeklappt sieht, dass hier 84.000 €
            // liegen, weiß, ob sich der Klick lohnt. „Umsatz (EUR) aus
            // gewonnenen Deals" sagte nur, was auf der Achse steht.
            meta={`${eur(sum.revenue)} · je Person`}
            collapsible
            defaultOpen={false}
          >
            <BucketBarChart buckets={buckets} perUser={revPerUser} />
          </AnalyseSection>
          <AnalyseSection
            title="Win / Loss"
            icon={PieChart}
            meta={`${INT.format(sum.won)} gewonnen · ${INT.format(sum.lost)} verloren`}
            collapsible
            defaultOpen={false}
          >
            <DonutChart data={winLossData} centerLabel={fmtPct(winRate)} centerSub="Abschlussrate" />
          </AnalyseSection>
        </div>

        <div className="analyse-row">
          <div style={{ display: "grid" }}>
            <AnalyseSection
              title="Wie lange dauert der Abschluss?"
              icon={Timer}
              // Menge zuerst, Einschränkung dahinter: Wie viele Closings die
              // Auswertung überhaupt tragen, entscheidet, ob sie etwas taugt.
              //
              // „mit Dauer-Angabe", nicht „mit Setting-Bezug": Eine Dauer
              // braucht BEIDE Enden, und `closing_calls.call_at` ist nullable.
              // Ein Bestands-Closing mit sauberer Verknüpfung, aber ohne
              // Termin-Zeitstempel, wurde hier als herkunftslos gemeldet — eine
              // Aussage über ein Feld, das gar nicht fehlt.
              meta={
                speedUnknown > 0
                  ? `${INT.format(sum.closings - speedUnknown)} von ${INT.format(sum.closings)} mit Dauer-Angabe`
                  : `${INT.format(sum.closings)} Closings`
              }
              collapsible
              defaultOpen={false}
              info={
                <InfoText>
                  <p style={INFO_P}>
                    Tage zwischen Setting-Termin und Abschlussgespräch. Ein Deal, der lange liegt, wird selten
                    besser — die Win-Rate in den hinteren Blöcken zeigt, ab wann Nachfassen sich nicht mehr
                    lohnt. Gezählt wird nur, wo beide Enden feststehen: ohne verknüpftes Setting oder ohne
                    Termin-Zeitstempel am Closing gibt es keine Dauer.
                  </p>
                  <p style={INFO_P}>
                    Die Win-Rate rechnet hier gegen entschiedene Deals (gewonnen + verloren), weil ein noch
                    offener Deal über seine endgültige Dauer nichts aussagt. Sie ist damit ein anderer Nenner
                    als bei der KPI-Kachel oben.
                  </p>
                </InfoText>
              }
            >
              <QuoteColumns
                perDay={SPEED_LABELS.map((label, i) => ({
                  label,
                  n: speedCells[i].n,
                  quote: pct(speedCells[i].won, speedCells[i].won + speedCells[i].lost),
                }))}
                quoteLabel="Win-Rate"
              />
            </AnalyseSection>
          </div>
          <div style={{ display: "grid" }}>
            <AnalyseSection
              title="Deal-Größen"
              icon={Receipt}
              meta={`${INT.format(sum.won)} gewonnene Deals`}
              collapsible
              defaultOpen={false}
            >
              <MetricTable
                label="Größe"
                columns={[
                  { key: "n", label: "Deals", format: "int" },
                  { key: "anteil", label: "Anteil", format: "pct" },
                  { key: "revenue", label: "Umsatz", format: "eur", emphasis: true },
                  { key: "revenueShare", label: "Umsatzanteil", format: "pct" },
                ]}
                rows={sizeRows}
                minWidth={420}
                emptyHint="Noch keine gewonnenen Deals im Zeitraum."
              />
            </AnalyseSection>
          </div>
        </div>

        <AnalyseSection
          title="Vertrag & Abwicklung"
          icon={FileSignature}
          // Die Erfassungsquote IST hier die Kernaussage: Steht da „3 von 21",
          // sagt die Sektion nichts über die Abwicklung, sondern über die
          // Pflege — und das soll man sehen, ohne aufzuklappen.
          meta={`Unterschrift: ${INT.format(signatureKnown)} von ${INT.format(sum.won)} erfasst`}
          collapsible
          defaultOpen={false}
          info={
            <InfoText>
              <p style={INFO_P}>
                &bdquo;Unterschrift erhalten&ldquo; rechnet nur über die Deals, bei denen das Feld überhaupt
                gesetzt wurde — die Zahl daneben nennt, wie viele das sind.
              </p>
              <p style={INFO_P}>
                &bdquo;Vertragsstart&ldquo; ist der Median über die gewonnenen Deals mit gesetztem Startdatum —
                ein einzelner Deal mit Start in einem halben Jahr verschiebt ihn deshalb nicht.
              </p>
            </InfoText>
          }
        >
          <StatRow
            items={[
              {
                label: "Unterschrift erhalten",
                value: signatureKnown === 0 ? "—" : fmtPct(pct(signatureYes, signatureKnown)),
                tone: signatureKnown > 0 && signatureYes === signatureKnown ? "success" : "default",
              },
              { label: "davon erfasst", value: `${INT.format(signatureKnown)} von ${INT.format(sum.won)}` },
              {
                label: "Vertragsstart (Median)",
                value: medianStartLead === null ? "—" : `${medianStartLead} Tage nach Abschluss`,
              },
              // Der Ø-Deal stand hier als vierte Zeile und steht jetzt als
              // Kachel oben — dieselbe Rechnung (Umsatz ÷ gewonnene Deals),
              // nur sichtbar statt zwei Klicks tief. Zweimal dieselbe Zahl auf
              // einer Seite ist genau die Überladung, die weg soll.
            ]}
          />
        </AnalyseSection>

        <AnalyseSection
          title="Zahlungsarten"
          icon={CreditCard}
          meta={`${paymentItems.length} Arten · ${INT.format(sum.won)} gewonnen`}
          collapsible
          defaultOpen={false}
          info={
            <InfoText>
              <p style={INFO_P}>
                <code>payment_type</code> ist ein Freitextfeld; gleiche Schreibweisen werden ohne Rücksicht auf
                Groß-/Kleinschreibung zusammengefasst, angezeigt wird die zuerst gesehene. Gewonnene Deals ohne
                Eintrag stehen unter &bdquo;Ohne Angabe&ldquo;.
              </p>
            </InfoText>
          }
        >
          <DistBars items={paymentItems} />
        </AnalyseSection>
      </MoreAnalyses>
    </>
  );
}
