-- NovaX bilty fixes, third file (11 Dec 2026, after the rider audit)
--   1. A parcel the office sends again also leaves a bilty that has PARTLY
--      arrived (before: only a bilty with nothing arrived), so it is never
--      waiting in two bilties at once.
--   2. The 24 returns on their way back to Lahore that never got a return
--      bilty (the office path skipped any parcel that once went out forward;
--      fixed in file b for new ones) are filed into return bilties, one per
--      route and month, so Lahore receives them by number:
--        9 Dec Karachi -> Lahore (10); Oct Karachi (10), Rawalpindi (3),
--        Islamabad (1). The Oct ones have been "Return in transit" for two
--        months: the office should check whether they are already in Lahore.
--   3. A parcel sent again by the office after it came back (its old bilty
--      tag still on it) gets a new bilty instead of staying in the old one.
--   Statuses do not change; only the bilty records and each parcel's bilty tag.
-- Rollback: sql_novax_bilty_fix_20261211c_rollback.sql (function only; the new
-- bilties keep their numbers, which is how the numbering works).
begin;
set local lock_timeout = '10s';
CREATE OR REPLACE FUNCTION public.nv_auto_transit_batch()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_from text; v_to text; v_code text; v_base text; v_kind text; v_hub text; b public.nv_transit_batches; n int := 1;
begin
  if new.status not in ('Parcel now in transit','Return in transit') or old.status is not distinct from new.status then return new; end if;
  -- 11 Dec 2026: admin_bilty_send files the parcels in the chosen bilty itself
  if coalesce(current_setting('novax.bilty', true), '') <> '' then return new; end if;
  v_kind := case when new.status = 'Return in transit' then 'return' else 'forward' end;
  -- already filed (a rider send tags it in the same update): skip only when that bilty is the same kind
  -- and still waiting for this parcel. A return of a parcel that once went out forward gets its own return bilty.
  -- (11 Dec, audit c) and only when the tag was put on in THIS update (a rider send). A stale tag
  -- from an earlier trip (the parcel came back and the office sends it again) gets a new bilty.
  if coalesce(new.meta->>'transitBatch','') <> ''
     and (new.meta->>'transitBatch' is distinct from old.meta->>'transitBatch' or coalesce(current_setting('novax.rider_write', true), '') = '1')
     and exists (
       select 1 from public.nv_transit_batches x where x.code = new.meta->>'transitBatch' and x.kind = v_kind
          and upper(new.awb) = any(x.awbs) and not (upper(new.awb) = any(x.received_awbs))) then
    return new;
  end if;
  v_from := case when v_kind = 'return' then lower(btrim(coalesce(new.city,''))) else lower(coalesce(nullif(btrim(new.meta->>'pickupCity'),''),'karachi')) end;
  v_to   := case when v_kind = 'return' then lower(coalesce(nullif(btrim(new.meta->>'pickupCity'),''),'karachi')) else lower(btrim(coalesce(new.city,''))) end;
  if v_from = '' or v_to = '' or v_from = v_to then return new; end if;
  -- 27 Oct 2026: forward legs travel to the hub first (one Karachi sack to
  -- Lahore); the hub rider receives them and sends each city its own batch.
  if v_kind = 'forward' then
    v_hub := public.nv_hub_city(v_from, v_to);
    if v_hub is not null and v_hub <> v_to then
      v_to := v_hub;
      new.meta := coalesce(new.meta,'{}'::jsonb) || jsonb_build_object('hub', initcap(v_hub));
    end if;
  end if;
  v_base := upper(left(regexp_replace(v_from,'[^a-z]','','g'),3)) || '-' || upper(left(regexp_replace(v_to,'[^a-z]','','g'),3)) || '-' ||
            to_char(now() at time zone 'Asia/Karachi','MMDD') || '-HO' || case when v_kind = 'return' then 'R' else '' end;
  -- 11 Dec 2026: no upsert. An INSERT ... ON CONFLICT runs the number trigger even when the row
  -- already exists, which would burn a bilty number (a gap). Under the bilty lock: add to today's
  -- office bilty while nothing in it has arrived; otherwise start the next one (-2, -3 ...).
  perform pg_advisory_xact_lock(hashtextextended('novax-bilty', 0));
  v_code := v_base;
  loop
    select * into b from public.nv_transit_batches x where x.code = v_code for update;
    exit when not found;
    if b.status = 'Sent' and cardinality(b.received_awbs) = 0 then exit; end if;
    n := n + 1; v_code := v_base || '-' || n;
  end loop;
  if b.id is not null and b.code = v_code then
    update public.nv_transit_batches x set awbs = (select array_agg(distinct y order by y) from unnest(x.awbs || array[upper(new.awb)]) y), updated_at = now()
     where x.id = b.id returning * into b;
  else
    insert into public.nv_transit_batches (code, kind, from_city, to_city, rider_id, reference, awbs)
    values (v_code, v_kind, initcap(v_from), initcap(v_to), null, 'Head office dispatch', array[upper(new.awb)])
    returning * into b;
  end if;
  -- a parcel sits in one open bilty only
  -- (11 Dec, audit c) also out of a bilty that has partly arrived, then its status is worked out again
  update public.nv_transit_batches x
     set awbs = array(select y from unnest(x.awbs) y where y <> upper(new.awb)), updated_at = now()
   where x.id <> b.id and x.status in ('Sent','Partly received') and upper(new.awb) = any(x.awbs) and not (upper(new.awb) = any(x.received_awbs));
  update public.nv_transit_batches x
     set status = case when cardinality(x.awbs) = 0 then 'Emptied'
                       when cardinality(x.received_awbs) = 0 then 'Sent'
                       when (select count(*) from unnest(x.awbs) y where y <> all(x.received_awbs)) = 0 then 'Received'
                       else 'Partly received' end
   where x.id <> b.id and x.status in ('Sent','Partly received') and x.updated_at = now() and not (upper(new.awb) = any(x.awbs));
  new.meta := coalesce(new.meta,'{}'::jsonb) || jsonb_build_object('transitBatch', b.code, 'transitRef', 'Head office dispatch', 'biltyNo', b.bilty_no);
  return new;
