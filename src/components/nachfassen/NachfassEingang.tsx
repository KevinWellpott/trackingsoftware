"use client";

// Der Nachfass-Eingang (Plan M5) — EIN Ort für Termine ohne nächsten Schritt,
// Telefon-Rückrufe und fällige Recycling-Leads. Jede Zeile trägt „Nächster
// Kontakt am"; erledigt wird in einem Schritt: Ergebnis protokollieren und das
// nächste Datum setzen (vorbelegt).

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, useTransition } from "react";
import { AtSign, CalendarPlus, Check, ChevronDown, ChevronRight, Mail, MoreHorizontal, Phone, PhoneCall, Search, Skull, Undo2, X } from "lucide-react";
import { Button, IconButton } from "@/components/ui/Button";
import { Segmented } from "@/components/ui/Segmented";
import { DatePicker } from "@/components/ui/DatePicker";
import { DateTimeField } from "@/components/ui/DateTimeField";
import { AnchoredPopover, useAnchor } from "@/components/ui/AnchoredPopover";
import { useConfirm } from "@/components/ui/ConfirmDialog";
import { LeadDossierLink } from "@/components/lead/LeadDossierPanel";
import { InfoPopover } from "@/components/ui/InfoPopover";
import { ErgebnisSchnell } from "@/components/termine/ErgebnisSchnell";
import {
  aufgeben,
  kontaktEintragen,
  nachfassRueckgaengig,
  sammelAktion,
  type NachfassUndo,
} from "@/app/actions/nachfassKontakt";
import { setNeuerTermin } from "@/app/actions/followUpStamp";
import { sucheImNachfassen, type NachfassSuchErgebnis } from "@/app/actions/nachfassSuche";
import { passtZuSuche } from "@/lib/suchText";
import { setPhoneLeadOutcome } from "@/app/actions/phone";
import { DRAN_TONE } from "@/lib/dranRegel";
import { berlinDateISO, formatTerminParts } from "@/lib/apptTime";
import { dayDiff, lastContactLabel } from "@/lib/contactGap";
import {
  AUFGEBEN_AB_VERSUCHEN,
  GRUPPEN_LABEL,
  GRUPPEN_REIHENFOLGE,
  REITER_GRUPPEN,
  SAMMEL_PAKET,
  SEITE_GROESSE,
  plusWerktage,
  faelligkeitsTag,
  gruppiere,
  istJetztDran,
  kopfzahlen,
  schnellwahl,
  versucheInFolge,
  vorschlagNaechsterKontakt,
  type NachfassGruppe,
  type NachfassReiter,
} from "@/lib/nachfassRegel";
import type { MarkiertAusserhalb, NachfassAnzeige, NachfassWer } from "@/lib/nachfassenData";
import { istMarkiert, labelsVon } from "@/lib/markierung";
import { MarkierChips, MarkierKnopf } from "@/components/nachfassen/Markierung";
import {
  LEERER_FILTER,
  filterInUrl,
  filtere,
  istLeer,
  wirksamerFilter,
  type FilterAchse,
  type NachfassFilterAuswahl,
} from "@/lib/nachfassFilter";
import { NachfassFilterLeiste } from "@/components/nachfassen/NachfassFilterLeiste";

type Props = {
  eintraege: NachfassAnzeige[];
  heuteErledigt: number;
  protokollVerfuegbar: boolean;
  recyclingVerfuegbar: boolean;
  /** Markierungen geladen (Migration 0055 da)? Sonst keine Markier-Spalte. */
  markierungVerfuegbar: boolean;
  /** Markierte Leads, die gerade nicht in diesem „Heute“ stehen. */
  markiertAusserhalb: MarkiertAusserhalb[];
  vollstaendig: boolean;
  today: string;
  nowMs: number;
  wer: NachfassWer;
  darfAlle: boolean;
  reiter: NachfassReiter;
  /** Filter aus der Adresse (`?art=&stand=&kontakt=&person=&grund=`). */
  filter: NachfassFilterAuswahl;
  /** Suchbegriff aus der Adresse (`?q=`) — überlebt den Wechsel auf „Ganze Organisation“. */
  q?: string;
};

/** Ab so vielen Zeichen sucht die Seite. */
const SUCHE_AB = 2;

const KANAL_OPTIONEN = [
  { value: "anruf", label: "Anruf" },
  { value: "whatsapp", label: "WhatsApp" },
  { value: "mail", label: "Mail" },
  { value: "linkedin", label: "LinkedIn" },
  { value: "sms", label: "SMS" },
] as const;
type Kanal = (typeof KANAL_OPTIONEN)[number]["value"];

const KANAL_SPEICHER = "pt-nachfass-kanal";

// „Details einblenden" für alle Zeilen — je Gerät gespeichert (28.11.).
// Vorgabe: zugeklappt, eine Zeile je Vorgang.
const DETAILS_SPEICHER = "pt-nachfass-details";
const DETAILS_EVENT = "pt-nachfass-details-change";
function detailsLesen(): boolean {
  try {
    return localStorage.getItem(DETAILS_SPEICHER) === "1";
  } catch {
    return false;
  }
}
function detailsAbonnieren(onChange: () => void) {
  const onStorage = (ev: StorageEvent) => {
    if (ev.key === null || ev.key === DETAILS_SPEICHER) onChange();
  };
  window.addEventListener("storage", onStorage);
  window.addEventListener(DETAILS_EVENT, onChange);
  return () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener(DETAILS_EVENT, onChange);
  };
}
const detailsServer = (): boolean => false;
function detailsSchreiben(v: boolean) {
  try {
    localStorage.setItem(DETAILS_SPEICHER, v ? "1" : "0");
  } catch {
    /* blockiert: nur bis zum Neuladen */
  }
  window.dispatchEvent(new Event(DETAILS_EVENT));
}

function tagDe(iso: string): string {
  const [y, m, d] = iso.split("-");
  return `${d}.${m}.${y.slice(2)}`;
}

/** „Do 19.11. · 10:30“ — kurz, ohne Jahr und „Uhr“. */
function kurzTermin(iso: string): string {
  const t = formatTerminParts(iso);
  return t ? `${t.date} · ${t.time}` : iso;
}

/**
 * Wann — ohne Wörter, die Gruppe und Badge schon sagen (28.11.): kein
 * „Termin“, kein „Rückruf“, kein „kein Ergebnis“, kein „kein nächster
 * Schritt“. `null` = nichts zu sagen (sofort fällig, ohne Datum).
 */
function faelligText(e: NachfassAnzeige, today: string): string | null {
  if (e.ergebnisFehlt) return e.terminAt ? kurzTermin(e.terminAt) : null;
  if (!e.faelligAm) return null;
  if (e.koernung === "minute") return kurzTermin(e.faelligAm);
  const tag = faelligkeitsTag(e, today);
  const diff = dayDiff(tag, today);
  if (diff === 0) return "heute";
  if (diff > 0) return `seit ${diff} ${diff === 1 ? "Tag" : "Tagen"} fällig`;
  return `am ${tagDe(tag)}`;
}

// ── Kontakt eintragen ─────────────────────────────────────────────────────

