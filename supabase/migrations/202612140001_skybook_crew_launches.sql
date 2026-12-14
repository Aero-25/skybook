-- 202612140001_skybook_crew_launches.sql
-- Launches booked on the Guides & skippers report. Some guides run their own launch (a small boat);
-- a launch counts as a skipper trip for that person on that day's AM or PM trip, shared with any
-- booking they skippered on the same trip. A launch is not tied to a booking. One launch per person,
-- day and trip. Safe to run more than once.

create table if not exists public.crew_launches (
  id uuid primary key default gen_random_uuid(),
  person_name text not null check (char_length(btrim(person_name)) between 1 and 80),
  trip_date date not null,
  trip_slot text not null check (trip_slot in ('am','pm')),
  note text not null default '' check (char_length(note) <= 500),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default timezone('utc', now())
);

create unique index if not exists crew_launches_person_trip_unique
  on public.crew_launches (lower(btrim(person_name)), trip_date, trip_slot);

create index if not exists crew_launches_trip_date_idx
  on public.crew_launches (trip_date desc);

comment on table public.crew_launches is
  'Launches booked on the SkyBook Guides report. Each counts as one skipper trip for person_name on trip_date (AM or PM).';

alter table public.crew_launches enable row level security;

drop policy if exists "admins manage crew launches" on public.crew_launches;
create policy "admins manage crew launches" on public.crew_launches
  for all using (public.is_booking_admin()) with check (public.is_booking_admin());