end $function$;

do $$
declare g record; b public.nv_transit_batches; n int := 0;
begin
  for g in
    select public.nv_parcel_dest(q) f, to_char(q.updated_at at time zone 'Asia/Karachi', 'YYYY-MM') m,
           array_agg(upper(q.awb) order by q.awb) a
      from public.parcels q
     where q.status = 'Return in transit' and public.nv_parcel_origin(q) = 'lahore'
       and not exists (select 1 from public.nv_transit_batches x where x.kind = 'return' and x.status in ('Sent','Partly received')
                         and upper(q.awb) = any(x.awbs) and not (upper(q.awb) = any(x.received_awbs)))
     group by 1, 2 order by 2, 1
  loop
    b := public.nv_bilty_pick(g.f, 'lahore', 'return', null, null,
           case when g.m < '2026-12' then 'Old returns (' || g.m || '), office to check' else '' end, 'Office (11 Dec cleanup)', g.a);
    update public.parcels q set meta = coalesce(q.meta,'{}') || jsonb_build_object('transitBatch', b.code, 'transitRef', b.reference, 'biltyNo', b.bilty_no)
     where upper(q.awb) = any(g.a);
    n := n + cardinality(g.a);
    raise notice 'Bilty #% %: % returns (%)', b.bilty_no, b.code, cardinality(g.a), g.m;
  end loop;
  raise notice '% returns filed', n;
end $$;

select 'counter ' || (select last_no from public.nv_bilty_counter) || ', gaps: ' ||
       coalesce((select string_agg('#' || g, ', ') from generate_series(1, (select last_no from public.nv_bilty_counter)) g
                 where not exists (select 1 from public.nv_transit_batches x where x.bilty_no = g)), 'none') as check_numbers;
commit;
