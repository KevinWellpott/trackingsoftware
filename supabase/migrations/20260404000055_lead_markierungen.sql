-- 0055 — Markierungen in „Heute“ (/nachfassen)
--
-- 0001–0053 sind eingespielt bzw. geschrieben; 0054 ist auf einem anderen
-- Branch vergeben (Funnel-Eingang). Keine Zeile dieser Datei ändert eine
-- frühere Migration. Rein additiv: eine neue Tabelle, Indizes und RLS.
--
-- ═══════════════════════════════════════════════════════════════════════════
--  WARUM (Auftrag 14.12.2026)
--
--  In „Heute“ sollen Leads markiert werden können, die gerade in Absprache
--  sind, auf eine Rückmeldung warten usw. — für einen selbst (privat) oder
--  für die ganze Organisation. Die Markierung ist reine Information: Sie
--  ändert keine Fälligkeit, kein Badge, keine Gruppe. Sie bleibt, bis jemand
--  sie entfernt.
--
--  ENTWURF (Muster nachfass_kontakte, 0049)
--  · Kein `workspace_id`: Die Zeile folgt ihrem Vorgang über den
--    Fremdschlüssel. Nutzer-Umzug und Löschvorschau müssen sie nicht kennen.
--  · Genau EIN Bezug, echte FKs mit `on delete cascade`.
--  · `bezug` (generiert) = die eine gesetzte ID — trägt die beiden
--    Eindeutigkeiten: höchstens EINE Organisations-Markierung je Vorgang und
--    höchstens EINE private Markierung je Vorgang und Person.
--  · Feste Labels als CHECK, keine Label-Tabelle (flach statt konfigurierbar).
--  · RLS über den Eltern-Vorgang (Unterabfrage unter der RLS des Aufrufers)
--    UND die Sichtbarkeit: private Zeilen sieht und ändert nur, wer sie
--    angelegt hat; Organisations-Zeilen jedes Mitglied, das den Vorgang sieht.
--
--  EINSPIELEN: VOR dem Deploy (die Seite liest die Tabelle; fehlt sie, zeigt
--  „Heute“ einen Hinweis und läuft sonst unverändert). Ganze Datei, nichts
--  markieren, danach den Verifikationsblock.
-- ═══════════════════════════════════════════════════════════════════════════

begin;

create table if not exists public.lead_markierungen (
  id                  uuid primary key default gen_random_uuid(),
  setting_call_id     uuid references public.setting_calls(id) on delete cascade,
  closing_call_id     uuid references public.closing_calls(id) on delete cascade,
  contact_id          uuid references public.contacts(id)      on delete cascade,
  phone_lead_id       uuid references public.phone_leads(id)   on delete cascade,
  bezug               uuid generated always as (coalesce(setting_call_id, closing_call_id, contact_id, phone_lead_id)) stored,
  label               text not null check (label in ('in_absprache', 'wichtig', 'wartet', 'angebot')),
  notiz               text check (notiz is null or char_length(notiz) <= 280),
  sichtbarkeit        text not null check (sichtbarkeit in ('privat', 'organisation')),
  created_by_user_id  uuid references auth.users(id) on delete set null,
  created_at          timestamptz not null default now(),
  updated_by_user_id  uuid references auth.users(id) on delete set null,
  updated_at          timestamptz not null default now(),
  constraint lead_markierungen_ein_bezug
    check (num_nonnulls(setting_call_id, closing_call_id, contact_id, phone_lead_id) = 1)
);

comment on table public.lead_markierungen is
  'Markierungen in „Heute“ (0055): genau ein Bezug, Label + Notiz, privat oder für die Organisation. Reine Information, keine Fälligkeit. Kein workspace_id — folgt dem Eltern-Vorgang.';

create unique index if not exists lead_markierungen_org_uniq
  on public.lead_markierungen (bezug) where sichtbarkeit = 'organisation';
create unique index if not exists lead_markierungen_privat_uniq
  on public.lead_markierungen (bezug, created_by_user_id) where sichtbarkeit = 'privat';
create index if not exists lead_markierungen_setting_idx on public.lead_markierungen (setting_call_id) where setting_call_id is not null;
create index if not exists lead_markierungen_closing_idx on public.lead_markierungen (closing_call_id) where closing_call_id is not null;
create index if not exists lead_markierungen_contact_idx on public.lead_markierungen (contact_id)      where contact_id is not null;
create index if not exists lead_markierungen_lead_idx    on public.lead_markierungen (phone_lead_id)   where phone_lead_id is not null;
create index if not exists lead_markierungen_user_idx    on public.lead_markierungen (created_by_user_id);

alter table public.lead_markierungen enable row level security;