function KontaktPopover({
  e,
  today,
  anchor,
  onClose,
  onDone,
}: {
  e: NachfassAnzeige;
  today: string;
  anchor: DOMRect;
  onClose: () => void;
  onDone: (undo: NachfassUndo | null, text: string) => void;
}) {
  const [ergebnis, setErgebnis] = useState<"nicht_erreicht" | "erreicht">("nicht_erreicht");
  const [kanal, setKanal] = useState<Kanal | null>(() => {
    if (typeof window === "undefined") return null;
    const v = window.localStorage.getItem(KANAL_SPEICHER);
    return KANAL_OPTIONEN.some((k) => k.value === v) ? (v as Kanal) : null;
  });
  const [tag, setTag] = useState(() => vorschlagNaechsterKontakt("nicht_erreicht", today));
  const [tagGesetzt, setTagGesetzt] = useState(false);
  const [notiz, setNotiz] = useState("");
  const [fehler, setFehler] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const waehleErgebnis = (v: "nicht_erreicht" | "erreicht") => {
    setErgebnis(v);
    if (!tagGesetzt) setTag(vorschlagNaechsterKontakt(v, today));
  };

  const speichern = () => {
    setFehler(null);
    if (kanal) window.localStorage.setItem(KANAL_SPEICHER, kanal);
    start(async () => {
      const res = await kontaktEintragen({
        art: e.art,
        id: e.id,
        quelle: e.quelle === "recycling" ? "recycling" : "termin",
        ergebnis,
        kanal,
        notiz,
        naechsterKontaktAm: tag,
      });
      if (res.error) {
        setFehler(res.error);
        return;
      }
      onDone(res.undo ?? null, `${e.name}: ${ergebnis === "erreicht" ? "erreicht" : "nicht erreicht"}, nächster Kontakt ${tagDe(tag)}`);
    });
  };

  return (
    <AnchoredPopover anchor={anchor} onClose={onClose} label="Kontakt eintragen" width={340} align="end">
      <div
        style={{ display: "grid", gap: "var(--sp-5)", padding: "var(--sp-6)" }}
        onKeyDown={(ev) => {
          if (ev.key === "Enter" && !(ev.target instanceof HTMLTextAreaElement)) {
            ev.preventDefault();
            speichern();
          }
        }}
      >
        <div className="eyebrow eyebrow-muted">Ergebnis</div>
        <Segmented
          options={[
            { value: "nicht_erreicht", label: "Nicht erreicht" },
            { value: "erreicht", label: "Erreicht / Antwort" },
          ]}
          value={ergebnis}
          onChange={waehleErgebnis}
          size="sm"
          fullWidth
          ariaLabel="Ergebnis"
        />
        <div className="eyebrow eyebrow-muted">Kanal (optional)</div>
        <div style={{ display: "flex", flexWrap: "wrap", gap: "var(--sp-2)" }}>
          {KANAL_OPTIONEN.map((k) => (
            <button
              key={k.value}
              type="button"
              data-active={kanal === k.value}
              aria-pressed={kanal === k.value}
              onClick={() => setKanal(kanal === k.value ? null : k.value)}
              style={{
                padding: "2px 10px",
                borderRadius: "var(--r-full)",
                border: "1px solid var(--border-default)",
                background: kanal === k.value ? "var(--surface-3)" : "transparent",
                color: "var(--text-primary)",
                fontSize: "var(--fs-sm)",
                cursor: "pointer",
              }}
            >
              {k.label}
            </button>
          ))}
        </div>
        <div className="eyebrow eyebrow-muted">Nächster Kontakt</div>
        <div style={{ display: "flex", flexWrap: "wrap", gap: "var(--sp-2)", alignItems: "center" }}>
          {schnellwahl(today).map((s) => (
            <Button
              key={s.label}
              size="sm"
              variant={tag === s.tag ? "primary" : "secondary"}
              onClick={() => {
                setTag(s.tag);
                setTagGesetzt(true);
              }}
            >
              {s.label}
            </Button>
          ))}
          <DatePicker
            value={tag}
            onChange={(v) => {
              if (v) {
                setTag(v);
                setTagGesetzt(true);
              }
            }}
            shortFormat
          />
        </div>
        <textarea
          value={notiz}
          onChange={(ev) => setNotiz(ev.target.value)}
          placeholder="Notiz (optional)"
          rows={2}
          className="input"
          style={{ width: "100%", resize: "vertical", fontSize: 16 }}
        />
        {fehler && <div style={{ color: "var(--danger-fg)", fontSize: "var(--fs-sm)" }}>{fehler}</div>}
        <Button variant="primary" onClick={speichern} loading={pending} icon={<Check size={14} />}>
          Speichern
        </Button>
      </div>
    </AnchoredPopover>
  );
}

// ── Termin ansetzen ───────────────────────────────────────────────────────

function TerminPopover({
  e,
  anchor,
  onClose,
  onDone,
}: {
  e: NachfassAnzeige;
  anchor: DOMRect;
  onClose: () => void;
  onDone: (text: string) => void;
}) {
  const [wert, setWert] = useState("");
  const [fehler, setFehler] = useState<string | null>(null);
  const [pending, start] = useTransition();
  return (
    <AnchoredPopover anchor={anchor} onClose={onClose} label="Neuen Termin ansetzen" width={320} align="end">
      <div style={{ display: "grid", gap: "var(--sp-5)", padding: "var(--sp-6)" }}>
        <div className="eyebrow eyebrow-muted">Neuer Termin</div>
        <DateTimeField value={wert} onChange={setWert} ariaLabel="Neuer Termin" />
        {fehler && <div style={{ color: "var(--danger-fg)", fontSize: "var(--fs-sm)" }}>{fehler}</div>}
        <Button
          variant="primary"
          loading={pending}
          disabled={!wert}
          onClick={() =>
            start(async () => {
              if (e.art !== "setting" && e.art !== "closing") return;
              const res = await setNeuerTermin(e.art, e.id, wert);
              if (res.error) setFehler(res.error);
              else onDone(`${e.name}: neuer Termin am ${tagDe(wert.slice(0, 10))}`);
            })
          }
        >
          Termin speichern
        </Button>
      </div>
    </AnchoredPopover>
  );
}

function RueckrufPopover({
  e,
  anchor,
  onClose,
  onDone,
}: {
  e: NachfassAnzeige;
  anchor: DOMRect;
  onClose: () => void;
  onDone: (text: string) => void;
}) {
  const [wert, setWert] = useState("");
  const [fehler, setFehler] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const listId = e.href?.split("/").pop() ?? "";
  return (
    <AnchoredPopover anchor={anchor} onClose={onClose} label="Rückruf verschieben" width={320} align="end">
      <div style={{ display: "grid", gap: "var(--sp-5)", padding: "var(--sp-6)" }}>
        <div className="eyebrow eyebrow-muted">Neuer Rückruf (zählt als Anwahl)</div>
        <DateTimeField value={wert} onChange={setWert} ariaLabel="Neuer Rückruf" />
        {fehler && <div style={{ color: "var(--danger-fg)", fontSize: "var(--fs-sm)" }}>{fehler}</div>}
        <Button
          variant="primary"
          loading={pending}
          disabled={!wert}
          onClick={() =>
            start(async () => {
              const res = await setPhoneLeadOutcome({ leadId: e.id, listId, outcome: "rueckruf", callbackAt: wert });
              if (res.error) setFehler(res.error);
              else onDone(`${e.name}: Rückruf ${tagDe(wert.slice(0, 10))} ${wert.slice(11, 16)}`);
            })
          }
        >
          Rückruf speichern
        </Button>
      </div>
    </AnchoredPopover>
  );
}

// ── Zeile ─────────────────────────────────────────────────────────────────

