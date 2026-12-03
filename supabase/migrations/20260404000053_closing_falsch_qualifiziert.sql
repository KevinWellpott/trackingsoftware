-- 0053 — Closing: Ergebnis „Falsch qualifiziert"
--
-- 0001–0052 sind eingespielt und eingefroren; keine Zeile dieser Datei ändert
-- eine davon. Der CHECK unten wird ERSETZT (gelöscht und mit einem
-- zusätzlichen Wert neu angelegt) — dieselbe Bauart wie 0032 und 0043.
--
-- ═══════════════════════════════════════════════════════════════════════════
--  WARUM
--
--  Im Closing zeigt sich oft erst, dass der Lead schon im Erstgespräch hätte
--  aussortiert werden müssen (kein Budget, kein Entscheider, kein Bedarf).
--  Das ist kein Fehler des Closers, sondern der Qualifizierung. Bisher landete
--  der Fall unter einem gewöhnlichen Verlustgrund und drückte die
--  Abschlussrate des Closers — beim Setter, der ihn verursacht hat, tauchte er
--  nirgends auf.
--
--  Neu: ein eigener Verlustgrund `falsch_qualifiziert`. Die Analyse rechnet
--  ihn dem SETTER an (Setting-Tab, Spalte „Falsch qualifiziert") und nimmt
--  ihn aus dem Nenner der Abschlussrate des Closers.
--
--  Bewusst NICHT `falsche_zielgruppe`: Der bleibt als eigener Grund stehen
--  (der Lead gehört gar nicht in den Funnel und bekommt nie eine
--  Wiedervorlage). „Falsch qualifiziert" heißt dagegen: Zielgruppe stimmt,
--  aber eines der Kriterien war schon beim Erstgespräch nicht erfüllt.
-- ═══════════════════════════════════════════════════════════════════════════
--
--  WAS
--
--   `closing_calls.lost_reason_code`  + 'falsch_qualifiziert'
--
--  Mehr braucht es nicht:
--   * Recycling: `schedule_recycle('closing', …)` (0033/0037/0040,
--     eingefroren) fällt für einen unbekannten Code auf
--     `days_default_closing_lost` zurück — der Lead bekommt also eine
--     Wiedervorlage, genau wie ein im Erstgespräch disqualifizierter Lead sie
--     bekommen hätte. Seit dem Rückbau schreibt `/settings` alle vierzehn
--     Frist-Spalten mit derselben Zahl; es gilt also die eine Frist.
--   * Der CHECK „falsche_zielgruppe/kein_fit bekommen nie ein Datum" (0033)
--     sitzt auf ZWEI Spalten und wird hier nicht angefasst (Auswahl über
--     `conkey = [lost_reason_code]`, nicht über den Text).
--   * `dropout_lists('kein_close')` und `recycle_tasks` reichen den Code roh
--     durch; die Beschriftung macht die App.
--
-- ═══════════════════════════════════════════════════════════════════════════
--  WANN EINSPIELEN — VOR dem Deploy des zugehörigen Codes.
--
--   * Zu spät: Der Knopf „Falsch qualifiziert" schreibt einen Wert, den der
--     CHECK abweist. Die App fängt das ab und sagt „Migration 0053 fehlt" —
--     der Knopf tut dann nichts.
--   * Zu früh ist folgenlos: Die heute laufende App schreibt den Wert nie.
--
--  Die Supabase-Konsole führt bei markiertem Text nur die Markierung aus und
--  hinterlässt Halbzustände ohne Fehlermeldung (docs §7): NICHTS markieren,
--  „Run" auf die ganze Datei, danach den Verifikationsblock am Ende fahren.
--
--  Beliebig oft ausführbar: Gelöscht wird jeder CHECK, der GENAU auf
--  `lost_reason_code` sitzt, danach wird er unter festem Namen neu angelegt.
-- ═══════════════════════════════════════════════════════════════════════════

do $$
declare
  r record;
begin
  for r in
    select c.conname
      from pg_constraint c
      join pg_attribute a on a.attrelid = c.conrelid and a.attname = 'lost_reason_code'
     where c.conrelid = 'public.closing_calls'::regclass
       and c.contype = 'c'
       and c.conkey = array[a.attnum]
  loop
    execute format('alter table public.closing_calls drop constraint %I', r.conname);
  end loop;

  alter table public.closing_calls add constraint closing_calls_lost_reason_code_chk
    check (lost_reason_code is null or lost_reason_code in
           ('preis', 'timing', 'kein_bedarf', 'entscheider', 'wettbewerb', 'vertrauen',
            'ghosting', 'falsche_zielgruppe', 'kein_fit', 'falsch_qualifiziert', 'sonstiges'));
end
$$;

comment on column public.closing_calls.lost_reason_code is
  'Zählbarer Verlustgrund (0029, 0032, 0053). falsch_qualifiziert (0053) = '
  'der Lead hätte im Erstgespräch aussortiert werden müssen: zählt beim Setter, '
  'fällt aus dem Nenner der Abschlussrate des Closers.';

-- ═══════════════════════════════════════════════════════════════════════════
--  VERIFIKATION — nach dem Einspielen einzeln ausführen.
--
--  A) Genau EIN CHECK auf der Spalte, und er kennt den neuen Wert.
--     Erwartet: 1 Zeile, `kennt_neu = t`.
--
--  select c.conname,
--         pg_get_constraintdef(c.oid) like '%falsch_qualifiziert%' as kennt_neu
--    from pg_constraint c
--    join pg_attribute a on a.attrelid = c.conrelid and a.attname = 'lost_reason_code'
--   where c.conrelid = 'public.closing_calls'::regclass
--     and c.contype = 'c'
--     and c.conkey = array[a.attnum];
--
--  B) Der Recycling-CHECK aus 0033 steht noch (er sitzt auf zwei Spalten).
--     Erwartet: mindestens 1 Zeile.
--
--  select conname from pg_constraint
--   where conrelid = 'public.closing_calls'::regclass and contype = 'c'
--     and pg_get_constraintdef(oid) like '%kein_fit%'
--     and pg_get_constraintdef(oid) like '%next_recycle_at%';
--
--  C) Probe mit genau einer Zeile, danach zurückgerollt. Erwartet: das
--     UPDATE liefert GENAU EINE Zeile zurück (ein UPDATE ohne Treffer liefe
--     ebenfalls „durch" und bewiese nichts — Muster 0041).
--
--  begin;
--  update public.closing_calls
--     set status = 'verloren', closed = false, lost_reason_code = 'falsch_qualifiziert',
--         next_recycle_at = null
--   where id = (select id from public.closing_calls limit 1)
--  returning id, lost_reason_code;
--  rollback;
-- ═══════════════════════════════════════════════════════════════════════════
