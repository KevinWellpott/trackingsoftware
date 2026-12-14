"use client";

// Filterleiste in „Heute“ (04.12.2026): einklappbar, die Auswahl als Chips,
// jede Option mit der Zahl, die ein Klick zeigen würde.
//
// Der Auf-/Zuklapp-Zustand gehört NICHT in die Adresse — er ändert keine
// Zeile, nur die Ansicht (dieselbe Regel wie AnalyseFilterBar). Er liegt je
// Gerät im localStorage. Zugeklappt bleibt der aktive Filter als Satz im Kopf
// sichtbar: Ein Filter, den man nicht sieht, ist eine Liste, der man nicht
// mehr glaubt.

import { useId, useMemo, useSyncExternalStore } from "react";
import { ChevronDown, RotateCcw, SlidersHorizontal, X } from "lucide-react";
import {
  ART_LABEL,
  FILTER_ART,
  FILTER_KONTAKT,
  FILTER_MARKIERUNG,
  FILTER_STAND,
  KONTAKT_LABEL,
  MARKIERUNG_LABEL,
  OHNE_PERSON,
  STAND_LABEL,
  aktiveAnzahl,
  grundLabel,
  optionsZahlen,
  umschalten,
  type FilterAchse,
  type FilterbarerEintrag,
  type NachfassFilterAuswahl,
} from "@/lib/nachfassFilter";

// ── Aufklapp-Zustand ──────────────────────────────────────────────────────
const OFFEN_KEY = "pt-nachfass-filter-offen";
const OFFEN_EVENT = "pt-nachfass-filter-offen-change";
let offenFallback = true;

function offenLesen(): boolean {
  try {
    const raw = localStorage.getItem(OFFEN_KEY);
    if (raw !== null) return raw === "1";
  } catch {
    /* blockiert */
  }
  return offenFallback;
}
function offenAbonnieren(onChange: () => void) {
  window.addEventListener("storage", onChange);
  window.addEventListener(OFFEN_EVENT, onChange);
  return () => {
    window.removeEventListener("storage", onChange);
    window.removeEventListener(OFFEN_EVENT, onChange);
  };
}
// Vorgabe: offen — wer die Leiste zum ersten Mal sieht, soll sie finden.
const offenServer = () => true;
function offenSchreiben(v: boolean) {
  offenFallback = v;
  try {
    localStorage.setItem(OFFEN_KEY, v ? "1" : "0");
  } catch {
    /* nur bis zum Neuladen */
  }
  window.dispatchEvent(new Event(OFFEN_EVENT));
}

type Option = { wert: string; label: string };

type Props<T extends FilterbarerEintrag & { personName: string | null }> = {
  /** Die Einträge des aktuellen Reiters, ungefiltert — Grundlage der Zahlen. */
  basis: readonly T[];
  /** Der Filter, wie er in der aktuellen Ansicht wirkt. */
  auswahl: NachfassFilterAuswahl;
  onChange: (next: NachfassFilterAuswahl) => void;
  /** Alles zurück — auch Achsen, die in dieser Ansicht nicht wirken. */
  onReset: () => void;
  /** Treffer nach dem Filter, für „12 von 40“. */
  treffer: number;
  wiedervorlage: boolean;
  /** Reiter „Markiert“: alle Arten wählbar. */
  markiert?: boolean;
  /** Markierungen geladen? Sonst keine Markierungs-Achse. */
  markierungVerfuegbar?: boolean;
  /** „Ganze Organisation“: Personen-Achse sichtbar. */
  alle: boolean;
  /** Während der Suche gilt der Filter nicht — die Leiste sagt das. */
  suchAktiv: boolean;
};