function Zeile({
  e,
  today,
  nowMs,
  alle,
  gruppe,
  auswahl,
  onAuswahl,
  onDone,
  onError,
  offen,
  onToggle,
  markierbar,
}: {
  e: NachfassAnzeige;
  /** Markier-Spalte zeigen (Migration 0055 da). */
  markierbar: boolean;
  today: string;
  nowMs: number;
  /** Organisations-Ansicht: Wer hat terminiert, wer hat geführt. */
  alle: boolean;
  /** Details (Firma, Tag, Kontaktwege …) aufgeklappt? */
  offen: boolean;
  onToggle: () => void;
  gruppe: NachfassGruppe;
  auswahl: boolean;
  onAuswahl: ((v: boolean) => void) | null;
  onDone: (undo: NachfassUndo | null, text: string) => void;
  onError: (text: string) => void;
}) {
  const router = useRouter();
  const { anchor: kontaktAnchor, ref: kontaktRef, toggle: kontaktToggle, close: kontaktClose } = useAnchor();
  const { anchor: terminAnchor, ref: terminRef, toggle: terminToggle, close: terminClose } = useAnchor();
  const { anchor: rueckrufAnchor, ref: rueckrufRef, toggle: rueckrufToggle, close: rueckrufClose } = useAnchor();
  const { anchor: mehrAnchor, ref: mehrRef, toggle: mehrToggle, close: mehrClose } = useAnchor();
  const { confirm, dialog } = useConfirm();
  const [pending, start] = useTransition();
  const versuche = versucheInFolge(e.kontakte);
  const dran =
    gruppe !== "aufraeumen" && gruppe !== "wartet" && gruppe !== "demnaechst" && gruppe !== "wiedervorlage" && istJetztDran(e, today, nowMs);
  const listId = e.quelle === "rueckruf" ? e.href?.split("/").pop() ?? "" : "";
  // Rückruf direkt im Call-Modus öffnen, genau auf diesem Lead (Punkt 4) —
  // „Beenden“ führt nach „Heute“ zurück. `aktion=termin` öffnet dort gleich
  // das Termin-Fach.
  const callModus = listId ? `/telefon/${listId}?lead=${e.id}&from=nachfassen` : null;

  const letzter = e.letzterKontakt
    ? `zuletzt ${lastContactLabel(dayDiff(berlinDateISO(e.letzterKontakt.at), today))}${
        e.letzterKontakt.vonName ? ` (${e.letzterKontakt.vonName}, ${e.letzterKontakt.ergebnis === "erreicht" ? "erreicht" : "nicht erreicht"})` : ""
      }`
    : null;

  const telefonAktion = (outcome: "nicht_erreicht" | "kein_termin" | "dead", label: string) =>
    start(async () => {
      const res = await setPhoneLeadOutcome({ leadId: e.id, listId, outcome });
      if (res.error) onError(res.error);
      // Der dritte „Nicht erreicht" in Folge beendet den Lead (NICHT_ERREICHT_LIMIT).
      else if (res.autoDead) onDone(null, `${e.name}: dreimal nicht erreicht — als tot markiert, kommt später als Wiedervorlage zurück`);
      else onDone(null, `${e.name}: ${label}`);
    });

  return (
    <div
      className="nachfass-zeile"
      data-nf-row=""
      data-dran={dran || undefined}
      style={{
        gridTemplateColumns: `${onAuswahl ? "auto " : ""}14px ${markierbar ? "26px " : ""}minmax(0,1fr) auto`,
        opacity: pending ? 0.5 : 1,
      }}
    >
      {onAuswahl && (
        <input
          type="checkbox"
          checked={auswahl}
          onChange={(ev) => onAuswahl(ev.target.checked)}
          aria-label={`${e.name} auswählen`}
        />
      )}
      {/* „Du bist dran": goldener Punkt mit Lichthof (`.dran-mark`, globals.css §6.9);
          sonst ein stiller Ring, damit die Namen fluchten. */}
      <span className="dran-mark" data-dran={dran ? "true" : undefined} aria-label={dran ? "Jetzt dran" : undefined} />
      {/* Markier-Spalte (14.12.): Fähnchen, gefüllt in der Farbe der Markierung. */}
      {markierbar && (
        <MarkierKnopf art={e.art} id={e.id} name={e.name} markierungen={e.markierungen} onDone={(text) => onDone(null, text)} />
      )}
      {/* Zwei Zeilen (28.11.): oben Name und Status-Badge, darunter Firma
          (gekürzt), Fälligkeit und Kontaktwege. */}
      <div className="nf-text">
        <div className="nf-kopf">
          <button
            type="button"
            className="nf-auf"
            onClick={onToggle}
            aria-expanded={offen}
            aria-label={offen ? `Details zu ${e.name} ausblenden` : `Details zu ${e.name} einblenden`}
            title={offen ? "Details ausblenden" : "Firma, Tag und Kontaktwege einblenden"}
          >
            {offen ? <ChevronDown size={14} aria-hidden /> : <ChevronRight size={14} aria-hidden />}
          </button>
          {e.quelle === "termin" && e.href ? (
            // Zur Detailseite — dort stehen Qualifizierung und Closing anlegen.
            <Link href={e.href} className="nf-name" data-dran={dran || undefined}>
              {e.name}
            </Link>
          ) : (
            <span className="nf-name" data-dran={dran || undefined}>
              {e.name}
            </span>
          )}
          <span className="nf-badge" data-ton={e.ton}>
            <span>{e.typ}</span>
            {e.stand && <strong>{e.stand}</strong>}
          </span>
          <MarkierChips markierungen={e.markierungen} />
        </div>
        {/* Meta-Zeile, aufklappbar (28.11.): jedes Stück bleibt am Stück, die
            Trenner setzt das CSS (.nf-meta). */}
        {offen && (
        <div className="nf-meta">
          {e.firma && e.firma.trim().toLowerCase() !== e.name.trim().toLowerCase() && (
            <span className="nf-firma" title={e.firma}>
              {e.firma}
            </span>
          )}
          {faelligText(e, today) && <span style={{ color: dran ? DRAN_TONE.fg : undefined }}>{faelligText(e, today)}</span>}
          {versuche > 0 && <span>Versuch {versuche + 1}</span>}
          {e.recycle && e.recycle.attempt > 0 && <span>{e.recycle.attempt}. Wiedervorlage</span>}
          {letzter && <span>{letzter}</span>}
          {alle &&
            e.rollen.map((r) => (
              <span key={r.label} className="nf-rolle">
                {r.label} <strong>{r.name}</strong>
              </span>
            ))}
          {e.telefon && (
            <a href={`tel:${e.telefon}`} className="nf-kontakt">
              <Phone size={11} aria-hidden /> {e.telefon}
            </a>
          )}
          {e.email && (
            <a href={`mailto:${e.email}`} className="nf-kontakt" title={e.email}>
              <Mail size={11} aria-hidden /> Mail
            </a>
          )}
          {e.linkedinUrl && (
            <a href={e.linkedinUrl} target="_blank" rel="noreferrer" className="nf-kontakt">
              <AtSign size={11} aria-hidden /> LinkedIn
            </a>
          )}
        </div>
        )}
        {versuche >= AUFGEBEN_AB_VERSUCHEN && e.quelle !== "rueckruf" && (
          <div style={{ fontSize: "var(--fs-sm)", color: "var(--warning-fg)" }}>
            {versuche}× nicht erreicht. Auf „Tot“ setzen? Er kommt nach der Wartezeit als Wiedervorlage zurück.
          </div>
        )}
      </div>
      {/* Aktionen (28.11.): links die Nebenhandlungen (umrandet), rechts die
          EINE Haupthandlung (gefüllt), dahinter durch einen Strich getrennt die
          seltenen als Symbol — Tot und Details. Nichts mehr halb ausgegraut. */}
      <div className="nf-ra">
        {e.ergebnisFehlt && (e.art === "setting" || e.art === "closing") ? (
          <ErgebnisSchnell
            kind={e.art}
            id={e.id}
            onDone={(text) => onDone(null, `${e.name}: ${text}`)}
            onError={onError}
          />
        ) : e.quelle === "rueckruf" ? (
          <>
            <span ref={rueckrufRef as React.RefObject<HTMLSpanElement>}>
              <Button size="sm" variant="secondary" onClick={rueckrufToggle} title="Rückruf auf eine andere Zeit legen">
                Verschieben
              </Button>
            </span>
            {callModus && (
              <span data-nf-key="t">
                <Button
                  size="sm"
                  variant="secondary"
                  icon={<CalendarPlus size={13} />}
                  onClick={() => router.push(`${callModus}&aktion=termin`)}
                  title="Termin legen (T)"
                >
                  Termin
                </Button>
              </span>
            )}
            {callModus ? (
              // Anrufen = Call-Modus auf genau diesem Lead: Wählen, Ergebnis und
              // Termin an einem Ort (Punkt 4).
              <span data-nf-key="e">
                <Button size="sm" variant="primary" icon={<PhoneCall size={13} />} onClick={() => router.push(callModus)}>
                  Anrufen
                </Button>
              </span>
            ) : (
              e.telefon && (
                <a href={`tel:${e.telefon}`} className="ui-btn" data-variant="primary" data-size="sm">
                  <PhoneCall size={13} /> Anrufen
                </a>
              )
            )}
            <span className="nf-ra-sep" aria-hidden />
            <span ref={mehrRef as React.RefObject<HTMLSpanElement>}>
              <IconButton label="Weitere Ergebnisse: Nicht erreicht, Kein Termin" icon={<MoreHorizontal size={15} />} size={30} onClick={mehrToggle} />
            </span>
          </>
        ) : (
          <>
            {e.telefon && (
              // Wählen direkt aus der Zeile (Punkt 3); danach „Kontakt eintragen“.
              <a href={`tel:${e.telefon}`} className="ui-btn" data-variant="secondary" data-size="sm" title={e.telefon}>
                <PhoneCall size={13} /> Anrufen
              </a>
            )}
            {(e.art === "setting" || e.art === "closing") && e.quelle === "termin" && (
              <span ref={terminRef as React.RefObject<HTMLSpanElement>} data-nf-key="t">
                <Button
                  size="sm"
                  variant="secondary"
                  icon={<CalendarPlus size={13} />}
                  onClick={terminToggle}
                  title="Neuen Termin ansetzen (T)"
                >
                  Termin
                </Button>
              </span>
            )}
            {e.quelle === "recycling" && e.href && (
              <Button size="sm" variant="secondary" onClick={() => router.push(e.href!)}>
                Öffnen
              </Button>
            )}
            <span ref={kontaktRef as React.RefObject<HTMLSpanElement>} data-nf-key="e">
              <Button size="sm" variant="primary" icon={<Check size={13} />} onClick={kontaktToggle} title="Kontakt eintragen (E)">
                Kontakt eintragen
              </Button>
            </span>
            <span className="nf-ra-sep" aria-hidden />
            <IconButton
              label="Tot — kommt nach der Wartezeit als Wiedervorlage zurück"
              icon={<Skull size={15} />}
              size={30}
              tone="danger"
              onClick={async () => {
                const ok = await confirm({
                  title: "Auf „Tot“ setzen?",
                  message:
                    e.quelle === "termin"
                      ? `${e.name} wird als tot markiert und kommt nach der Wartezeit als Wiedervorlage zurück.`
                      : `${e.name} bleibt tot; die nächste Wiedervorlage kommt nach der Wartezeit.`,
                  confirmLabel: "Tot",
                  destructive: true,
                });
                if (!ok) return;
                start(async () => {
                  const res = await aufgeben(e.art, e.id, e.quelle);
                  if (res.error) onError(res.error);
                  else onDone(null, `${e.name}: tot`);
                });
              }}
            />
          </>
        )}
        {e.ergebnisFehlt && <span className="nf-ra-sep" aria-hidden />}
        <LeadDossierLink kind={e.art} id={e.id} iconOnly />
      </div>
      {kontaktAnchor && (
        <KontaktPopover
          e={e}
          today={today}
          anchor={kontaktAnchor}
          onClose={kontaktClose}
          onDone={(undo, text) => {
            kontaktClose();
            onDone(undo, text);
          }}
        />
      )}
      {terminAnchor && (
        <TerminPopover
          e={e}
          anchor={terminAnchor}
          onClose={terminClose}
          onDone={(text) => {
            terminClose();
            onDone(null, text);
          }}
        />
      )}
      {mehrAnchor && (
        <AnchoredPopover anchor={mehrAnchor} onClose={mehrClose} label="Weitere Ergebnisse" width={220} align="end">
          <div className="nf-menue">
            <button
              type="button"
              onClick={() => {
                mehrClose();
                telefonAktion("nicht_erreicht", "nicht erreicht");
              }}
            >
              Nicht erreicht
            </button>
            <button
              type="button"
              onClick={() => {
                mehrClose();
                telefonAktion("kein_termin", "kein Termin");
              }}
            >
              Kein Termin
            </button>
          </div>
        </AnchoredPopover>
      )}
      {rueckrufAnchor && (
        <RueckrufPopover
          e={e}
          anchor={rueckrufAnchor}
          onClose={rueckrufClose}
          onDone={(text) => {
            rueckrufClose();
            onDone(null, text);
          }}
        />
      )}
      {dialog}
    </div>
  );
}

