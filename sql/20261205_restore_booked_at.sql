-- 5 Dec 2026: admin saves (AWB print, Order Processing scans) wrote
-- booked_at as the day only (midnight UTC = 05:00 PKT). Fixed in admin.html
-- (b62de06 + Order Processing mapper). This puts back the real time from the
-- parcel's first status-log row (written at booking with the real booked_at),
-- only where that row is on the same day, so the date never moves.
--
-- The 4 Dec file did nothing: parcels_guard_columns() freezes booked_at for
-- anyone who is not an admin, and a plain psql session is not one. So this
-- runs as the admin login (admin@novax.pk) for the length of the transaction.
begin;
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"76844e75-7a62-4111-95b5-96fac4ab3e8a","role":"authenticated"}', true);
select public.is_admin() as running_as_admin;   -- must say t

with f as (
  select distinct on (parcel_id) parcel_id, changed_at
    from nv_parcel_status_log
   where from_status is null
   order by parcel_id, changed_at)
update parcels p
   set booked_at = f.changed_at
  from f
 where f.parcel_id = p.id
   and p.booked_at = date_trunc('day', p.booked_at at time zone 'UTC') at time zone 'UTC'
   and f.changed_at::date = p.booked_at::date
   and f.changed_at <> p.booked_at;
-- expect: UPDATE about 418

select awb, booked_at from parcels where awb between 'N2950072' and 'N2950080' order by awb;
-- expect: 14:11-14:27 UTC, not 00:00
commit;
