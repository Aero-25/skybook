-- Site Analytics: a fresh start for the new marketing, and per-platform ad results.
--
-- 1. Fresh start. Every visit and event recorded so far is MOVED into archive tables
--    (site_visits_archive, site_events_archive) and the live tables are emptied, for both
--    brands. Nothing is destroyed: the rows can be copied back if they are ever needed.
--    The time of the reset is stored per brand in the `analytics_since` setting, and the
--    dashboard never reaches back before it — so website bookings made before the reset
--    are not credited to the new campaigns either.
--
-- 2. Ad results. What each ad platform reports in its own dashboard (spend, impressions,
--    clicks, and for GetYourGuide the bookings made on GetYourGuide itself) is entered in
--    SkyBook per platform and period, so the Ad performance tab can show cost per visit,
--    cost per booking and return on ad spend next to what the visits did on the website.
--
-- Safe to re-run: the archive step only moves rows that are still in the live tables, so a
-- second run clears whatever was recorded since the first one and resets the date again.

-- ── Archive tables: same columns as the live tables, plus when they were archived ──
create table if not exists public.site_visits_archive (like public.site_visits including defaults);
alter table public.site_visits_archive add column if not exists archived_at timestamptz not null default now();
create table if not exists public.site_events_archive (like public.site_events including defaults);
alter table public.site_events_archive add column if not exists archived_at timestamptz not null default now();

alter table public.site_visits_archive enable row level security;
drop policy if exists "Service role full access" on public.site_visits_archive;
create policy "Service role full access"
  on public.site_visits_archive for all to service_role using (true) with check (true);
alter table public.site_events_archive enable row level security;
drop policy if exists "Service role full access" on public.site_events_archive;
create policy "Service role full access"
  on public.site_events_archive for all to service_role using (true) with check (true);

-- Moves one brand's (or, with null, every brand's) analytics into the archive and records the
-- new start date. Used by this migration and by the "Start fresh" button in Site Analytics.
create or replace function public.skybook_reset_site_analytics(p_brand text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_now timestamptz := now();
  v_visits integer := 0;
  v_events integer := 0;
  v_since jsonb;
  v_brand text;
begin
  with moved as (
    delete from public.site_visits where p_brand is null or brand_code = p_brand returning *
  )
  insert into public.site_visits_archive select moved.*, v_now from moved;
  get diagnostics v_visits = row_count;

  with moved as (
    delete from public.site_events where p_brand is null or brand_code = p_brand returning *
  )
  insert into public.site_events_archive select moved.*, v_now from moved;
  get diagnostics v_events = row_count;

  select coalesce(setting_value, '{}'::jsonb) into v_since
    from public.settings where setting_group = 'booking' and setting_key = 'analytics_since';
  v_since := coalesce(v_since, '{}'::jsonb);
  for v_brand in select unnest(case when p_brand is null then array['iventure', 'true-travel'] else array[p_brand] end) loop
    v_since := v_since || jsonb_build_object(v_brand, to_jsonb(v_now));
  end loop;

  insert into public.settings (setting_group, setting_key, setting_value, is_public)
  values ('booking', 'analytics_since', v_since, false)
  on conflict (setting_group, setting_key) do update
    set setting_value = excluded.setting_value, updated_at = timezone('utc', now());

  return jsonb_build_object('visits_archived', v_visits, 'events_archived', v_events, 'since', v_since);
end;
$$;

revoke all on function public.skybook_reset_site_analytics(text) from public, anon, authenticated;
grant execute on function public.skybook_reset_site_analytics(text) to service_role;

-- Clear both brands now.
select public.skybook_reset_site_analytics(null);

-- ── Ad results entered from each platform's own dashboard ──
create table if not exists public.marketing_ad_results (
  id uuid primary key default gen_random_uuid(),
  brand_code text not null default 'iventure',
  platform text not null,
  campaign text not null default '',
  period_start date not null,
  period_end date not null,
  spend numeric(12,2) not null default 0,
  impressions integer not null default 0,
  clicks integer not null default 0,
  -- Bookings and revenue the platform itself reports (GetYourGuide bookings are made on
  -- GetYourGuide, so they never reach the website tracker).
  platform_bookings integer not null default 0,
  platform_revenue numeric(12,2) not null default 0,
  notes text not null default '',
  created_by uuid,
  created_at timestamptz not null default now(),
  constraint marketing_ad_results_period check (period_end >= period_start)
);

create index if not exists marketing_ad_results_brand_period_idx
  on public.marketing_ad_results (brand_code, period_start, period_end);

alter table public.marketing_ad_results enable row level security;
drop policy if exists "Service role full access" on public.marketing_ad_results;
create policy "Service role full access"
  on public.marketing_ad_results for all to service_role using (true) with check (true);