// ── Suche: Treffer außerhalb von „Heute“ ─────────────────────────────────

/**
 * Die Leads, die die Suche findet, die aber in DIESEM „Heute“ nicht stehen —
 * jeder mit dem Satz, warum nicht und wo er ist (src/app/actions/nachfassSuche.ts).
 * Anlass: Ein Lead war „in keiner Liste“; die Seite schwieg dazu.
 */
function AusserhalbListe({
  ergebnis,
  laedt,
  imEingang,
  darfAlle,
  wer,
  onAlle,
}: {
  ergebnis: NachfassSuchErgebnis | null;
  laedt: boolean;
  imEingang: Set<string>;
  darfAlle: boolean;
  wer: NachfassWer;
  onAlle: () => void;
}) {
  const treffer = (ergebnis?.treffer ?? []).filter((t) => !imEingang.has(t.key));
  if (laedt && !ergebnis) {
    return (
      <div className="card nf-suche-hinweis" role="status">
        Suche auch außerhalb von „Heute“ …
      </div>
    );
  }
  if (!ergebnis) return null;
  if (ergebnis.failed && treffer.length === 0) {
    return (
      <div className="card nf-suche-hinweis" style={{ color: "var(--danger-fg)" }} role="alert">
        Die Suche außerhalb von „Heute“ ist fehlgeschlagen — bitte noch einmal versuchen.
      </div>
    );
  }
  if (treffer.length === 0) return null;
  const kollegeDa = darfAlle && wer === "mein" && treffer.some((t) => t.beiKollege);
  return (
    <section className="card nf-gruppe" style={{ overflow: "hidden" }} aria-label="Nicht in Heute">
      <div className="nf-grp">
        Nicht in „Heute“
        <span>{treffer.length}</span>
        <span style={{ marginLeft: "auto", display: "inline-flex" }}>
          <InfoPopover label="Warum steht er nicht in „Heute“?" width={340}>
            In „Heute“ steht nur, wer einen nächsten Kontakt braucht: kein Termin, nicht erschienen, erschienen ohne
            Ergebnis, Rückruf oder fällige Wiedervorlage — und zwar bei der Person, die den Termin gelegt hat. Alles
            andere findet die Suche hier, mit dem Grund und dem Weg dorthin.
          </InfoPopover>
        </span>
      </div>
      {treffer.map((t) => (
        <div key={t.key} className="nachfass-zeile nf-suche-zeile">
          <div className="nf-text">
            <div className="nf-kopf">
              {t.href ? (
                <Link href={t.href} className="nf-name">
                  {t.name}
                </Link>
              ) : (
                <span className="nf-name">{t.name}</span>
              )}
              <span className="nf-badge" data-ton={t.beiKollege ? "blau" : "neutral"}>
                <span>{t.typ}</span>
                <strong>{t.stand}</strong>
              </span>
            </div>
            {(t.personName || (t.firma && t.firma.trim().toLowerCase() !== t.name.trim().toLowerCase())) && (
              <div className="nf-meta" style={{ paddingLeft: 0 }}>
                {t.firma && t.firma.trim().toLowerCase() !== t.name.trim().toLowerCase() && (
                  <span className="nf-firma" title={t.firma}>
                    {t.firma}
                  </span>
                )}
                {t.personName && (
                  <span className="nf-rolle">
                    bei <strong>{t.personName}</strong>
                  </span>
                )}
              </div>
            )}
            <div className="nf-suche-grund">{t.grund}</div>
          </div>
          <div className="nf-ra">
            {t.href && (
              <Link href={t.href} className="ui-btn" data-variant="secondary" data-size="sm">
                Öffnen
              </Link>
            )}
            <LeadDossierLink kind={t.art} id={t.id} iconOnly />
          </div>
        </div>
      ))}
      {(kollegeDa || ergebnis.truncated || ergebnis.failed) && (
        <div className="nf-suche-fuss">
          {kollegeDa && (
            <Button size="sm" variant="secondary" onClick={onAlle}>
              In „Ganze Organisation“ zeigen
            </Button>
          )}
          {ergebnis.truncated && <span>Mehr Treffer, als hier stehen — genauer suchen, z. B. mit Vor- und Nachname.</span>}
          {ergebnis.failed && <span style={{ color: "var(--danger-fg)" }}>Ein Teil der Suche ist fehlgeschlagen.</span>}
        </div>
      )}
    </section>
  );
}

// ── Reiter „Markiert“: markierte Leads außerhalb von „Heute“ ─────────────

/**
 * Eine Markierung bleibt, bis jemand sie entfernt — auch wenn der Lead
 * gerade nicht in „Heute“ steht (Termin steht, tot, beim Kollegen …). Hier
 * stehen diese Leads mit demselben Grund wie in der Suche
 * (src/lib/nachfassBegruendung.ts), damit keine Markierung unsichtbar wird.
 */
