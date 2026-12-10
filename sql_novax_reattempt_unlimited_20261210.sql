-- 10 Dec 2026: Aisha: end the one-reattempt rule (3 Oct 2026).
-- A rider can mark Reattempt again and take a Reattempt parcel out for
-- delivery again. The 3-times-out limit in rider_station_action stays.
begin;
drop trigger if exists trg_nv_one_reattempt on public.parcels;
drop function if exists public.nv_one_reattempt();
-- check: must return 0 rows
select tgname from pg_trigger where tgname = 'trg_nv_one_reattempt';
commit;