export function NachfassFilterLeiste<T extends FilterbarerEintrag & { personName: string | null }>({
  basis,
  auswahl,
  onChange,
  onReset,
  treffer,
  wiedervorlage,
  markiert = false,
  markierungVerfuegbar = true,
  alle,
  suchAktiv,
}: Props<T>) {
  const offen = useSyncExternalStore(offenAbonnieren, offenLesen, offenServer);
  const panelId = useId();
  const aktiv = aktiveAnzahl(auswahl);

  const zahlen = useMemo(() => {
    const out = {} as Record<FilterAchse, Map<string, number>>;
    for (const a of ["art", "stand", "kontakt", "person", "grund", "markierung"] as FilterAchse[]) {
      out[a] = optionsZahlen(basis, auswahl, a);
    }
    return out;
  }, [basis, auswahl]);

  const personen: Option[] = useMemo(() => {
    const namen = new Map<string, string>();
    for (const e of basis) {
      const id = e.personId ?? OHNE_PERSON;
      if (!namen.has(id)) namen.set(id, e.personId ? e.personName ?? "Unbekannt" : "Ohne Zuständigen");
    }
    for (const id of auswahl.person) if (!namen.has(id)) namen.set(id, id === OHNE_PERSON ? "Ohne Zuständigen" : "Unbekannt");
    return [...namen.entries()]
      .map(([wert, label]) => ({ wert, label }))
      .sort((a, b) =>
        a.wert === OHNE_PERSON ? 1 : b.wert === OHNE_PERSON ? -1 : a.label.localeCompare(b.label, "de"),
      );
  }, [basis, auswahl.person]);

  const gruende: Option[] = useMemo(() => {
    const codes = new Set<string>([...zahlen.grund.keys(), ...auswahl.grund]);
    for (const e of basis) if (e.recycle) codes.add(e.recycle.reason ?? "sonstiges");
    return [...codes].map((wert) => ({ wert, label: grundLabel(wert) })).sort((a, b) => a.label.localeCompare(b.label, "de"));
  }, [zahlen.grund, auswahl.grund, basis]);

  const gruppen: { achse: FilterAchse; label: string; optionen: Option[] }[] = [
    {
      achse: "art",
      label: "Art",
      optionen: FILTER_ART.filter((a) => markiert || (wiedervorlage ? a !== "rueckruf" : a !== "lead")).map((a) => ({
        wert: a,
        label: ART_LABEL[a],
      })),
    },
    ...(!wiedervorlage
      ? [{ achse: "stand" as const, label: "Stand", optionen: FILTER_STAND.map((s) => ({ wert: s, label: STAND_LABEL[s] })) }]
      : []),
    ...(wiedervorlage && gruende.length > 0 ? [{ achse: "grund" as const, label: "Grund", optionen: gruende }] : []),
    { achse: "kontakt", label: "Kontakt", optionen: FILTER_KONTAKT.map((k) => ({ wert: k, label: KONTAKT_LABEL[k] })) },
    ...(markierungVerfuegbar
      ? [
          {
            achse: "markierung" as const,
            label: "Markierung",
            optionen: FILTER_MARKIERUNG.map((m) => ({ wert: m, label: MARKIERUNG_LABEL[m] })),
          },
        ]
      : []),
    ...(alle && personen.length > 0 ? [{ achse: "person" as const, label: "Zuständig", optionen: personen }] : []),
  ];

  const labelVon = (achse: FilterAchse, wert: string) =>
    gruppen.find((g) => g.achse === achse)?.optionen.find((o) => o.wert === wert)?.label ?? wert;

  return (
    <section className="card nf-filter" data-offen={offen} aria-label="Filter">
      <div className="nf-filter-kopf">
        <button
          type="button"
          className="nf-filter-schalter"
          aria-expanded={offen}
          aria-controls={panelId}
          onClick={() => offenSchreiben(!offen)}
        >
          <SlidersHorizontal size={14} aria-hidden />
          Filter
          {aktiv > 0 && <span className="nf-filter-anzahl">{aktiv}</span>}
          <ChevronDown size={14} aria-hidden className="nf-filter-pfeil" />
        </button>

        {/* Zugeklappt: die aktive Auswahl als wegklickbare Chips. */}
        {!offen && aktiv > 0 && (
          <div className="nf-filter-aktiv">
            {gruppen.flatMap((g) =>
              (auswahl[g.achse] as string[]).map((w) => (
                <button
                  key={`${g.achse}:${w}`}
                  type="button"
                  className="nf-chip"
                  aria-pressed
                  onClick={() => onChange(umschalten(auswahl, g.achse, w))}
                  title="Filter entfernen"
                >
                  {labelVon(g.achse, w)}
                  <X size={12} aria-hidden />
                </button>
              )),
            )}
          </div>
        )}

        <span className="nf-filter-stand" role="status">
          {suchAktiv
            ? "Gilt nicht während der Suche"
            : aktiv > 0
              ? `${treffer} von ${basis.length}`
              : `${basis.length} ${basis.length === 1 ? "Vorgang" : "Vorgänge"}`}
        </span>
        {aktiv > 0 && (
          <button type="button" className="nf-filter-reset" onClick={onReset}>
            <RotateCcw size={13} aria-hidden />
            Zurücksetzen
          </button>
        )}
      </div>

      {offen && (
        <div id={panelId} className="nf-filter-panel">
          {gruppen.map((g) => (
            <div key={g.achse} className="nf-filter-gruppe" role="group" aria-label={g.label}>
              <span className="eyebrow eyebrow-muted">{g.label}</span>
              <div className="nf-chips">
                {g.optionen.map((o) => {
                  const an = (auswahl[g.achse] as string[]).includes(o.wert);
                  const n = zahlen[g.achse].get(o.wert) ?? 0;
                  return (
                    <button
                      key={o.wert}
                      type="button"
                      className="nf-chip"
                      aria-pressed={an}
                      disabled={!an && n === 0}
                      onClick={() => onChange(umschalten(auswahl, g.achse, o.wert))}
                    >
                      {o.label}
                      <span className="nf-chip-zahl">{n}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