function MarkiertAusserhalbListe({
  liste,
  markierbar,
  onDone,
}: {
  liste: MarkiertAusserhalb[];
  markierbar: boolean;
  onDone: (text: string) => void;
}) {
  if (liste.length === 0) return null;
  return (
    <section className="card nf-gruppe" style={{ overflow: "hidden" }} aria-label="Markiert, nicht in Heute">
      <div className="nf-grp">
        Markiert, nicht in „Heute“
        <span>{liste.length}</span>
        <span style={{ marginLeft: "auto", display: "inline-flex" }}>
          <InfoPopover label="Warum stehen sie hier?" width={340}>
            Diese Leads sind markiert, brauchen aber gerade keinen nächsten Kontakt — zum Beispiel weil ein Termin
            steht oder sie bei einer anderen Person liegen. Die Markierung bleibt, bis jemand sie entfernt. Hier wirkt
            nur der Filter „Markierung“.
          </InfoPopover>
        </span>
      </div>
      {liste.map((t) => (
        <div
          key={t.key}
          className="nachfass-zeile nf-suche-zeile"
          style={{ gridTemplateColumns: markierbar ? "26px minmax(0,1fr) auto" : "minmax(0,1fr) auto" }}
        >
          {markierbar && <MarkierKnopf art={t.art} id={t.id} name={t.name} markierungen={t.markierungen} onDone={onDone} />}
          <div className="nf-text">
            <div className="nf-kopf">
              {t.href ? (
                <Link href={t.href} className="nf-name">
                  {t.name}
                </Link>
              ) : (
                <span className="nf-name">{t.name}</span>
              )}
              <span className="nf-badge" data-ton={t.beiKollege ? "blau" : "neutral"}>
                <span>{t.typ}</span>
                <strong>{t.stand}</strong>
              </span>
              <MarkierChips markierungen={t.markierungen} />
            </div>
            {(t.personName || (t.firma && t.firma.trim().toLowerCase() !== t.name.trim().toLowerCase())) && (
              <div className="nf-meta" style={{ paddingLeft: 0 }}>
                {t.firma && t.firma.trim().toLowerCase() !== t.name.trim().toLowerCase() && (
                  <span className="nf-firma" title={t.firma}>
                    {t.firma}
                  </span>
                )}
                {t.personName && (
                  <span className="nf-rolle">
                    bei <strong>{t.personName}</strong>
                  </span>
                )}
              </div>
            )}
            <div className="nf-suche-grund">{t.grund}</div>
          </div>
          <div className="nf-ra">
            {t.href && (
              <Link href={t.href} className="ui-btn" data-variant="secondary" data-size="sm">
                Öffnen
              </Link>
            )}
            <LeadDossierLink kind={t.art} id={t.id} iconOnly />
          </div>
        </div>
      ))}
    </section>
  );
}

// ── Seite ─────────────────────────────────────────────────────────────────

