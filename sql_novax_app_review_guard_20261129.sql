-- 29 Nov 2026: copy of the live guard for the store-review account (it was only in the database).
-- Its parcels must never be put on the road to a real station.
CREATE OR REPLACE FUNCTION public.nv_app_review_stays_home()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
  raise exception 'App review parcels stay in the App Review city. Nothing is sent to a real station.'
    using errcode = 'P0001', hint = 'NOVAX_APP_REVIEW';
end $function$
;
drop trigger if exists nv_app_review_stays_home on public.parcels;
CREATE TRIGGER nv_app_review_stays_home BEFORE UPDATE OF status ON public.parcels FOR EACH ROW WHEN (((new.status = ANY (ARRAY['Parcel now in transit'::text, 'Return in transit'::text])) AND (lower(COALESCE((new.meta ->> 'pickupCity'::text), ''::text)) = 'app review'::text))) EXECUTE FUNCTION nv_app_review_stays_home();
