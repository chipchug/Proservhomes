-- Contractor onboarding v2: required documents + lunch-hour interview booking
-- Run once in the Supabase SQL Editor.

-- 1. New application fields ---------------------------------------------------
alter table applications add column if not exists documents      jsonb default '{}'::jsonb; -- {coi_gl:path, w9:path, wc:path, wc_exempt:bool, auto:path, hic:path}
alter table applications add column if not exists equipment      jsonb default '[]'::jsonb;
alter table applications add column if not exists crew_size      int;
alter table applications add column if not exists availability   jsonb default '[]'::jsonb;
alter table applications add column if not exists references_list jsonb default '[]'::jsonb;
alter table applications add column if not exists insurance_agent jsonb;               -- {name, phone, email}
alter table applications add column if not exists business_name  text;
alter table applications add column if not exists hic_number     text;
alter table applications add column if not exists score          int;
alter table applications add column if not exists interview_at   timestamptz;

-- 2. Private bucket for sensitive docs (W-9, WC, auto, HIC, COI) -------------
insert into storage.buckets (id, name, public)
values ('contractor-docs', 'contractor-docs', false)
on conflict (id) do nothing;

drop policy if exists "Applicants can upload contractor docs" on storage.objects;
create policy "Applicants can upload contractor docs"
  on storage.objects for insert to anon, authenticated
  with check (bucket_id = 'contractor-docs');

drop policy if exists "Admin can read contractor docs" on storage.objects;
create policy "Admin can read contractor docs"
  on storage.objects for select to authenticated
  using (bucket_id = 'contractor-docs'
         and lower(auth.jwt() ->> 'email') in ('nick@proservhomes.co', 'hello@proservhomes.co'));

-- 3. Interview settings (edit this row to change your lunch window) ---------
create table if not exists interview_settings (
  id            int primary key default 1 check (id = 1),
  start_time    time not null default '12:00',   -- first slot, Eastern time
  slot_minutes  int  not null default 15,
  slot_count    int  not null default 4,         -- 4 x 15 min = 1 hour
  weekdays      int[] not null default '{1,2,3,4,5}', -- 1=Mon … 5=Fri
  days_ahead    int  not null default 10
);
insert into interview_settings (id) values (1) on conflict (id) do nothing;
alter table interview_settings enable row level security;
drop policy if exists "Anyone can read interview settings" on interview_settings;
create policy "Anyone can read interview settings" on interview_settings for select using (true);

-- 4. Taken slots (times only, no applicant info) ----------------------------
create unique index if not exists applications_interview_at_unique
  on applications (interview_at) where interview_at is not null;

create or replace function taken_interview_slots()
returns setof timestamptz
language sql security definer set search_path = public as $$
  select interview_at from applications
  where interview_at is not null and interview_at > now();
$$;
grant execute on function taken_interview_slots() to anon, authenticated;

-- 5. Book (or move) an interview — validates the slot server-side -----------
create or replace function book_interview(p_app_id text, p_slot timestamptz)
returns text
language plpgsql security definer set search_path = public as $$
declare
  s interview_settings%rowtype;
  local_ts timestamp := p_slot at time zone 'America/New_York';
  mins int;
begin
  select * into s from interview_settings where id = 1;
  if not exists (select 1 from applications where id = p_app_id and status = 'pending') then
    return 'not_found';
  end if;
  if p_slot < now() + interval '2 hours' or p_slot > now() + (s.days_ahead || ' days')::interval then
    return 'out_of_range';
  end if;
  if not (extract(isodow from local_ts)::int = any (s.weekdays)) then
    return 'bad_day';
  end if;
  mins := extract(epoch from (local_ts::time - s.start_time))::int / 60;
  if mins < 0 or mins % s.slot_minutes <> 0 or mins >= s.slot_minutes * s.slot_count
     or extract(second from local_ts) <> 0 then
    return 'bad_time';
  end if;
  begin
    update applications set interview_at = p_slot where id = p_app_id;
  exception when unique_violation then
    return 'taken';
  end;
  return 'ok';
end;
$$;
grant execute on function book_interview(text, timestamptz) to anon, authenticated;

-- 6. Lock down applications: anyone can APPLY, only admin can READ/UPDATE ----
create or replace function is_proserv_admin()
returns boolean language sql stable as $$
  select lower(coalesce(auth.jwt() ->> 'email', '')) in ('nick@proservhomes.co', 'hello@proservhomes.co');
$$;

drop policy if exists "Service role can read/update applications" on applications;
drop policy if exists "Admin can read applications" on applications;
drop policy if exists "Admin can update applications" on applications;
create policy "Admin can read applications"   on applications for select to authenticated using (is_proserv_admin());
create policy "Admin can update applications" on applications for update to authenticated using (is_proserv_admin()) with check (is_proserv_admin());
-- (the existing "Anyone can submit an application" INSERT policy stays)

-- 7. Payout requests: contractors can still SUBMIT, only admin can see/manage --
drop policy if exists "contractors_read_own" on public.payout_requests;
drop policy if exists "Admin manages payout requests" on public.payout_requests;
create policy "Admin manages payout requests" on public.payout_requests
  for all to authenticated using (is_proserv_admin()) with check (is_proserv_admin());
-- ("contractors_insert_own" INSERT policy stays; edge functions use the service role and are unaffected)

-- 8. Territories: admin only ------------------------------------------------
drop policy if exists "Service role full access on territories" on territories;
drop policy if exists "Admin manages territories" on territories;
create policy "Admin manages territories" on territories
  for all to authenticated using (is_proserv_admin()) with check (is_proserv_admin());