export function NachfassEingang(props: Props) {
  const router = useRouter();
  const { eintraege, today, nowMs } = props;
  const [toast, setToast] = useState<{ text: string; undo: NachfassUndo | null; fehler?: boolean } | null>(null);
  const [auswahl, setAuswahl] = useState<Set<string>>(new Set());
  // Details je Zeile: Vorgabe für alle (gespeichert) plus einzeln umgeklappte.
  const alleDetails = useSyncExternalStore(detailsAbonnieren, detailsLesen, detailsServer);
  const [umgeklappt, setUmgeklappt] = useState<Set<string>>(new Set());
  const istOffen = (key: string) => alleDetails !== umgeklappt.has(key);
  const umklappen = (key: string) =>
    setUmgeklappt((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  // Vorgabe: nächster Werktag — mit „heute“ sprang der ganze Stapel auf
  // einmal nach „Fällig“ (Prüfung 28.11.).
  const [sammelTag, setSammelTag] = useState<string | null>(() => plusWerktage(today, 1));
  const [fortschritt, setFortschritt] = useState<{ fertig: number; gesamt: number } | null>(null);
  const [sichtbar, setSichtbar] = useState(SEITE_GROESSE);
  // Filter (04.12.): im Browser, damit ein Klick sofort wirkt — der Eingang
  // wird dafür nicht neu geladen. Die Adresse zieht per replaceState nach,
  // so überlebt er Neuladen, Reiterwechsel und geteilte Links.
  const [filter, setFilterRoh] = useState<NachfassFilterAuswahl>(props.filter);
  const setFilter = (next: NachfassFilterAuswahl) => {
    setFilterRoh(next);
    setSichtbar(SEITE_GROESSE);
    setAuswahl(new Set());
    const url = new URL(window.location.href);
    filterInUrl(url, next);
    if (url.href !== window.location.href) window.history.replaceState(window.history.state, "", url.href);
  };
  const [pending, start] = useTransition();
  const { confirm, dialog } = useConfirm();

  // ── Suche (02.12.): über ALLE Reiter dieses „Heute“, dazu alles, was nicht
  // hier steht — mit dem Grund, warum nicht. Der Begriff steht in `?q=`,
  // damit er den Wechsel auf „Ganze Organisation“ übersteht; geschrieben wird
  // er per replaceState, nicht per Navigation (die lüde den Eingang neu).
  const [suche, setSuche] = useState(props.q ?? "");
  const suchFeld = useRef<HTMLInputElement>(null);
  const suchBegriff = suche.trim();
  const suchAktiv = suchBegriff.length >= SUCHE_AB;
  const [suchErgebnis, setSuchErgebnis] = useState<{ q: string; res: NachfassSuchErgebnis } | null>(null);
  const [suchLaedt, setSuchLaedt] = useState(false);
  useEffect(() => {
    const url = new URL(window.location.href);
    if (suchAktiv) url.searchParams.set("q", suchBegriff);
    else url.searchParams.delete("q");
    if (url.href !== window.location.href) window.history.replaceState(window.history.state, "", url.href);
    if (!suchAktiv) return;
    let aktuell = true;
    const t = setTimeout(() => {
      setSuchLaedt(true);
      sucheImNachfassen(suchBegriff)
        .then((res) => {
          if (aktuell) setSuchErgebnis({ q: suchBegriff, res });
        })
        .catch(() => {
          if (aktuell) setSuchErgebnis({ q: suchBegriff, res: { treffer: [], truncated: false, failed: true } });
        })
        .finally(() => {
          if (aktuell) setSuchLaedt(false);
        });
    }, 250);
    return () => {
      aktuell = false;
      clearTimeout(t);
    };
    // `eintraege` mit drin: Nach jeder Aktion (router.refresh) ändert sich, was
    // in „Heute“ steht — ein neuer Termin wandert von oben nach „Nicht in Heute“.
  }, [suchAktiv, suchBegriff, eintraege]);
  // Ein Ergebnis gilt nur für den Begriff, für den es geholt wurde.
  const aktuellesErgebnis = suchErgebnis && suchErgebnis.q === suchBegriff ? suchErgebnis.res : null;

  // Tastatur (Prototyp „Heute"): J/K wählen eine Zeile, E trägt einen
  // Kontakt ein, T setzt einen Termin. Bewusst über das DOM statt über
  // React-Zustand: Die Auswahl ist reine Bedienhilfe, sie ändert keine Zahl
  // und keine Zeile — und sie greift auf die vorhandenen Knöpfe durch, statt
  // die Aktionen ein zweites Mal zu verdrahten. In Eingabefeldern, mit
  // Zusatztasten und bei offenem Dialog/Popover tut sie nichts.
  useEffect(() => {
    function onKey(ev: KeyboardEvent) {
      if (ev.metaKey || ev.ctrlKey || ev.altKey) return;
      const t = ev.target as HTMLElement | null;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      if (document.querySelector('[role="dialog"]')) return;
      if (ev.key === "/") {
        ev.preventDefault();
        suchFeld.current?.focus();
        return;
      }
      const key = ev.key.toLowerCase();
      if (!["j", "k", "e", "t", "m"].includes(key)) return;
      const rows = Array.from(document.querySelectorAll<HTMLElement>("[data-nf-row]"));
      if (rows.length === 0) return;
      const cur = rows.findIndex((r) => r.dataset.selected === "true");
      if (key === "j" || key === "k") {
        ev.preventDefault();
        const next = cur === -1 ? 0 : Math.min(rows.length - 1, Math.max(0, cur + (key === "j" ? 1 : -1)));
        if (cur !== -1) delete rows[cur].dataset.selected;
        rows[next].dataset.selected = "true";
        rows[next].scrollIntoView({ block: "nearest" });
        return;
      }
      if (cur === -1) return;
      const knopf = rows[cur].querySelector<HTMLButtonElement>(`[data-nf-key="${key}"] button`);
      if (knopf) {
        ev.preventDefault();
        knopf.click();
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), toast.undo ? 8000 : 4000);
    return () => clearTimeout(t);
  }, [toast]);

  const markiertReiter = props.reiter === "markiert";
  const wirksam = useMemo(
    () =>
      wirksamerFilter(filter, {
        wiedervorlage: props.reiter === "wiedervorlage",
        alle: props.wer === "alle",
        markiert: props.reiter === "markiert",
      }),
    [filter, props.reiter, props.wer],
  );
  // „Markiert“ (14.12.): derselbe Eingang, nur die markierten Einträge — über
  // alle Gruppen. Kopfzahlen, Badge und die anderen Reiter zählen unverändert.
  const markierte = useMemo(() => eintraege.filter((e) => istMarkiert(e.markierungen)), [eintraege]);
  const gefiltert = useMemo(
    () => filtere(markiertReiter ? markierte : eintraege, wirksam),
    [markiertReiter, markierte, eintraege, wirksam],
  );
  const gruppen = useMemo(() => gruppiere(gefiltert, today, nowMs), [gefiltert, today, nowMs]);
  const alleGruppen = useMemo(() => gruppiere(eintraege, today, nowMs), [eintraege, today, nowMs]);
  // Grundlage der Zahlen an den Filter-Chips: der aktuelle Reiter, ungefiltert.
  const reiterBasis = useMemo(
    () =>
      markiertReiter
        ? markierte
        : REITER_GRUPPEN[props.reiter].flatMap((g) => alleGruppen.get(g) ?? []),
    [alleGruppen, props.reiter, markiertReiter, markierte],
  );
  // Außerhalb von „Heute“ wirkt nur die Markierungs-Achse (die anderen Achsen
  // lesen Felder, die es dort nicht gibt).
  const ausserhalbSichtbar = useMemo(
    () =>
      props.markiertAusserhalb.filter(
        (t) => filter.markierung.length === 0 || labelsVon(t.markierungen).some((l) => filter.markierung.includes(l)),
      ),
    [props.markiertAusserhalb, filter.markierung],
  );
  const reiterTreffer = REITER_GRUPPEN[props.reiter].reduce((n, g) => n + (gruppen.get(g)?.length ?? 0), 0);
  const filterAktiv = !istLeer(wirksam);
  // Nur die sichtbaren Achsen ändern; was hier nicht wirkt, bleibt stehen.
  const sichtbareAchsen: FilterAchse[] = [
    "art",
    "kontakt",
    ...(props.reiter === "wiedervorlage" ? (["grund"] as const) : (["stand"] as const)),
    ...(props.wer === "alle" ? (["person"] as const) : []),
    ...(props.markierungVerfuegbar ? (["markierung"] as const) : []),
  ];
  const filterAendern = (next: NachfassFilterAuswahl) => {
    const neu = { ...filter };
    for (const a of sichtbareAchsen) (neu as Record<FilterAchse, string[]>)[a] = next[a];
    setFilter(neu);
  };
  // Suche: über alle Reiter und Quellen — wer sucht, will ihn finden, egal wo.
  const suchGruppen = useMemo(
    () =>
      suchAktiv
        ? gruppiere(
            eintraege.filter((e) => passtZuSuche(suchBegriff, [e.name, e.firma, e.email], [e.telefon])),
            today,
            nowMs,
          )
        : null,
    [suchAktiv, suchBegriff, eintraege, today, nowMs],
  );
  const eingangKeys = useMemo(() => new Set(eintraege.map((e) => e.key)), [eintraege]);
  const kopf = kopfzahlen(alleGruppen, props.heuteErledigt);
  const aufraeumenAnzahl = alleGruppen.get("aufraeumen")?.length ?? 0;

  const setParam = (key: string, value: string | null) => {
    const url = new URL(window.location.href);
    // Reiter oder Quelle wählen heißt: zurück zur normalen Ansicht. Sonst
    // änderte der Klick während einer Suche sichtbar nichts. Nur der Wechsel
    // der Person behält den Begriff („In ‚Ganze Organisation‘ zeigen“).
    if (key !== "wer") {
      url.searchParams.delete("q");
      setSuche("");
    }
    if (value === null) url.searchParams.delete(key);
    else url.searchParams.set(key, value);
    router.push(`${url.pathname}${url.search}`);
  };

  const done = (undo: NachfassUndo | null, text: string) => {
    setToast({ text, undo });
    router.refresh();
  };

  // Die Zahlen an den Reitern folgen dem Filter — sie sagen, was ein Klick
  // zeigt. Die Kopfzahlen oben bleiben das Gesamtbild.
  // Je Reiter mit dem Filter, wie er DORT wirkt (der Stand gilt in der
  // Wiedervorlage nicht, der Grund nur dort).
  const filterFuer = (r: NachfassReiter) =>
    wirksamerFilter(filter, { wiedervorlage: r === "wiedervorlage", alle: props.wer === "alle", markiert: r === "markiert" });
  const zahlIn = (r: NachfassReiter) =>
    r === "markiert"
      ? filtere(markierte, filterFuer(r)).length + ausserhalbSichtbar.length
      : filtere(
          REITER_GRUPPEN[r].flatMap((g) => alleGruppen.get(g) ?? []),
          filterFuer(r),
        ).length;
  const reiterOptionen: { value: NachfassReiter; label: string }[] = [
    { value: "faellig", label: `Fällig ${zahlIn("faellig")}` },
    // Querschnitt über alle Gruppen (14.12.): was gerade in Absprache ist usw.
    ...(props.markierungVerfuegbar || markiertReiter
      ? [{ value: "markiert" as const, label: `Markiert ${zahlIn("markiert")}` }]
      : []),
    { value: "demnaechst", label: `Demnächst ${zahlIn("demnaechst")}` },
    { value: "wartet", label: istLeer(filterFuer("wartet")) ? "Wartet" : `Wartet ${zahlIn("wartet")}` },
    ...(aufraeumenAnzahl > 0 || props.reiter === "aufraeumen"
      ? [{ value: "aufraeumen" as const, label: `Aufräumen ${zahlIn("aufraeumen")}` }]
      : []),
    // Eigener Reiter, nie im Badge (Punkt 8). Immer sichtbar: Er ist auch der
    // Weg zur Ablage, seit die keinen Navigationspunkt mehr hat.
    { value: "wiedervorlage" as const, label: `Wiedervorlage ${zahlIn("wiedervorlage")}` },
  ];

  const sichtbareGruppen: readonly NachfassGruppe[] = suchAktiv ? GRUPPEN_REIHENFOLGE : REITER_GRUPPEN[props.reiter];
  // Während der Suche: die Treffer aus allen Reitern, unter ihrer Gruppe.
  const anzeigeGruppen = suchGruppen ?? gruppen;
  // Sammelaktion gibt es dort, wo viele Alt- oder Wiedervorlage-Vorgänge auf
  // einmal zu sichten sind.
  const sammelGruppe: NachfassGruppe | null = suchAktiv
    ? null
    : props.reiter === "aufraeumen"
      ? "aufraeumen"
      : props.reiter === "wiedervorlage"
        ? "wiedervorlage"
        : null;
  const sammelListe = sammelGruppe ? gruppen.get(sammelGruppe) ?? [] : [];

  const sammel = async (aktion: "nochmal" | "aufgeben" | "sperren") => {
    const ziel = sammelListe.filter((e) => auswahl.has(e.key));
    if (ziel.length === 0) return;
    if (aktion !== "nochmal") {
      const ok = await confirm({
        title: aktion === "aufgeben" ? `${ziel.length} auf „Tot“ setzen?` : `${ziel.length} sperren?`,
        message:
          aktion === "aufgeben"
            ? "Die Vorgänge werden als tot markiert und kommen nach der Wartezeit als Wiedervorlage zurück."
            : "Die Vorgänge kommen auf die Sperrliste und werden nie wieder vorgelegt.",
        confirmLabel: aktion === "aufgeben" ? "Tot" : "Sperren",
        destructive: true,
      });
      if (!ok) return;
    }
    start(async () => {
      // In Paketen (SAMMEL_PAKET) mit Fortschritt: Jeder Aufruf bleibt kurz,
      // und ein Fehler mitten im Stapel lässt die erledigten stehen.
      let ok = 0;
      const fehler = new Set<string>();
      setFortschritt({ fertig: 0, gesamt: ziel.length });
      for (let i = 0; i < ziel.length; i += SAMMEL_PAKET) {
        const paket = ziel.slice(i, i + SAMMEL_PAKET);
        try {
          const res = await sammelAktion(
            paket.map((e) => ({ art: e.art, id: e.id, quelle: e.quelle })),
            aktion,
            sammelTag ?? plusWerktage(today, 1),
          );
          ok += res.ok;
          for (const f of res.fehler) fehler.add(f);
        } catch {
          fehler.add("Ein Paket konnte nicht gespeichert werden.");
        }
        setFortschritt({ fertig: Math.min(ziel.length, i + paket.length), gesamt: ziel.length });
      }
      setFortschritt(null);
      setAuswahl(new Set());
      setToast({
        text: fehler.size ? `${ok} erledigt, Fehler: ${[...fehler].join(" · ")}` : `${ok} erledigt`,
        undo: null,
        fehler: fehler.size > 0,
      });
      router.refresh();
    });
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "var(--sp-7)" }}>
      {/* Kopfzahlen */}
      <div className="kpi-row" data-cols={4}>
        {[
          { label: "Überfällig", wert: kopf.ueberfaellig, ton: kopf.ueberfaellig > 0 ? DRAN_TONE.fg : undefined },
          { label: "Heute", wert: kopf.heute },
          { label: "Diese Woche", wert: kopf.dieseWoche },
          { label: "Heute erledigt", wert: kopf.heuteErledigt },
        ].map((k) => (
          <div key={k.label} className="card" style={{ padding: "var(--sp-6) var(--sp-7)" }}>
            <div className="eyebrow eyebrow-muted">{k.label}</div>
            <div className="kpi-value" style={{ fontSize: "var(--fs-2xl)", color: k.ton }}>
              {k.wert.toLocaleString("de-DE")}
            </div>
          </div>
        ))}
      </div>

      {!props.protokollVerfuegbar && (
        <div className="card" style={{ padding: "var(--sp-6)", color: "var(--warning-fg)", fontSize: "var(--fs-sm)" }}>
          Das Kontakt-Protokoll fehlt noch in der Datenbank (Migration 0049). Der Eingang zeigt alles, „Kontakt
          eintragen&ldquo; und „Tot&ldquo; funktionieren aber erst danach.
        </div>
      )}
      {!props.vollstaendig && (
        <div className="card" style={{ padding: "var(--sp-6)", color: "var(--danger-fg)", fontSize: "var(--fs-sm)" }}>
          Ein Teil der Vorgänge konnte nicht geladen werden — diese Liste ist unvollständig. Bitte die Seite neu
          laden.
        </div>
      )}
      {!props.markierungVerfuegbar && (
        <div className="card" style={{ padding: "var(--sp-6)", color: "var(--warning-fg)", fontSize: "var(--fs-sm)" }}>
          Die Markierungen fehlen noch in der Datenbank (Migration 0055) oder konnten nicht geladen werden. „Heute“
          funktioniert sonst wie gewohnt.
        </div>
      )}
      {!props.recyclingVerfuegbar && props.reiter === "wiedervorlage" && (
        <div className="card" style={{ padding: "var(--sp-6)", color: "var(--warning-fg)", fontSize: "var(--fs-sm)" }}>
          Die Wiedervorlagen konnten nicht geladen werden — sie fehlen in dieser Liste.
        </div>
      )}

      {/* Reiter und Filter — vorn die Personenachse (28.11.): meine Vorgänge
          oder die der ganzen Organisation, dort mit „terminiert“/„geführt“. */}
      {props.darfAlle && (
        <div className="nf-wer">
          <Segmented
            options={[
              { value: "mein", label: "Meine" },
              { value: "alle", label: "Ganze Organisation" },
            ]}
            value={props.wer}
            onChange={(v) => setParam("wer", v === "mein" ? null : v)}
            size="md"
            ariaLabel="Person"
          />
        </div>
      )}
      <div style={{ display: "flex", flexWrap: "wrap", gap: "var(--sp-5)", alignItems: "center" }}>
        <Segmented
          options={reiterOptionen}
          value={props.reiter}
          onChange={(v) => setParam("reiter", v === "faellig" ? null : v)}
          ariaLabel="Ansicht"
        />
        <label className="nf-suche">
          <Search size={14} aria-hidden />
          <input
            ref={suchFeld}
            type="search"
            className="ui-input"
            value={suche}
            onChange={(ev) => setSuche(ev.target.value)}
            onKeyDown={(ev) => {
              if (ev.key === "Escape") {
                setSuche("");
                (ev.target as HTMLInputElement).blur();
              }
            }}
            placeholder="Lead suchen: Name, Firma, Nummer"
            aria-label="Lead suchen"
            autoComplete="off"
            spellCheck={false}
          />
          {suche && (
            <button type="button" className="nf-suche-leeren" onClick={() => setSuche("")} aria-label="Suche leeren">
              <X size={13} aria-hidden />
            </button>
          )}
        </label>
        <button
          type="button"
          className="nf-details-schalter"
          aria-pressed={alleDetails}
          onClick={() => {
            setUmgeklappt(new Set());
            detailsSchreiben(!alleDetails);
          }}
        >
          {alleDetails ? <ChevronDown size={14} aria-hidden /> : <ChevronRight size={14} aria-hidden />}
          {alleDetails ? "Details ausblenden" : "Details einblenden"}
        </button>
      </div>

      <NachfassFilterLeiste
        basis={reiterBasis}
        auswahl={wirksam}
        onChange={filterAendern}
        onReset={() => setFilter(LEERER_FILTER)}
        treffer={reiterTreffer}
        wiedervorlage={props.reiter === "wiedervorlage"}
        markiert={markiertReiter}
        markierungVerfuegbar={props.markierungVerfuegbar}
        alle={props.wer === "alle"}
        suchAktiv={suchAktiv}
      />

      {sammelGruppe && (
        <div className="card" style={{ padding: "var(--sp-6) var(--sp-7)", display: "grid", gap: "var(--sp-4)" }}>
          {/* Sichtbar nur die Zahl; die Erklärung steht im Info-Icon (Regel 28.11.). */}
          <div className="nf-sammel-kopf">
            {sammelGruppe === "aufraeumen" ? (
              <>
                <strong>Noch {sammelListe.length} offen</strong>
                <InfoPopover label="Was ist „Aufräumen“?" width={340}>
                  Altbestand vor dem Start des Eingangs: Vorgänge, deren letztes Lebenszeichen mehr als 14 Tage vor dem
                  Stichtag liegt und die seitdem niemand angefasst hat. Einmal sichten — danach startet „Fällig“ sauber.
                </InfoPopover>
              </>
            ) : (
              <>
                <strong>{sammelListe.length} fällig</strong>
                <InfoPopover label="Was ist die Wiedervorlage?" width={340}>
                  Tote Leads, deren Wartezeit um ist — ein neuer Versuch lohnt sich. Sie zählen nicht im Badge; arbeite
                  sie ab, wenn „Fällig“ leer ist.
                </InfoPopover>
                <Link href="/ablage" className="nf-sammel-link">
                  Ablage &amp; Sperrliste
                </Link>
              </>
            )}
          </div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: "var(--sp-3)", alignItems: "center" }}>
            <Button
              size="sm"
              variant="secondary"
              onClick={() =>
                setAuswahl(auswahl.size === sammelListe.length ? new Set() : new Set(sammelListe.map((e) => e.key)))
              }
            >
              {auswahl.size === sammelListe.length && sammelListe.length > 0 ? "Keine auswählen" : "Alle auswählen"}
            </Button>
            <span style={{ fontSize: "var(--fs-sm)", color: "var(--text-muted)" }} role="status">
              {fortschritt ? `${fortschritt.fertig} von ${fortschritt.gesamt} erledigt …` : `${auswahl.size} ausgewählt`}
            </span>
            <span style={{ marginLeft: "auto", display: "inline-flex", gap: "var(--sp-3)", alignItems: "center" }}>
              <span style={{ fontSize: "var(--fs-sm)", color: "var(--text-muted)" }}>Nächster Kontakt</span>
              <DatePicker value={sammelTag} onChange={setSammelTag} shortFormat />
              <Button size="sm" variant="primary" disabled={!auswahl.size} loading={pending} onClick={() => sammel("nochmal")}>
                Nochmal versuchen
              </Button>
              <Button size="sm" variant="secondary" disabled={!auswahl.size || pending} onClick={() => sammel("aufgeben")}>
                Tot
              </Button>
              <Button size="sm" variant="danger" disabled={!auswahl.size || pending} onClick={() => sammel("sperren")}>
                Sperren
              </Button>
            </span>
          </div>
        </div>
      )}

      {suchAktiv && (
        <div className="nf-suche-kopf" role="status">
          {(() => {
            const n = sichtbareGruppen.reduce((sum, g) => sum + (anzeigeGruppen.get(g)?.length ?? 0), 0);
            return n === 1 ? "1 Treffer in „Heute“" : `${n} Treffer in „Heute“`;
          })()}
          <InfoPopover label="Wo sucht die Suche?" width={320}>
            Über alle Reiter — Fällig, Demnächst, Wartet, Aufräumen und Wiedervorlage —, unabhängig vom gewählten Reiter
            und Filter. Darunter steht, was es zu dem Namen sonst gibt und warum es nicht in „Heute“ steht. Umlaute sind
            egal: „huseyin“ findet „Hüseyin“.
          </InfoPopover>
        </div>
      )}

      {sichtbareGruppen.map((g) => {
        const voll = anzeigeGruppen.get(g) ?? [];
        if (voll.length === 0) return null;
        // Lange Reiter seitenweise (Wiedervorlage im Januar: vierstellig).
        const liste = voll.slice(0, sichtbar);
        return (
          <section key={g} className="card nf-gruppe" style={{ overflow: "hidden" }}>
            {/* Gruppenkopf ohne Band (Prototyp `tr.grp`): ruhiger Text,
                Gold nur dort, wo die Gruppe selbst „zu spät" sagt. */}
            <div className="nf-grp" data-ton={g === "ueberfaellig" || g === "ergebnis_fehlt" ? "dran" : undefined}>
              {GRUPPEN_LABEL[g]}
              <span>{voll.length}</span>
            </div>
            {liste.map((e) => (
              <Zeile
                key={e.key}
                e={e}
                today={today}
                nowMs={nowMs}
                alle={props.wer === "alle"}
                offen={istOffen(e.key)}
                onToggle={() => umklappen(e.key)}
                gruppe={g}
                auswahl={auswahl.has(e.key)}
                onAuswahl={
                  g === sammelGruppe
                    ? (v) =>
                        setAuswahl((prev) => {
                          const next = new Set(prev);
                          if (v) next.add(e.key);
                          else next.delete(e.key);
                          return next;
                        })
                    : null
                }
                onDone={done}
                onError={(text) => setToast({ text, undo: null, fehler: true })}
                markierbar={props.markierungVerfuegbar}
              />
            ))}
            {voll.length > liste.length && (
              <div style={{ padding: "var(--sp-5) var(--sp-7)", display: "flex", gap: "var(--sp-4)", alignItems: "center" }}>
                <Button size="sm" variant="secondary" onClick={() => setSichtbar((n) => n + SEITE_GROESSE)}>
                  Weitere {Math.min(SEITE_GROESSE, voll.length - liste.length)} anzeigen
                </Button>
                <span style={{ fontSize: "var(--fs-sm)", color: "var(--text-muted)" }}>
                  {liste.length} von {voll.length}
                </span>
              </div>
            )}
          </section>
        );
      })}

      {!suchAktiv && sichtbareGruppen.some((g) => (anzeigeGruppen.get(g) ?? []).length > 0) && (
        <div className="keys nf-keys hide-on-mobile" aria-hidden>
          <span>
            <kbd>J</kbd>
            <kbd>K</kbd> Zeile wählen
          </span>
          <span>
            <kbd>E</kbd> Kontakt eintragen
          </span>
          <span>
            <kbd>T</kbd> Termin
          </span>
          {props.markierungVerfuegbar && (
            <span>
              <kbd>M</kbd> Markieren
            </span>
          )}
          <span>
            <kbd>/</kbd> Suchen
          </span>
          <span style={{ marginLeft: "auto", display: "inline-flex" }}>
            <InfoPopover label="Was heißt der goldene Punkt?" width={280}>
              Gold: jetzt dran — fällig und noch nicht angefasst.
            </InfoPopover>
          </span>
        </div>
      )}

      {markiertReiter && !suchAktiv && (
        <MarkiertAusserhalbListe
          liste={ausserhalbSichtbar}
          markierbar={props.markierungVerfuegbar}
          onDone={(text) => done(null, text)}
        />
      )}

      {suchAktiv && (
        <AusserhalbListe
          ergebnis={aktuellesErgebnis}
          laedt={suchLaedt}
          imEingang={eingangKeys}
          darfAlle={props.darfAlle}
          wer={props.wer}
          onAlle={() => setParam("wer", "alle")}
        />
      )}

      {suchAktiv &&
        aktuellesErgebnis &&
        !suchLaedt &&
        sichtbareGruppen.every((g) => (anzeigeGruppen.get(g) ?? []).length === 0) &&
        aktuellesErgebnis.treffer.filter((t) => !eingangKeys.has(t.key)).length === 0 &&
        !aktuellesErgebnis.failed && (
          <div className="card" style={{ padding: "var(--sp-11) var(--sp-7)", textAlign: "center", color: "var(--text-secondary)" }}>
            Kein Lead zu „{suchBegriff}“ gefunden — weder in „Heute“ noch in Listen, Terminen oder der Ablage.
          </div>
        )}

      {!suchAktiv &&
        sichtbareGruppen.every((g) => (anzeigeGruppen.get(g) ?? []).length === 0) &&
        !(markiertReiter && ausserhalbSichtbar.length > 0) && (
        <div className="card" style={{ padding: "var(--sp-11) var(--sp-7)", textAlign: "center", color: "var(--text-secondary)" }}>
          {filterAktiv ? (
            <span style={{ display: "inline-flex", flexWrap: "wrap", gap: "var(--sp-4)", alignItems: "center", justifyContent: "center" }}>
              Nichts für diesen Filter.
              <Button size="sm" variant="secondary" onClick={() => setFilter(LEERER_FILTER)}>
                Filter zurücksetzen
              </Button>
            </span>
          ) : markiertReiter
            ? "Noch nichts markiert. Markiere einen Lead über das Fähnchen vor dem Namen (oder Taste M) — zum Beispiel „In Absprache“."
            : props.reiter === "faellig"
            ? "Nichts fällig. Wer offen ist, steht mit seinem nächsten Kontakt unter „Demnächst“ oder „Wartet“."
            : props.reiter === "wiedervorlage"
              ? "Keine Wiedervorlage fällig."
              : "Hier steht gerade nichts."}
        </div>
      )}

      {toast && (
        <div
          role="status"
          className="glass-popover"
          style={{
            position: "fixed",
            bottom: "var(--sp-8)",
            left: "50%",
            transform: "translateX(-50%)",
            zIndex: 60,
            padding: "var(--sp-5) var(--sp-7)",
            borderRadius: "var(--r-lg)",
            display: "flex",
            alignItems: "center",
            gap: "var(--sp-5)",
            color: toast.fehler ? "var(--danger-fg)" : "var(--text-primary)",
            maxWidth: "calc(100vw - 32px)",
          }}
        >
          <span style={{ fontSize: "var(--fs-sm)" }}>{toast.text}</span>
          {toast.undo && (
            <Button
              size="sm"
              variant="ghost"
              icon={<Undo2 size={13} />}
              onClick={() => {
                const token = toast.undo!;
                setToast(null);
                start(async () => {
                  const res = await nachfassRueckgaengig(token);
                  setToast({ text: res.error ?? "Zurückgenommen.", undo: null, fehler: Boolean(res.error) });
                  router.refresh();
                });
              }}
            >
              Rückgängig
            </Button>
          )}
        </div>
      )}
      {dialog}
    </div>
  );
}