-- Sichtbar: Organisations-Markierungen und die eigenen privaten — jeweils
-- nur an einem Vorgang, den der Aufrufer sehen darf (Mandantengrenze,
-- data_scope und Plattform-Admin wie an der Elternzeile).
drop policy if exists lead_markierungen_select on public.lead_markierungen;
create policy lead_markierungen_select on public.lead_markierungen
  for select to authenticated
  using (
    (sichtbarkeit = 'organisation' or created_by_user_id = (select auth.uid()))
    and (
         (setting_call_id is not null and exists (select 1 from public.setting_calls p where p.id = setting_call_id))
      or (closing_call_id is not null and exists (select 1 from public.closing_calls p where p.id = closing_call_id))
      or (contact_id      is not null and exists (select 1 from public.contacts p      where p.id = contact_id))
      or (phone_lead_id   is not null and exists (select 1 from public.phone_leads p   where p.id = phone_lead_id))
    )
  );

drop policy if exists lead_markierungen_insert on public.lead_markierungen;
create policy lead_markierungen_insert on public.lead_markierungen
  for insert to authenticated
  with check (
    created_by_user_id = (select auth.uid())
    and (
         (setting_call_id is not null and exists (select 1 from public.setting_calls p where p.id = setting_call_id))
      or (closing_call_id is not null and exists (select 1 from public.closing_calls p where p.id = closing_call_id))
      or (contact_id      is not null and exists (select 1 from public.contacts p      where p.id = contact_id))
      or (phone_lead_id   is not null and exists (select 1 from public.phone_leads p   where p.id = phone_lead_id))
    )
  );

-- Ändern: eine Organisations-Markierung jedes Mitglied, das den Vorgang
-- sieht; eine private nur, wer sie angelegt hat. WITH CHECK verhindert, dass
-- jemand eine fremde Organisations-Markierung zu einer „privaten“ macht, die
-- er dann nicht mehr besitzt.
drop policy if exists lead_markierungen_update on public.lead_markierungen;
create policy lead_markierungen_update on public.lead_markierungen
  for update to authenticated
  using (
    (sichtbarkeit = 'organisation' or created_by_user_id = (select auth.uid()))
    and (
         (setting_call_id is not null and exists (select 1 from public.setting_calls p where p.id = setting_call_id))
      or (closing_call_id is not null and exists (select 1 from public.closing_calls p where p.id = closing_call_id))
      or (contact_id      is not null and exists (select 1 from public.contacts p      where p.id = contact_id))
      or (phone_lead_id   is not null and exists (select 1 from public.phone_leads p   where p.id = phone_lead_id))
    )
  )
  with check (
    (sichtbarkeit = 'organisation' or created_by_user_id = (select auth.uid()))
    and updated_by_user_id = (select auth.uid())
  );

drop policy if exists lead_markierungen_delete on public.lead_markierungen;
create policy lead_markierungen_delete on public.lead_markierungen
  for delete to authenticated
  using (
    (sichtbarkeit = 'organisation' or created_by_user_id = (select auth.uid()))
    and (
         (setting_call_id is not null and exists (select 1 from public.setting_calls p where p.id = setting_call_id))
      or (closing_call_id is not null and exists (select 1 from public.closing_calls p where p.id = closing_call_id))
      or (contact_id      is not null and exists (select 1 from public.contacts p      where p.id = contact_id))
      or (phone_lead_id   is not null and exists (select 1 from public.phone_leads p   where p.id = phone_lead_id))
    )
  );

-- Der Bezug ist nach dem Anlegen fest: Eine Markierung wandert nicht auf
-- einen anderen Vorgang (die Spalten sind für `authenticated` nicht änderbar).
grant select, insert, delete on public.lead_markierungen to authenticated;
grant update (label, notiz, sichtbarkeit, updated_by_user_id, updated_at) on public.lead_markierungen to authenticated;
grant all on public.lead_markierungen to service_role;
revoke all on public.lead_markierungen from anon;

commit;

-- ═══════════════════════════════════════════════════════════════════════════
--  VERIFIKATION
-- ═══════════════════════════════════════════════════════════════════════════
-- V1 Tabelle, RLS, vier Policies. Erwartet: 1 Zeile, rls = true, policies = 4.
-- select c.relname, c.relrowsecurity as rls,
--        (select count(*) from pg_policies p where p.tablename = 'lead_markierungen') as policies
--   from pg_class c where c.relname = 'lead_markierungen' and c.relnamespace = 'public'::regnamespace;
--
-- V2 Der CHECK „genau ein Bezug“ greift. In einer Transaktion, die
--    zurückrollt; das INSERT MUSS mit 23514 scheitern.
-- begin;
--   insert into public.lead_markierungen (label, sichtbarkeit) values ('wichtig', 'privat') returning id;
-- rollback;
--
-- V3 Kein Fremdschlüssel auf workspaces. Erwartet: leere Menge.
-- select conname from pg_constraint
--  where conrelid = 'public.lead_markierungen'::regclass and confrelid = 'public.workspaces'::regclass;
--
-- V4 Zwei Eindeutigkeiten. Erwartet: 2 Zeilen (…_org_uniq, …_privat_uniq).
-- select indexname from pg_indexes where tablename = 'lead_markierungen' and indexname like '%uniq';
