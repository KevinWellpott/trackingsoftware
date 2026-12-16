-- 0056 — Telefon-Schalter je Nutzer: Rückruf und Gatekeeper/Entscheider
--
-- 0001–0055 sind eingespielt bzw. geschrieben; 0054 ist auf einem anderen
-- Branch vergeben (Funnel-Eingang). Keine Zeile dieser Datei ändert eine
-- frühere Migration. Rein additiv: zwei Spalten an `profiles`.
--
-- ═══════════════════════════════════════════════════════════════════════════
--  WARUM (Auftrag 16.12.2026)
--
--  Am 28.11. sind der Rückruf-Knopf und die Abfragen „Gatekeeper erreicht?“
--  / „Entscheider erreicht?“ aus dem Call-Modus gefallen. Manche Setter
--  brauchen sie. Jeder Nutzer schaltet sie jetzt selbst ein oder aus
--  (Einstellungen → Telefon). Standard für alle: aus — der Dialer bleibt,
--  wie er seit dem 28.11. ist, bis jemand umschaltet.
--
--  ENTWURF
--  · Eine Einstellung je PERSON, nicht je Organisation: `profiles` (1 Zeile
--    je Login). Ändern darf sie jeder für sich über die bestehende Policy
--    `profiles_update_own` (0001); Plattform-Admins über
--    `profiles_platform_admin_update` (0025). Keine neue Policy nötig.
--  · Zwei feste Spalten statt eines JSON-Felds (flach statt konfigurierbar).
--
--  EINSPIELEN: VOR oder NACH dem Deploy, beides geht. Fehlen die Spalten,
--  liest die App „aus“ und die Einstellungsseite zeigt einen Hinweis.
--  Ganze Datei, nichts markieren, danach den Verifikationsblock.
-- ═══════════════════════════════════════════════════════════════════════════

begin;

alter table public.profiles
  add column if not exists dialer_rueckruf   boolean not null default false,
  add column if not exists dialer_gatekeeper boolean not null default false;

comment on column public.profiles.dialer_rueckruf is
  'Call-Modus: Rückruf-Knopf (Taste 5) einblenden. Je Nutzer, Standard aus (0056).';
comment on column public.profiles.dialer_gatekeeper is
  'Call-Modus: Abfragen „Gatekeeper erreicht?“ und „Entscheider erreicht?“ einblenden. Je Nutzer, Standard aus (0056).';

commit;

-- ── Verifikation (danach einzeln ausführen) ────────────────────────────────
-- Erwartet: 2 Zeilen, data_type boolean, is_nullable NO, column_default false.
-- select column_name, data_type, is_nullable, column_default
--   from information_schema.columns
--  where table_schema = 'public' and table_name = 'profiles'
--    and column_name in ('dialer_rueckruf', 'dialer_gatekeeper');
--
-- Erwartet: alle Nutzer mit false/false.
-- select dialer_rueckruf, dialer_gatekeeper, count(*) from public.profiles group by 1, 2;
