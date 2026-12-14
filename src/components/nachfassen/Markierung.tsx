"use client";

// Markierungen in „Heute“ (14.12.2026) — Chips neben dem Namen, das Fähnchen
// in der Markier-Spalte und das Fenster zum Setzen. Die Regeln stehen in
// src/lib/markierung.ts, die Schreibpfade in src/app/actions/markierung.ts.

import { useState, useTransition } from "react";
import { Check, Flag, Lock, Trash2, Users } from "lucide-react";
import { Button, IconButton } from "@/components/ui/Button";
import { Segmented } from "@/components/ui/Segmented";
import { AnchoredPopover, useAnchor } from "@/components/ui/AnchoredPopover";
import { markierungEntfernen, markierungSpeichern } from "@/app/actions/markierung";
import { formatTerminParts } from "@/lib/apptTime";
import {
  MARKIER_LABELS,
  MARKIER_LABEL_KURZ,
  MARKIER_LABEL_TEXT,
  NOTIZ_MAX,
  istMarkiert,
  type LeadMarkierungen,
  type MarkierLabel,
  type MarkierSichtbarkeit,
  type Markierung,
} from "@/lib/markierung";
import type { NachfassArt } from "@/lib/nachfassRegel";

const SICHT_SPEICHER = "pt-markierung-sicht";

const HERKUNFT: Record<NachfassArt, string> = {
  setting: "vom Erstgespräch",
  closing: "vom Closing",
  phone_lead: "vom Telefon-Lead",
  contact: "vom LinkedIn-Kontakt",
};

function wann(iso: string): string {
  const t = formatTerminParts(iso);
  return t ? t.date : iso.slice(0, 10);
}

function beschreibung(m: Markierung): string {
  const teile = [
    MARKIER_LABEL_TEXT[m.label],
    m.sichtbarkeit === "privat" ? "nur für dich" : `für die Organisation${m.vonName ? `, von ${m.vonName}` : ""}`,
    ...(m.geerbt ? [HERKUNFT[m.art]] : []),
  ];
  return m.notiz ? `${teile.join(" · ")}\n${m.notiz}` : teile.join(" · ");
}

/** Die Chips neben dem Namen: zuerst die der Organisation, dann die eigene private. */
export function MarkierChips({ markierungen }: { markierungen: LeadMarkierungen | null | undefined }) {
  if (!istMarkiert(markierungen)) return null;
  const liste = [markierungen!.organisation, markierungen!.privat].filter((m): m is Markierung => Boolean(m));
  return (
    <>
      {liste.map((m) => (
        <span
          key={m.id}
          className="nf-mark-chip"
          data-label={m.label}
          data-privat={m.sichtbarkeit === "privat" || undefined}
          title={beschreibung(m)}
        >
          {m.sichtbarkeit === "privat" ? <Lock size={10} aria-hidden /> : <span className="nf-mark-punkt" aria-hidden />}
          {MARKIER_LABEL_KURZ[m.label]}
          {m.notiz && <span className="nf-mark-notiz">{m.notiz}</span>}
          <span className="nf-sr">{m.sichtbarkeit === "privat" ? " (nur für dich)" : " (für die Organisation)"}</span>
        </span>
      ))}
    </>
  );
}

function startSicht(m: LeadMarkierungen): MarkierSichtbarkeit {
  if (m.privat && !m.organisation) return "privat";
  if (m.organisation && !m.privat) return "organisation";
  if (typeof window !== "undefined") {
    const v = window.localStorage.getItem(SICHT_SPEICHER);
    if (v === "privat" || v === "organisation") return v;
  }
  return "organisation";
}

