-- 4 Dec 2026: an admin AWB print at 19:58 PKT reset booked_at of Thriv's
-- 8 parcels (N2950072-N2950079) to 2026-12-04 00:00 UTC, so they sank in
-- admin View All. Put back the real booking time (status_since, which still
-- holds the moment each was booked). Touches only rows still at midnight.
begin;
update parcels
   set booked_at = status_since
 where awb between 'N2950072' and 'N2950079'
   and booked_at = '2026-12-04 00:00:00+00'
   and status_since::date = '2026-12-04';
-- expect: UPDATE 8
select awb, booked_at from parcels where awb between 'N2950072' and 'N2950080' order by awb;
commit;
