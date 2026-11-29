-- Security hardening (2026-11-29). Safe to run more than once.
--
-- SkyBook's own server (the booking-api Edge Function) uses the service-role key, which bypasses
-- row-level security, so none of this changes what the console can do. It closes direct access
-- through the public (anon) key and through a signed-in staff member's own token.

-- 1. booking_admin_overview ran as its owner and was readable with the public key, exposing every
--    booking's guest name, email, phone and total. Make it obey the caller's permissions and take
--    it away from the public roles.
alter view if exists public.booking_admin_overview set (security_invoker = true);
revoke all on public.booking_admin_overview from anon, authenticated;

-- 2. coupon_redemptions was the only table without row-level security. With no policy, only the
--    service role (booking-api) can read or write it.
alter table if exists public.coupon_redemptions enable row level security;

-- 3. reserve_invoice_number is SECURITY DEFINER and was callable by anyone, letting them burn
--    invoice numbers. Only booking-api (service role) needs it.
do $$
declare fn record;
begin
  for fn in
    select p.oid::regprocedure as signature
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'reserve_invoice_number'
  loop
    execute format('revoke execute on function %s from public, anon, authenticated', fn.signature);
  end loop;
end $$;

-- 4. app_users: the old policy let every active staff role (including booking agents) write any
--    row — their own role included — and, because is_booking_admin() reads app_users, it also
--    recursed and broke every direct query. Staff may now read only their own row; all changes go
--    through booking-api, which checks who may change whom.
drop policy if exists "admins manage app users" on public.app_users;
drop policy if exists "staff read own app user" on public.app_users;
create policy "staff read own app user" on public.app_users
  for select to authenticated
  using (id = auth.uid());
revoke insert, update, delete on public.app_users from anon, authenticated;

-- 5. A webhook delivered twice (Stripe retries, two arriving at once) must not settle a payment
--    twice. Added only when existing data has no such duplicates, so this never fails a deploy;
--    if it is skipped, a notice says so and the duplicates should be reviewed by hand.
do $$
begin
  if not exists (
    select 1 from public.payment_transactions
    where transaction_reference is not null
    group by payment_id, provider, transaction_reference, status
    having count(*) > 1
  ) then
    create unique index if not exists payment_transactions_unique_delivery
      on public.payment_transactions (payment_id, provider, transaction_reference, status)
      where transaction_reference is not null;
  else
    raise notice 'payment_transactions has duplicate deliveries; unique index not created. Review them, then re-run this migration.';
  end if;
end $$;