function MarkierPopover({
  art,
  id,
  name,
  markierungen,
  anchor,
  onClose,
  onDone,
}: {
  art: NachfassArt;
  id: string;
  name: string;
  markierungen: LeadMarkierungen;
  anchor: DOMRect;
  onClose: () => void;
  onDone: (text: string) => void;
}) {
  const [sicht, setSicht] = useState<MarkierSichtbarkeit>(() => startSicht(markierungen));
  const vorhanden = sicht === "privat" ? markierungen.privat : markierungen.organisation;
  const [label, setLabel] = useState<MarkierLabel | null>(vorhanden?.label ?? null);
  const [notiz, setNotiz] = useState(vorhanden?.notiz ?? "");
  const [fehler, setFehler] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const wechsle = (v: MarkierSichtbarkeit) => {
    setSicht(v);
    const m = v === "privat" ? markierungen.privat : markierungen.organisation;
    setLabel(m?.label ?? null);
    setNotiz(m?.notiz ?? "");
    setFehler(null);
  };

  const speichern = () => {
    if (!label) {
      setFehler("Bitte eine Markierung wählen.");
      return;
    }
    setFehler(null);
    try {
      window.localStorage.setItem(SICHT_SPEICHER, sicht);
    } catch {
      /* blockiert: egal */
    }
    start(async () => {
      const res = await markierungSpeichern({
        art,
        id,
        markierungId: vorhanden?.id ?? null,
        sichtbarkeit: sicht,
        label,
        notiz,
      });
      if (res.error) setFehler(res.error);
      else onDone(`${name}: ${MARKIER_LABEL_KURZ[label]}${sicht === "privat" ? " (nur für dich)" : ""}`);
    });
  };

  const entfernen = () => {
    if (!vorhanden) return;
    start(async () => {
      const res = await markierungEntfernen(vorhanden.id);
      if (res.error) setFehler(res.error);
      else onDone(`${name}: Markierung entfernt`);
    });
  };

  return (
    <AnchoredPopover anchor={anchor} onClose={onClose} label={`${name} markieren`} width={330} align="start">
      <div
        className="nf-mark-fenster"
        onKeyDown={(ev) => {
          if (ev.key === "Enter" && !(ev.target instanceof HTMLTextAreaElement)) {
            ev.preventDefault();
            speichern();
          }
        }}
      >
        <Segmented
          options={[
            { value: "organisation", label: "Für die Organisation" },
            { value: "privat", label: "Nur für mich" },
          ]}
          value={sicht}
          onChange={wechsle}
          size="sm"
          fullWidth
          ariaLabel="Wer sieht die Markierung?"
        />
        <div className="nf-mark-hinweis">
          {sicht === "privat" ? (
            <>
              <Lock size={11} aria-hidden /> Sieht nur du.
            </>
          ) : (
            <>
              <Users size={11} aria-hidden /> Sieht jeder in der Organisation, der diesen Lead sieht.
            </>
          )}
        </div>
        <div className="nf-mark-labels" role="radiogroup" aria-label="Markierung">
          {MARKIER_LABELS.map((l) => (
            <button
              key={l}
              type="button"
              role="radio"
              aria-checked={label === l}
              className="nf-mark-wahl"
              data-label={l}
              onClick={() => setLabel(l)}
            >
              <span className="nf-mark-punkt" aria-hidden />
              {MARKIER_LABEL_TEXT[l]}
            </button>
          ))}
        </div>
        <textarea
          value={notiz}
          onChange={(ev) => setNotiz(ev.target.value.slice(0, NOTIZ_MAX))}
          placeholder="Notiz (optional), z. B. „Angebot bis Freitag, spricht mit Partner“"
          rows={2}
          maxLength={NOTIZ_MAX}
          className="input"
          style={{ width: "100%", resize: "vertical", fontSize: 16 }}
        />
        {vorhanden && (
          <div className="nf-mark-meta">
            {vorhanden.vonName ? `Gesetzt von ${vorhanden.vonName}` : "Gesetzt"}
            {vorhanden.geaendertVonName ? `, zuletzt geändert von ${vorhanden.geaendertVonName}` : ""} am {wann(vorhanden.geaendertAm)}
            {vorhanden.geerbt ? ` · ${HERKUNFT[vorhanden.art]} übernommen` : ""}
          </div>
        )}
        {fehler && <div style={{ color: "var(--danger-fg)", fontSize: "var(--fs-sm)" }}>{fehler}</div>}
        <div className="nf-mark-knoepfe">
          {vorhanden && (
            <Button variant="ghost" size="sm" onClick={entfernen} disabled={pending} icon={<Trash2 size={13} />}>
              Entfernen
            </Button>
          )}
          <Button variant="primary" size="sm" onClick={speichern} loading={pending} icon={<Check size={13} />}>
            {vorhanden ? "Speichern" : "Markieren"}
          </Button>
        </div>
      </div>
    </AnchoredPopover>
  );
}

/** Die Markier-Spalte: ein Fähnchen, gefüllt in der Farbe der Markierung. */
export function MarkierKnopf({
  art,
  id,
  name,
  markierungen,
  onDone,
}: {
  art: NachfassArt;
  id: string;
  name: string;
  markierungen: LeadMarkierungen;
  onDone: (text: string) => void;
}) {
  const { anchor, ref, toggle, close } = useAnchor();
  const haupt = markierungen.organisation ?? markierungen.privat;
  return (
    <span ref={ref as React.RefObject<HTMLSpanElement>} className="nf-mark-spalte" data-nf-key="m">
      <IconButton
        label={haupt ? `Markierung ändern: ${MARKIER_LABEL_TEXT[haupt.label]} (M)` : `${name} markieren (M)`}
        icon={<Flag size={14} aria-hidden fill={haupt ? "currentColor" : "none"} />}
        size={26}
        className="nf-mark-knopf"
        data-label={haupt?.label}
        aria-pressed={Boolean(haupt)}
        onClick={toggle}
      />
      {anchor && (
        <MarkierPopover
          art={art}
          id={id}
          name={name}
          markierungen={markierungen}
          anchor={anchor}
          onClose={close}
          onDone={(text) => {
            close();
            onDone(text);
          }}
        />
      )}
    </span>
  );
}
