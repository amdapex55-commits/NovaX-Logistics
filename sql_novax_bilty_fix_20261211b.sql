-- NovaX bilty fixes after the hard audit (11 Dec 2026, second file)
--   1. The office "transit" / "Return in transit" path no longer upserts: an
--      INSERT ... ON CONFLICT fired the number trigger even when the day's row
--      existed, so every 2nd+ parcel of a day burned a bilty number (a gap).
--   2. A parcel that once went out forward and is now marked "Return in
--      transit" by the office gets a return bilty (it was skipped before).
--   3. Office parcels are not added to a day's bilty that has started
--      arriving; the next one is started (KAR-LAH-1211-HO-2), like riders.
--   4. Join takes the parcel locks before the bilty lock (no deadlock with a send).
-- Rollback: sql_novax_bilty_fix_20261211b_rollback.sql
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
  if coalesce(new.meta->>'transitBatch','') <> '' and exists (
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
  update public.nv_transit_batches x
     set awbs = array(select y from unnest(x.awbs) y where y <> upper(new.awb)), updated_at = now(),
         status = case when cardinality(array(select y from unnest(x.awbs) y where y <> upper(new.awb))) = 0 then 'Emptied' else x.status end
   where x.id <> b.id and x.status = 'Sent' and upper(new.awb) = any(x.awbs) and not (upper(new.awb) = any(x.received_awbs));
  new.meta := coalesce(new.meta,'{}'::jsonb) || jsonb_build_object('transitBatch', b.code, 'transitRef', 'Head office dispatch', 'biltyNo', b.bilty_no);
  return new;
end $function$;
CREATE OR REPLACE FUNCTION public.nv_bilty_merge_core(p_from bigint, p_into bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare f public.nv_transit_batches; t public.nv_transit_batches;
begin
  if p_from is null or p_into is null or p_from = p_into then raise exception 'Choose two different bilties.'; end if;
  -- parcels first, then the bilty lock: the same order as every send, so a join and a send never deadlock
  perform 1 from public.parcels q
   where upper(q.awb) = any(array(select y from public.nv_transit_batches x, unnest(x.awbs) y where x.bilty_no in (p_from, p_into)))
   order by q.id for update;
  perform pg_advisory_xact_lock(hashtextextended('novax-bilty', 0));
  select * into f from public.nv_transit_batches x where x.bilty_no = p_from for update;
  if not found then raise exception 'Bilty #% was not found.', p_from; end if;
  select * into t from public.nv_transit_batches x where x.bilty_no = p_into for update;
  if not found then raise exception 'Bilty #% was not found.', p_into; end if;
  if lower(f.from_city) <> lower(t.from_city) or lower(f.to_city) <> lower(t.to_city) or f.kind <> t.kind then
    raise exception 'Bilty #% (% to %) and #% (% to %) are different routes.', p_from, f.from_city, f.to_city, p_into, t.from_city, t.to_city;
  end if;
  if f.status <> 'Sent' or t.status <> 'Sent' or cardinality(f.received_awbs) > 0 or cardinality(t.received_awbs) > 0 then
    raise exception 'One of these bilties has started arriving. Only bilties with nothing received can be joined.';
  end if;
  update public.nv_transit_batches x set awbs = (select array_agg(distinct y order by y) from unnest(x.awbs || f.awbs) y),
         reference = case when btrim(x.reference) in ('', 'Head office dispatch') then f.reference else x.reference end,
         sent_at = least(x.sent_at, f.sent_at), updated_at = now()
   where x.id = t.id;
  update public.parcels q set meta = q.meta || jsonb_build_object('transitBatch', t.code, 'biltyNo', t.bilty_no)
   where upper(q.awb) = any(f.awbs) and q.meta->>'transitBatch' = f.code;
  -- kept, never deleted: #from stays in the list as "joined into #into"
  update public.nv_transit_batches x set awbs = '{}', status = 'Joined', joined_into = t.bilty_no, updated_at = now() where x.id = f.id;
  return jsonb_build_object('bilty_no', t.bilty_no, 'merged', p_from, 'total', (select cardinality(x.awbs) from public.nv_transit_batches x where x.id = t.id));
end $function$;
revoke all on function public.nv_bilty_merge_core(bigint, bigint) from public, anon, authenticated;
select 'counter ' || (select last_no from public.nv_bilty_counter) || ', gaps: ' ||
       coalesce((select string_agg('#' || g, ', ') from generate_series(1, (select last_no from public.nv_bilty_counter)) g
                 where not exists (select 1 from public.nv_transit_batches x where x.bilty_no = g)), 'none') as check_numbers;
commit;
