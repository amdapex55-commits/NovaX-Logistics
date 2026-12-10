-- NovaX bilty numbers + Lahore hub for every pickup city (11 Dec 2026)
--
-- What this does
--   1. Every inter-city sack gets a running BILTY NUMBER (#1, #2, ...). The
--      open sacks on the way today are numbered first, oldest = #1.
--   2. Faisalabad, Multan, Sahiwal, Islamabad, Rawalpindi (every city except
--      Karachi and Lahore) send other cities' parcels to the LAHORE HUB first.
--      Islamabad <-> Rawalpindi stays direct. Karachi's routes do not change.
--   3. Riders and admin either start a new bilty (number comes by itself) or
--      add parcels to a bilty from the same city to the same city that has
--      not started arriving yet (within 3 days).
--   4. A destination rider can no longer "receive" a parcel that is still on
--      its way to / sitting at the Lahore hub.
--   5. Admin: admin_bilty_preview / admin_bilty_send / admin_bilty_receive /
--      admin_bilty_merge. Old sack tables are untouched.
--   7. ONE running number everywhere (#1, #2, ... no gaps, no jumps): a locked
--      one-row counter, numbers given only by the database, never changed,
--      bilties never deleted (Joined / Emptied keep their number).
--   6. Joins Karachi -> Lahore bilties KAR-LAH-1209-HO (2) and KAR-LAH-1210-HO
--      (24) into one, as Aisha said they travel together, if neither has
--      started arriving.
-- Rollback: sql_novax_bilty_numbers_20261211_rollback.sql
begin;
set local lock_timeout = '10s';
set local statement_timeout = '120s';

-- 1. bilty numbers: ONE running number for the whole country, no gaps -------
-- A one-row counter, not a sequence: a sequence skips numbers when a send
-- fails or rolls back; this row rolls back with it, and its row lock makes
-- two cities sending at the same second take 16 and 17, never 16 twice.
-- Nobody chooses a number: the insert trigger always gives the next one, and
-- a number can never be changed. A bilty is never deleted (joined = 'Joined',
-- emptied = 'Emptied'), so after #22 comes #23 and #1..#latest all exist.
alter table public.nv_transit_batches add column if not exists bilty_no bigint;
alter table public.nv_transit_batches add column if not exists sent_by text not null default '';
alter table public.nv_transit_batches add column if not exists updated_at timestamptz;
alter table public.nv_transit_batches add column if not exists joined_into bigint;
with o as (select b.id, row_number() over (order by b.sent_at, b.code) n
             from public.nv_transit_batches b where b.status <> 'Received' and b.bilty_no is null)
update public.nv_transit_batches b set bilty_no = o.n from o where o.id = b.id;
create table if not exists public.nv_bilty_counter (id int primary key default 1 check (id = 1), last_no bigint not null check (last_no >= 0));
insert into public.nv_bilty_counter (id, last_no) values (1, coalesce((select max(bilty_no) from public.nv_transit_batches), 0)) on conflict (id) do nothing;
alter table public.nv_bilty_counter enable row level security;
revoke all on public.nv_bilty_counter from public, anon, authenticated;
create unique index if not exists nv_transit_batches_bilty_no_key on public.nv_transit_batches (bilty_no) where bilty_no is not null;
create index if not exists nv_transit_batches_from_idx on public.nv_transit_batches (lower(from_city), status);

create or replace function public.nv_bilty_number_guard()
 returns trigger language plpgsql security definer set search_path to '' as $$
begin
  if tg_op = 'INSERT' then
    update public.nv_bilty_counter c set last_no = c.last_no + 1 where c.id = 1 returning c.last_no into new.bilty_no;
    if new.bilty_no is null then raise exception 'Bilty counter is missing.'; end if;
  elsif new.bilty_no is distinct from old.bilty_no then
    raise exception 'A bilty number never changes (#% stays #%).', old.bilty_no, old.bilty_no;
  end if;
  return new;
end $$;
revoke all on function public.nv_bilty_number_guard() from public, anon, authenticated;
drop trigger if exists nv_bilty_number_guard_trg on public.nv_transit_batches;
create trigger nv_bilty_number_guard_trg before insert or update of bilty_no on public.nv_transit_batches
  for each row execute function public.nv_bilty_number_guard();

-- a bilty is never deleted: its number must stay in the list
create or replace function public.nv_bilty_no_delete()
 returns trigger language plpgsql set search_path to '' as $$
begin
  if old.bilty_no is not null then raise exception 'Bilty #% cannot be deleted; join it or empty it instead.', old.bilty_no; end if;
  return old;
end $$;
revoke all on function public.nv_bilty_no_delete() from public, anon, authenticated;
drop trigger if exists nv_bilty_no_delete_trg on public.nv_transit_batches;
create trigger nv_bilty_no_delete_trg before delete on public.nv_transit_batches for each row execute function public.nv_bilty_no_delete();

-- one admin bilty send per key (a double tap returns the first answer)
create table if not exists public.nv_bilty_keys (key text primary key, result jsonb not null, at timestamptz not null default now());
alter table public.nv_bilty_keys enable row level security;
revoke all on public.nv_bilty_keys from public, anon, authenticated;

-- 2. routes: everything goes through Lahore except Karachi's direct lines ---
create or replace function public.nv_hub_city(p_from text, p_to text)
 returns text language sql immutable set search_path to '' as $$
  select case
    when f = '' or t = '' or f = t then null
    when f = 'karachi' then case when t in ('lahore','islamabad','rawalpindi') then null else 'lahore' end
    when f = 'lahore' or t = 'lahore' then null
    when f in ('islamabad','rawalpindi') and t in ('islamabad','rawalpindi') then null
    else 'lahore' end
  from (select lower(btrim(coalesce(p_from,''))) f, lower(btrim(coalesce(p_to,''))) t) x
$$;

-- the next stop from where the parcel is now: the hub, or the city itself
create or replace function public.nv_bilty_leg(p_from text, p_to text)
 returns text language sql immutable set search_path to '' as $$
  select case when h is null or h = f or h = t then t else h end
  from (select lower(btrim(coalesce(p_from,''))) f, lower(btrim(coalesce(p_to,''))) t, public.nv_hub_city(p_from, p_to) h) x
$$;

-- 3. start a bilty or add to an open one; takes the parcels out of any other
--    bilty that has not received them yet (a parcel is in one open bilty only)
create or replace function public.nv_bilty_pick(p_from text, p_to text, p_kind text, p_no bigint, p_rider uuid,
                                                p_ref text, p_by text, p_awbs text[])
 returns public.nv_transit_batches language plpgsql security definer set search_path to '' as $$
declare b public.nv_transit_batches; a text[]; f text := lower(btrim(coalesce(p_from,''))); t text := lower(btrim(coalesce(p_to,'')));
        v_ref text := btrim(coalesce(p_ref,'')); touched uuid[];
begin
  if f = '' or t = '' or f = t then raise exception 'A bilty needs two different cities.'; end if;
  if p_kind not in ('forward','return') then raise exception 'Unknown bilty kind.'; end if;
  if length(v_ref) > 80 then raise exception 'Bus slip number is too long.'; end if;
  select array_agg(distinct upper(btrim(x)) order by upper(btrim(x))) into a from unnest(p_awbs) x where btrim(coalesce(x,'')) <> '';
  if a is null then raise exception 'No AWB given.'; end if;
  perform pg_advisory_xact_lock(hashtextextended('novax-bilty', 0));
  if p_no is not null then
    select * into b from public.nv_transit_batches x where x.bilty_no = p_no for update;
    if not found then raise exception 'Bilty #% was not found.', p_no; end if;
    if lower(b.from_city) <> f or lower(b.to_city) <> t or b.kind <> p_kind then
      raise exception 'Bilty #% goes % to %, not % to %. Start a new bilty.', p_no, b.from_city, b.to_city, initcap(f), initcap(t);
    end if;
    if b.status = 'Joined' then raise exception 'Bilty #% was joined into #%. Use #%.', p_no, b.joined_into, b.joined_into; end if;
    if b.status <> 'Sent' or cardinality(b.received_awbs) > 0 then
      raise exception 'Bilty #% has started arriving in % (or is closed). Start a new bilty.', p_no, b.to_city;
    end if;
    if b.sent_at < now() - interval '3 days' then raise exception 'Bilty #% is more than 3 days old. Start a new bilty.', p_no; end if;
    update public.nv_transit_batches x
       set awbs = (select array_agg(distinct y order by y) from unnest(x.awbs || a) y),
           reference = case when btrim(x.reference) in ('', 'Head office dispatch') and v_ref <> '' then v_ref else x.reference end,
           updated_at = now()
     where x.id = b.id returning * into b;
  else
    -- the number comes from the insert trigger (the next one, always)
    insert into public.nv_transit_batches (code, kind, from_city, to_city, rider_id, reference, awbs, sent_by)
    values ('NEW-' || gen_random_uuid(), p_kind, initcap(f), initcap(t), p_rider, v_ref, a, left(btrim(coalesce(p_by,'')), 80))
    returning * into b;
    update public.nv_transit_batches x
       set code = upper(left(regexp_replace(f,'[^a-z]','','g'),3)) || '-' || upper(left(regexp_replace(t,'[^a-z]','','g'),3)) || '-' ||
                  to_char(now() at time zone 'Asia/Karachi','MMDD') || '-B' || b.bilty_no || case when p_kind = 'return' then 'R' else '' end
     where x.id = b.id returning * into b;
  end if;
  -- out of every other bilty that has not received them
  with u as (
    update public.nv_transit_batches x
       set awbs = array(select y from unnest(x.awbs) y where y <> all(a) or y = any(x.received_awbs)), updated_at = now()
     where x.id <> b.id and x.status <> 'Received' and x.awbs && a
       and exists (select 1 from unnest(x.awbs) y where y = any(a) and y <> all(x.received_awbs))
    returning x.id)
  select array_agg(u.id) into touched from u;
  if touched is not null then
    update public.nv_transit_batches x
       set status = case when cardinality(x.awbs) = 0 then 'Emptied'
                         when cardinality(x.received_awbs) = 0 then 'Sent'
                         when (select count(*) from unnest(x.awbs) y where y <> all(x.received_awbs)) = 0 then 'Received'
                         else 'Partly received' end
     where x.id = any(touched);
  end if;
  return b;
end $$;

-- 4. admin: what would these parcels' bilty look like? (read only)
create or replace function public.admin_bilty_preview(p_awbs text[])
 returns jsonb language plpgsql stable security definer set search_path to 'public' as $$
declare a text[]; out jsonb; v_routes int;
begin
  if not public.can_process_orders() then raise exception 'You do not have order processing access.'; end if;
  select array_agg(distinct upper(btrim(x))) into a from unnest(coalesce(p_awbs,'{}')) x where btrim(coalesce(x,'')) <> '';
  if a is null then raise exception 'No AWBs were provided.'; end if;
  if cardinality(a) > 500 then raise exception 'A bilty can hold 500 parcels at most.'; end if;
  with x as (
    select upper(p.awb) awb, p.status, public.nv_parcel_dest(p) d,
           case when p.status = 'Parcel now in transit' and nullif(p.meta->>'atHub','') is not null then lower(p.meta->>'atHub')
                else public.nv_parcel_origin(p) end f
      from public.parcels p where upper(p.awb) = any(a)),
  y as (select x.*, public.nv_bilty_leg(x.f, x.d) leg,
               x.status in ('Ready for return','Return in transit','Return received at origin','Return out for delivery','Return to shipper') is_return
          from x),
  r as (select y.f, y.leg, count(*) n, jsonb_agg(y.awb order by y.awb) awbs
          from y where not y.is_return and y.f <> y.d group by y.f, y.leg)
  select jsonb_build_object(
    'missing', to_jsonb(array(select z from unnest(a) z where z not in (select y.awb from y))),
    'returns', to_jsonb(array(select y.awb from y where y.is_return)),
    'same_city', to_jsonb(array(select y.awb from y where not y.is_return and y.f = y.d)),
    'unusual', coalesce((select jsonb_agg(jsonb_build_object('awb', y.awb, 'status', y.status)) from y
                          where not y.is_return and y.status not in ('New booked','Collected by rider','Arrived at warehouse','Parcel now in transit')), '[]'),
    'routes', coalesce((select jsonb_agg(jsonb_build_object('from', initcap(r.f), 'to', initcap(r.leg), 'count', r.n, 'awbs', r.awbs,
                 'cities', (select jsonb_object_agg(initcap(c.d), c.n) from (select y.d, count(*) n from y where y.f = r.f and y.leg = r.leg and not y.is_return group by y.d) c))
                 order by r.n desc) from r), '[]'),
    'open', coalesce((select jsonb_agg(jsonb_build_object('bilty_no', b.bilty_no, 'code', b.code, 'count', cardinality(b.awbs),
                 'sent_at', b.sent_at, 'reference', b.reference, 'sent_by', b.sent_by) order by b.bilty_no desc)
               from public.nv_transit_batches b, (select r.f, r.leg from r) one
              where (select count(*) from r) = 1 and b.kind = 'forward' and lower(b.from_city) = one.f and lower(b.to_city) = one.leg
                and b.status = 'Sent' and cardinality(b.received_awbs) = 0 and cardinality(b.awbs) > 0 and b.sent_at > now() - interval '3 days' and b.bilty_no is not null), '[]')
  ) into out;
  return out;
end $$;

-- 5. admin: send parcels in a bilty (new number, or add to an open one)
create or replace function public.admin_bilty_send(p_awbs text[], p_bilty_no bigint default null, p_reference text default '', p_key text default null)
 returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare a text[]; bad text; v_from text; v_leg text; b public.nv_transit_batches; v_email text; v_by text; move text[];
        p public.parcels; m jsonb; d text; res jsonb; v_stamp text := to_char(now(), 'YYYY-MM-DD HH24:MI:SS');
begin
  if not public.can_process_orders() then raise exception 'You do not have order processing access.'; end if;
  if p_key is null or length(p_key) < 16 or length(p_key) > 200 or p_key ~ '[[:cntrl:]]' then raise exception 'Reference is invalid.'; end if;
  perform pg_advisory_xact_lock(hashtextextended('novax-bilty-key:' || p_key, 0));
  select k.result into res from public.nv_bilty_keys k where k.key = p_key;
  if found then return res; end if;
  select array_agg(distinct upper(btrim(x)) order by upper(btrim(x))) into a from unnest(coalesce(p_awbs,'{}')) x where btrim(coalesce(x,'')) <> '';
  if a is null then raise exception 'No AWBs were provided.'; end if;
  if cardinality(a) > 500 then raise exception 'A bilty can hold 500 parcels at most.'; end if;
  perform 1 from public.parcels lk where upper(lk.awb) = any(a) order by lk.id for update;
  select string_agg(z, ', ') into bad from unnest(a) z where not exists (select 1 from public.parcels q where upper(q.awb) = z);
  if bad is not null then raise exception 'These AWB(s) were not found: %', bad; end if;
  select string_agg(upper(q.awb), ', ') into bad from public.parcels q where upper(q.awb) = any(a)
     and q.status in ('Ready for return','Return in transit','Return received at origin','Return out for delivery','Return to shipper');
  if bad is not null then raise exception 'Returns do not go in a bilty from here: %. Use "Return in transit".', bad; end if;
  with x as (select upper(q.awb) awb, public.nv_parcel_dest(q) d,
                    case when q.status = 'Parcel now in transit' and nullif(q.meta->>'atHub','') is not null then lower(q.meta->>'atHub')
                         else public.nv_parcel_origin(q) end f
               from public.parcels q where upper(q.awb) = any(a))
  select string_agg(x.awb || ' (' || initcap(x.d) || ')', ', ') into bad from x where x.f = x.d;
  if bad is not null then raise exception 'Already in their own city, nothing to send: %', bad; end if;
  with x as (select case when q.status = 'Parcel now in transit' and nullif(q.meta->>'atHub','') is not null then lower(q.meta->>'atHub')
                         else public.nv_parcel_origin(q) end f, public.nv_parcel_dest(q) d
               from public.parcels q where upper(q.awb) = any(a)),
       r as (select x.f, public.nv_bilty_leg(x.f, x.d) leg, count(*) n from x group by 1, 2)
  select case when count(*) = 1 then null else string_agg(initcap(r.f) || ' to ' || initcap(r.leg) || ' (' || r.n || ')', ', ') end,
         min(r.f), min(r.leg) into bad, v_from, v_leg from r;
  if bad is not null then raise exception 'These parcels go on different routes: %. Send one bilty per route.', bad; end if;

  v_email := coalesce(auth.jwt() ->> 'email', (select pr.email from public.profiles pr where pr.id = auth.uid()), '');
  v_by := coalesce((select su.name from public.staff_users su where lower(su.email) = lower(v_email) limit 1), nullif(v_email, ''), 'Office');
  b := public.nv_bilty_pick(v_from, v_leg, 'forward', p_bilty_no, null, p_reference, v_by, a);
  perform set_config('novax.bilty', b.code, true);
  select array_agg(upper(q.awb)) into move from public.parcels q where upper(q.awb) = any(a) and q.status <> 'Parcel now in transit';
  if move is not null then perform public.admin_processing_update_status(move, 'Parcel now in transit', null); end if;
  for p in select * from public.parcels q where upper(q.awb) = any(a) loop
    d := public.nv_parcel_dest(p);
    m := coalesce(p.meta, '{}') || jsonb_build_object('transitBatch', b.code, 'transitRef', b.reference, 'biltyNo', b.bilty_no);
    if nullif(p.meta->>'atHub','') is not null then
      m := (m - 'atHub' - 'hub') || jsonb_build_object('viaHub', p.meta->>'atHub', 'hubForwardedAt', now());
    elsif lower(b.to_city) <> d then m := m || jsonb_build_object('hub', b.to_city);
    else m := m - 'hub';
    end if;
    if move is null or not (upper(p.awb) = any(move)) then
      m := m || jsonb_build_object('processHistory', (case when jsonb_typeof(m->'processHistory') = 'array' then m->'processHistory' else '[]'::jsonb end)
             || jsonb_build_object('status', 'Parcel now in transit', 'branch', b.from_city || ' to ' || b.to_city, 'time', to_char(now(), 'HH24:MI'),
                                   'processor', v_by, 'processorEmail', nullif(v_email, ''), 'processorId', auth.uid(), 'at', v_stamp,
                                   'note', 'Bilty #' || b.bilty_no));
    end if;
    update public.parcels q set meta = m, updated_at = now() where q.id = p.id;
  end loop;
  perform set_config('novax.bilty', '', true);
  select * into b from public.nv_transit_batches x where x.id = b.id;
  res := jsonb_build_object('bilty_no', b.bilty_no, 'code', b.code, 'from', b.from_city, 'to', b.to_city, 'count', cardinality(a),
                            'total', cardinality(b.awbs), 'reference', b.reference);
  delete from public.nv_bilty_keys k where k.at < now() - interval '7 days';
  insert into public.nv_bilty_keys (key, result) values (p_key, res);
  return res || jsonb_build_object('rows', (select coalesce(jsonb_agg(jsonb_build_object('id', pa.id, 'awb', pa.awb, 'client_id', pa.client_id,
      'consignee', pa.consignee, 'phone', pa.phone, 'address', pa.address, 'city', pa.city, 'status', pa.status, 'cod_amount', pa.cod_amount,
      'fee', pa.fee, 'rider_id', pa.rider_id, 'booked_at', pa.booked_at, 'updated_at', pa.updated_at, 'exception', pa.exception, 'meta', pa.meta)), '[]')
    from public.parcels pa where upper(pa.awb) = any(a)));
end $$;

-- 6. admin: receive a bilty when the rider's phone cannot (hub or destination)
create or replace function public.admin_bilty_receive(p_bilty_no bigint, p_awbs text[] default null)
 returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare b public.nv_transit_batches; want text[]; p public.parcels; hubbed text[] := '{}'; dest text[] := '{}'; rets text[] := '{}';
        skipped jsonb := '[]'; v_email text; v_by text; v_stamp text := to_char(now(), 'YYYY-MM-DD HH24:MI:SS');
begin
  if not public.can_process_orders() then raise exception 'You do not have order processing access.'; end if;
  select * into b from public.nv_transit_batches x where x.bilty_no = p_bilty_no for update;
  if not found then raise exception 'Bilty #% was not found.', p_bilty_no; end if;
  select array_agg(distinct z) into want from unnest(b.awbs) z
   where z <> all(b.received_awbs)
     and (p_awbs is null or z = any(array(select upper(btrim(y)) from unnest(p_awbs) y)));
  if want is null then raise exception 'Nothing left to receive in bilty #%.', p_bilty_no; end if;
  perform 1 from public.parcels lk where upper(lk.awb) = any(want) order by lk.id for update;
  v_email := coalesce(auth.jwt() ->> 'email', (select pr.email from public.profiles pr where pr.id = auth.uid()), '');
  v_by := coalesce((select su.name from public.staff_users su where lower(su.email) = lower(v_email) limit 1), nullif(v_email, ''), 'Office');
  for p in select * from public.parcels q where upper(q.awb) = any(want) loop
    if coalesce(p.meta->>'transitBatch','') <> b.code then
      skipped := skipped || jsonb_build_object('awb', p.awb, 'why', 'now in ' || coalesce(nullif(p.meta->>'transitBatch',''), 'no bilty'));
    elsif b.kind = 'forward' and p.status = 'Parcel now in transit' and lower(coalesce(p.meta->>'hub','')) = lower(b.to_city)
          and nullif(p.meta->>'atHub','') is null then
      update public.parcels q set updated_at = now(), meta = coalesce(q.meta,'{}') || jsonb_build_object('atHub', b.to_city, 'hubReceivedAt', now(),
          'processHistory', (case when jsonb_typeof(q.meta->'processHistory') = 'array' then q.meta->'processHistory' else '[]'::jsonb end)
            || jsonb_build_object('status', 'Parcel now in transit', 'branch', b.to_city || ' Hub', 'time', to_char(now(), 'HH24:MI'), 'processor', v_by,
                                  'processorEmail', nullif(v_email, ''), 'processorId', auth.uid(), 'at', v_stamp, 'note', 'Received at hub, bilty #' || b.bilty_no))
       where q.id = p.id;
      hubbed := hubbed || upper(p.awb);
    elsif b.kind = 'forward' and p.status = 'Parcel now in transit' and public.nv_parcel_dest(p) = lower(b.to_city) then
      dest := dest || upper(p.awb);
    elsif b.kind = 'return' and p.status = 'Return in transit' then
      rets := rets || upper(p.awb);
    else
      skipped := skipped || jsonb_build_object('awb', p.awb, 'why', p.status);
    end if;
  end loop;
  if cardinality(dest) > 0 then perform public.admin_processing_update_status(dest, 'Parcel received at destination', null); end if;
  if cardinality(rets) > 0 then perform public.admin_processing_update_status(rets, 'Return received at origin', null); end if;
  update public.nv_transit_batches x
     set received_awbs = (select array_agg(distinct y) from unnest(x.received_awbs || hubbed || dest || rets) y), received_at = now(), updated_at = now()
   where x.id = b.id and cardinality(hubbed || dest || rets) > 0;
  update public.nv_transit_batches x
     set status = case when cardinality(x.received_awbs) = 0 then 'Sent'
                       when (select count(*) from unnest(x.awbs) y where y <> all(x.received_awbs)) = 0 then 'Received' else 'Partly received' end
   where x.id = b.id;
  return jsonb_build_object('bilty_no', b.bilty_no, 'received', cardinality(hubbed || dest || rets), 'at_hub', cardinality(hubbed), 'skipped', skipped);
end $$;

-- 7. admin: two bilties that travel in one sack become one number
create or replace function public.admin_bilty_merge(p_from bigint, p_into bigint)
 returns jsonb language plpgsql security definer set search_path to 'public' as $$
begin
  if not public.can_process_orders() then raise exception 'You do not have order processing access.'; end if;
  return public.nv_bilty_merge_core(p_from, p_into);
end $$;

create or replace function public.nv_bilty_merge_core(p_from bigint, p_into bigint)
 returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare f public.nv_transit_batches; t public.nv_transit_batches;
begin
  if p_from is null or p_into is null or p_from = p_into then raise exception 'Choose two different bilties.'; end if;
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
end $$;
CREATE OR REPLACE FUNCTION public.nv_auto_transit_batch()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_from text; v_to text; v_code text; v_kind text; v_hub text;
begin
  if new.status not in ('Parcel now in transit','Return in transit') or old.status is not distinct from new.status then return new; end if;
  -- 11 Dec 2026: admin_bilty_send files the parcels in the chosen bilty itself
  if coalesce(current_setting('novax.bilty', true), '') <> '' then return new; end if;
  if coalesce(new.meta->>'transitBatch','') <> '' then return new; end if;
  v_kind := case when new.status = 'Return in transit' then 'return' else 'forward' end;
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
  v_code := upper(left(regexp_replace(v_from,'[^a-z]','','g'),3)) || '-' || upper(left(regexp_replace(v_to,'[^a-z]','','g'),3)) || '-' ||
            to_char(now() at time zone 'Asia/Karachi','MMDD') || '-HO' || case when v_kind = 'return' then 'R' else '' end;
  insert into public.nv_transit_batches (code, kind, from_city, to_city, rider_id, reference, awbs)
  values (v_code, v_kind, initcap(v_from), initcap(v_to), null, 'Head office dispatch', array[upper(new.awb)])
  on conflict (code) do update
     set awbs = (select array_agg(distinct x) from unnest(public.nv_transit_batches.awbs || array[upper(new.awb)]) x),
         status = case when public.nv_transit_batches.status = 'Received' then 'Partly received'
                       when public.nv_transit_batches.status in ('Emptied','Joined') then 'Sent' else public.nv_transit_batches.status end,
         joined_into = null;
  new.meta := coalesce(new.meta,'{}'::jsonb) || jsonb_build_object('transitBatch', v_code, 'transitRef', 'Head office dispatch',
                 'biltyNo', (select b.bilty_no from public.nv_transit_batches b where b.code = v_code));
  return new;
end $function$;
CREATE OR REPLACE FUNCTION public.rider_station_action(p_awbs text[], p_action text, p_reason text DEFAULT ''::text, p_key text DEFAULT NULL::text, p_loc jsonb DEFAULT NULL::jsonb, p_extra jsonb DEFAULT '{}'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  r uuid := public.nv_require_rider(); c text[] := public.nv_rider_cities();
  codes text[]; code text; p public.parcels; o text; d text; target text; targets text[] := '{}';
  res jsonb; m jsonb; h jsonb; steps jsonb; lat numeric; lng numeric; moved text[] := '{}';
  v_to text; v_ref text; v_kind text; v_batch text; v_attempts int; i int := 0; v_next text; v_next_d date;
  v_from text; v_froms text[] := '{}'; v_n int; v_today date := (now() at time zone 'Asia/Karachi')::date;
  v_pat text := '(non\s*-?\s*cod|prepaid|^paid$)';
  v_loc jsonb;
  v_no bigint; v_bilty public.nv_transit_batches; v_name text;
begin
  if cardinality(c) = 0 then raise exception 'No city is set on your rider account. Ask the office to set it.'; end if;
  if p_key is null or length(p_key) < 16 or length(p_key) > 200 or p_key ~ '[[:cntrl:]]' then raise exception 'Reference is invalid.'; end if;
  if p_action is null or p_action not in ('collect','receive','out','delivered','reattempt','refused','not_available','transit') then raise exception 'Unknown action.'; end if;
  if p_awbs is null or cardinality(p_awbs) < 1 or cardinality(p_awbs) > 200 then raise exception 'Choose between 1 and 200 parcels.'; end if;
  select array_agg(distinct upper(btrim(a)) order by upper(btrim(a))) into codes from unnest(p_awbs) a where btrim(coalesce(a,'')) <> '';
  if codes is null then raise exception 'No AWB given.'; end if;
  perform pg_advisory_xact_lock(hashtextextended('novax-rider:'||r::text,0));
  select x.result into res from public.rider_batches x where x.batch_key = p_key and x.rider_id = r;
  if found then return res; end if;
  if p_action in ('refused','not_available','reattempt') and nullif(btrim(coalesce(p_reason,'')),'') is null then raise exception 'Choose a reason.'; end if;
  if length(coalesce(p_reason,'')) > 160 then raise exception 'Reason is too long.'; end if;
  if p_loc is not null then
    if coalesce(p_loc->>'unavailable','false') = 'true' then
      null;
    elsif jsonb_typeof(p_loc->'lat') = 'number' and jsonb_typeof(p_loc->'lng') = 'number' then
      lat := (p_loc->>'lat')::numeric; lng := (p_loc->>'lng')::numeric;
      if abs(lat) > 90 or abs(lng) > 180 then raise exception 'GPS coordinates are out of range.'; end if;
      if p_loc ? 'accuracy' and (jsonb_typeof(p_loc->'accuracy') <> 'number' or (p_loc->>'accuracy')::numeric < 0 or (p_loc->>'accuracy')::numeric > 100000) then
        raise exception 'GPS accuracy is invalid.';
      end if;
    else
      raise exception 'Invalid GPS data.';
    end if;
    v_loc := public.nv_gps_clean(p_loc);
  end if;
  if p_action = 'reattempt' then
    v_next := btrim(coalesce(p_extra->>'next_date',''));
    if v_next !~ '^\d{4}-\d{2}-\d{2}$' then raise exception 'Choose the next delivery date.'; end if;
    begin v_next_d := v_next::date; exception when others then raise exception 'Choose the next delivery date.'; end;
    if v_next_d < v_today or v_next_d > v_today + 14 then raise exception 'The next delivery date must be between today and 14 days from now.'; end if;
  end if;
  if p_action = 'transit' then
    v_to := lower(btrim(coalesce(p_extra->>'to_city','')));
    v_ref := btrim(coalesce(p_extra->>'reference',''));
    if v_to = '' then raise exception 'Choose the city this batch is going to.'; end if;
    -- 11 Dec 2026: the bilty NUMBER is ours and automatic; the bus slip is optional.
    -- bilty_no given = add these parcels to that still-open bilty.
    if coalesce(p_extra->>'bilty_no','') <> '' then
      if (p_extra->>'bilty_no') !~ '^\d{1,9}$' then raise exception 'Bilty number is invalid.'; end if;
      v_no := (p_extra->>'bilty_no')::bigint;
    end if;
    if length(v_ref) > 80 then raise exception 'Reference is too long.'; end if;
  end if;

  perform id from public.parcels where upper(awb) = any(codes) order by id for update;

  -- validate everything first: all or nothing
  foreach code in array codes loop
    select * into p from public.parcels where upper(awb) = code;
    if not found then raise exception '%: no such AWB.', code; end if;
    o := public.nv_parcel_origin(p); d := public.nv_parcel_dest(p);
    target := case p_action
      when 'collect' then case when p.status = 'New booked' and o = any(c) and coalesce(p.meta->>'swapLeg','') <> 'back'
                               then case when d = any(c) then 'Parcel received at destination' else 'Collected by rider' end end
      when 'receive' then case
                               when p.status = 'Parcel now in transit' and lower(coalesce(p.meta->>'hub','')) = any(c)
                                    and nullif(p.meta->>'atHub','') is null and not (d = any(c)) then 'Parcel now in transit'
                               when p.status = 'Parcel now in transit' and d = any(c) and not (o = any(c))
                                    and (nullif(p.meta->>'hub','') is null or lower(p.meta->>'hub') = any(c)) then 'Parcel received at destination'
                               when p.status = 'Return in transit' and o = any(c) then 'Return received at origin' end
      when 'out' then case
                               when p.status in ('Parcel received at destination','Reattempt','Reassigned','Refused','Consignee not available') and d = any(c) then 'Parcel out for delivery'
                               when p.status in ('Collected by rider','Arrived at warehouse') and o = any(c) and d = any(c) then 'Parcel out for delivery'
                               when p.status = 'Return received at origin' and o = any(c) then 'Return out for delivery'
                               when p.status = 'Ready for return' and o = any(c) and d = any(c) then 'Return out for delivery' end
      when 'delivered' then case when p.status = 'Parcel out for delivery' and (p.rider_id = r or (d = any(c) and public.nv_rider_can_take(p.rider_id, d, r))) then 'Delivered'
                                 when p.status = 'Return out for delivery' and (p.rider_id = r or (o = any(c) and public.nv_rider_can_take(p.rider_id, o, r))) then 'Return to shipper' end
      when 'reattempt' then case when p.status = 'Parcel out for delivery' and (p.rider_id = r or (d = any(c) and public.nv_rider_can_take(p.rider_id, d, r))) then 'Reattempt' end
      when 'refused' then case when p.status = 'Parcel out for delivery' and (p.rider_id = r or (d = any(c) and public.nv_rider_can_take(p.rider_id, d, r))) then 'Refused' end
      when 'not_available' then case when p.status = 'Parcel out for delivery' and (p.rider_id = r or (d = any(c) and public.nv_rider_can_take(p.rider_id, d, r))) then 'Consignee not available'
                                     -- a return nobody took back goes back to the origin station, still a return
                                     when p.status = 'Return out for delivery' and (p.rider_id = r or (o = any(c) and public.nv_rider_can_take(p.rider_id, o, r))) then 'Return received at origin' end
      when 'transit' then case
                               when p.status = 'Parcel now in transit' and lower(coalesce(p.meta->>'atHub','')) = any(c)
                                    and public.nv_bilty_leg(p.meta->>'atHub', d) = v_to and not (d = any(c)) then 'Parcel now in transit'
                               when p.status in ('Collected by rider','Arrived at warehouse') and o = any(c) and public.nv_bilty_leg(o, d) = v_to and not (d = any(c)) then 'Parcel now in transit'
                               when p.status = 'Ready for return' and d = any(c) and o = v_to and not (o = any(c)) then 'Return in transit' end
    end;
    if target is null then
      -- two riders, one station: say who has it, or that the step is already done
      if p.status in ('Parcel out for delivery','Return out for delivery') and p_action in ('out','delivered','reattempt','refused','not_available') then
        if p.rider_id = r then raise exception '%: you already have this parcel out for delivery. Refresh your list.', p.awb; end if;
        raise exception '%: % has this parcel out for delivery. Refresh your list.', p.awb,
          coalesce((select x.name from public.riders x where x.id = p.rider_id), 'Another rider');
      end if;
      if p_action = 'collect' and p.status in ('Collected by rider','Arrived at warehouse','Parcel received at destination','Parcel now in transit','Parcel out for delivery') then
        raise exception '%: already collected. Refresh your list.', p.awb;
      end if;
      if p_action = 'receive' and p.status in ('Parcel received at destination','Return received at origin','Parcel out for delivery','Return out for delivery') then
        raise exception '%: already received at the station. Refresh your list.', p.awb;
      end if;
      if p_action = 'receive' and p.status = 'Parcel now in transit' and nullif(p.meta->>'hub','') is not null and nullif(p.meta->>'atHub','') is null and d = any(c) then
        raise exception '%: still on its way to % hub. It comes to you after % sends it on.', p.awb, initcap(p.meta->>'hub'), initcap(p.meta->>'hub');
      end if;
      if p_action = 'receive' and p.status = 'Parcel now in transit' and nullif(p.meta->>'atHub','') is not null and d = any(c) then
        raise exception '%: it is at % hub and has not been sent on yet.', p.awb, initcap(p.meta->>'atHub');
      end if;
      if p_action = 'transit' and p.status in ('Collected by rider','Arrived at warehouse') and o = any(c) and not (d = any(c)) then
        raise exception '%: goes to % first, not %.', p.awb, initcap(public.nv_bilty_leg(o, d)), initcap(v_to);
      end if;
      if p_action = 'transit' and p.status in ('Parcel now in transit','Return in transit') then
        raise exception '%: already sent in a batch. Refresh your list.', p.awb;
      end if;
      raise exception '%: cannot do "%" -- it is "%" (from % to %).', p.awb, p_action, p.status, initcap(o), initcap(d);
    end if;
    if p_action in ('reattempt','out') and target in ('Reattempt','Parcel out for delivery') then
      select count(*) into v_attempts from public.nv_parcel_status_log l where l.parcel_id = p.id and l.to_status = 'Parcel out for delivery';
      if p_action = 'reattempt' and v_attempts >= 3 then
        raise exception '%: 3 delivery attempts already. Mark it Refused so it goes back to the shipper.', p.awb;
      end if;
      if p_action = 'out' and v_attempts >= 3 then
        raise exception '%: already taken out 3 times. It goes back to the shipper -- ask the office to start the return.', p.awb;
      end if;
      if p_action = 'out' and p.status = 'Reattempt' and coalesce(p.meta->>'nextAttempt','') ~ '^\d{4}-\d{2}-\d{2}$'
         and (p.meta->>'nextAttempt')::date > v_today and coalesce(p_extra->>'early','') <> 'true' then
        raise exception '%: the customer asked for %. Confirm in the app to take it out early.', p.awb, to_char((p.meta->>'nextAttempt')::date, 'DD Mon');
      end if;
    end if;
    if target = 'Delivered' and coalesce(p.cod_amount,0) > 0
       and (btrim(coalesce(p.meta->>'paymentMode','')) ~* v_pat or btrim(coalesce(p.meta->>'payment_mode','')) ~* v_pat) then
      raise exception '%: COD/prepaid conflict. Contact the office.', p.awb;
    end if;
    if p_action = 'delivered' and coalesce(p.meta->>'swapLeg','') = 'out' then
      raise exception '%: this is a Nova Swap. Use Exchange done.', p.awb;
    end if;
    if p_action = 'transit' then
      v_from := case when target = 'Return in transit' then d
                     when nullif(p.meta->>'atHub','') is not null then lower(p.meta->>'atHub') else o end;
      if not (v_from = any(v_froms)) then v_froms := v_froms || v_from; end if;
    end if;
    targets := targets || target;
  end loop;

  if p_action = 'transit' then
    v_kind := case when targets[1] = 'Return in transit' then 'return' else 'forward' end;
    if exists (select 1 from unnest(targets) t where (t = 'Return in transit') <> (v_kind = 'return')) then
      raise exception 'Send returns and new parcels as separate batches.';
    end if;
    if cardinality(v_froms) <> 1 then
      raise exception 'These parcels are at different stations (%). Send one batch per city.', array_to_string(array(select initcap(x) from unnest(v_froms) x), ', ');
    end if;
    v_from := v_froms[1];
    select x.name into v_name from public.riders x where x.id = r;
    v_bilty := public.nv_bilty_pick(v_from, v_to, v_kind, v_no, r, v_ref, coalesce(v_name, 'Rider'), codes);
    v_batch := v_bilty.code;
  end if;

  perform set_config('novax.rider_write','1',true);
  foreach code in array codes loop
    i := i + 1;
    select * into p from public.parcels where upper(awb) = code;
    target := targets[i];
    if p.rider_id is distinct from r then
      perform set_config('novax.swap_assign','1',true);
      update public.parcels set rider_id = r where id = p.id;
      perform set_config('novax.swap_assign','',true);
    end if;
    m := coalesce(p.meta,'{}');
    h := (case when jsonb_typeof(m->'processHistory') = 'array' then m->'processHistory' else '[]'::jsonb end)
      || jsonb_build_array(jsonb_build_object('at', to_char(now() at time zone 'Asia/Karachi','YYYY-MM-DD HH24:MI:SS'), 'by', 'Rider', 'rider', r,
                                              'to', target, 'status', target, 'reason', coalesce(p_reason,''),
                                              'branch', initcap(case when p_action in ('receive','transit') and target = 'Parcel now in transit'
                                                                   and coalesce(nullif(p.meta->>'atHub',''), nullif(p.meta->>'hub','')) is not null
                                                               then lower(coalesce(nullif(p.meta->>'atHub',''), p.meta->>'hub'))
                                                               when target in ('Collected by rider','Parcel now in transit','Return received at origin','Return out for delivery','Return to shipper') then public.nv_parcel_origin(p) else public.nv_parcel_dest(p) end) || ' Hub'));
    select coalesce(jsonb_agg(e order by k),'[]') into h from jsonb_array_elements(h) with ordinality t(e,k) where k > greatest(jsonb_array_length(h)-30,0);
    steps := case when jsonb_typeof(m->'steps') = 'array' then m->'steps' else '[]'::jsonb end;
    if not steps @> jsonb_build_array(target) then steps := steps || jsonb_build_array(target); end if;
    m := m || jsonb_build_object('processHistory', h, 'steps', steps);
    if target = 'Parcel received at destination' and nullif(m->>'destinationArrivedAt','') is null then m := m || jsonb_build_object('destinationArrivedAt', now()); end if;
    if p_action = 'transit' then m := m || jsonb_build_object('transitBatch', v_batch, 'transitRef', v_bilty.reference, 'biltyNo', v_bilty.bilty_no); end if;
    -- 11 Dec 2026: every pickup city sends other cities' parcels to the Lahore hub first
    if p_action = 'transit' and target = 'Parcel now in transit' and nullif(p.meta->>'atHub','') is null then
      if v_to <> public.nv_parcel_dest(p) then m := m || jsonb_build_object('hub', initcap(v_to)); else m := m - 'hub'; end if;
    end if;
    -- 27 Oct 2026, Lahore hub: received at the hub / sent on from the hub
    if p_action = 'receive' and target = 'Parcel now in transit' then
      m := m || jsonb_build_object('atHub', coalesce(nullif(p.meta->>'hub',''), 'Lahore'), 'hubReceivedAt', now());
    end if;
    if p_action = 'transit' and nullif(p.meta->>'atHub','') is not null then
      m := (m - 'atHub' - 'hub') || jsonb_build_object('viaHub', p.meta->>'atHub', 'hubForwardedAt', now());
    end if;
    if p_action = 'reattempt' then m := m || jsonb_build_object('nextAttempt', v_next, 'lastAttemptReason', p_reason); end if;
    -- 14 Oct 2026: where the rider stood when the customer refused or was not there
    if p_action in ('refused','not_available','reattempt') then
      m := m || jsonb_build_object('attemptLocation', coalesce(v_loc, jsonb_build_object('unavailable', true, 'at', now())));
    end if;
    if target = 'Delivered' then
      m := m || jsonb_build_object('deliveredBy', r, 'cashReceived', coalesce(p.cod_amount,0) = 0,
        'cashDepositStatus', case when coalesce(p.cod_amount,0) = 0 then 'not_required' else 'not_deposited' end,
        'deliveryLocation', coalesce(v_loc, jsonb_build_object('unavailable', true, 'at', now())));
    end if;
    update public.parcels
       set status = target,
           exception = case when target in ('Refused','Consignee not available','Reattempt') or (p_action = 'not_available') then coalesce(p_reason,'') else '' end,
           meta = m, updated_at = now()
     where id = p.id;
    -- 14 Oct 2026: every action keeps its GPS (it was Delivered only); the
    -- rider's route and distance are read from these rows (nv_rider_route)
    insert into public.scans(parcel_id, rider_id, type, status, lat, lng, note, meta)
    values (p.id, r, 'status', target, (v_loc->>'lat')::numeric, (v_loc->>'lng')::numeric, coalesce(p_reason,''),
            jsonb_strip_nulls(jsonb_build_object('key', p_key, 'action', p_action, 'loc', v_loc)));
    if target = 'Delivered' and coalesce(p.cod_amount,0) > 0 then
      insert into public.cod_ledger(parcel_id, client_id, rider_id, direction, amount, reference)
      select p.id, p.client_id, r, 'in', p.cod_amount, p.awb
       where not exists (select 1 from public.cod_ledger where parcel_id = p.id and direction = 'in');
    end if;
    if p_action = 'receive' and nullif(p.meta->>'transitBatch','') is not null then
      update public.nv_transit_batches b
         set received_awbs = (select array_agg(distinct x) from unnest(b.received_awbs || array[upper(p.awb)]) x),
             received_at = now()
       where b.code = p.meta->>'transitBatch';
      update public.nv_transit_batches b
         set status = case when (select count(*) from unnest(b.awbs) a where a <> all(b.received_awbs)) = 0 then 'Received' else 'Partly received' end
       where b.code = p.meta->>'transitBatch';
    end if;
    moved := moved || p.awb;
  end loop;

  res := jsonb_build_object('action', p_action, 'count', cardinality(moved), 'moved', to_jsonb(moved), 'batch', v_batch, 'bilty_no', v_bilty.bilty_no);
  insert into public.rider_batches(batch_key, rider_id, result) values (p_key, r, res);
  return res;
end $function$;
CREATE OR REPLACE FUNCTION public.rider_station_view()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare r uuid := public.nv_require_rider(); c text[] := public.nv_rider_cities(); rr public.riders; out jsonb;
begin
  select * into rr from public.riders where id = r;
  with base as (
    select p.*, public.nv_parcel_origin(p) o, public.nv_parcel_dest(p) d from public.parcels p
     where public.nv_parcel_origin(p) = any(c) or public.nv_parcel_dest(p) = any(c)
        or (p.rider_id = r and p.status in ('Parcel out for delivery','Return out for delivery'))
        or lower(coalesce(p.meta->>'hub','')) = any(c) or lower(coalesce(p.meta->>'atHub','')) = any(c)
  ), tagged as (
    select b.*, case
      when b.status = 'New booked' and b.o = any(c) and coalesce(b.meta->>'swapLeg','') <> 'back' then 'pickup'
      -- 27 Oct 2026, Lahore hub: on its way to the hub, then waiting at the hub to be sent on
      when b.status = 'Parcel now in transit' and lower(coalesce(b.meta->>'atHub','')) = any(c) and not (b.d = any(c)) then 'transit'
      when b.status = 'Parcel now in transit' and lower(coalesce(b.meta->>'hub','')) = any(c) and nullif(b.meta->>'atHub','') is null and not (b.d = any(c)) then 'incoming'
      when b.status = 'Parcel now in transit' and b.d = any(c) and not (b.o = any(c)) then 'incoming'
      when b.status = 'Return in transit' and b.o = any(c) and not (b.d = any(c)) then 'incoming'
      when b.status in ('Collected by rider','Arrived at warehouse') and b.o = any(c) and not (b.d = any(c)) then 'transit'
      when b.status in ('Collected by rider','Arrived at warehouse') and b.o = any(c) and b.d = any(c) then 'station'
      when b.status = 'Ready for return' and b.d = any(c) and not (b.o = any(c)) then 'transit'
      when b.status = 'Ready for return' and b.d = any(c) and b.o = any(c) then 'station'
      when b.status in ('Parcel received at destination','Refused','Consignee not available','Reattempt','Reassigned') and b.d = any(c) then 'station'
      when b.status = 'Return received at origin' and b.o = any(c) then 'station'
      when b.status = 'Parcel out for delivery' and b.d = any(c) and public.nv_rider_can_take(b.rider_id, b.d, r) then 'out'
      when b.status = 'Return out for delivery' and b.o = any(c) and public.nv_rider_can_take(b.rider_id, b.o, r) then 'out'
      when b.status in ('Parcel out for delivery','Return out for delivery') and b.rider_id = r then 'out'
      when b.status = 'Delivered' and b.rider_id = r and b.updated_at > now() - interval '36 hours' then 'done'
      else null end as bucket
      from base b
  )
  select jsonb_build_object(
    'rider', jsonb_build_object('id', rr.id, 'name', rr.name, 'branch', rr.branch, 'cities', to_jsonb(rr.cities), 'cash_limit', rr.cash_limit),
    'parcels', coalesce((select jsonb_agg(jsonb_build_object(
        'id', t.id, 'awb', t.awb, 'client_id', t.client_id, 'consignee', t.consignee, 'phone', t.phone, 'address', t.address,
        'city', t.city, 'origin', initcap(t.o), 'cod_amount', t.cod_amount, 'status', t.status, 'bucket', t.bucket,
        'status_since', t.status_since, 'updated_at', t.updated_at, 'delivered_at', t.delivered_at, 'rider_id', t.rider_id,
        'held_by', case when t.rider_id is not null and t.rider_id <> r then (select x.name from public.riders x where x.id = t.rider_id) end,
        'outside', not (t.o = any(c) or t.d = any(c)),
        -- 11 Dec 2026: where this parcel goes next (Lahore hub first for most cities)
        'next_stop', case when t.bucket = 'transit' then initcap(case when t.status = 'Ready for return' then t.o
                          else public.nv_bilty_leg(coalesce(nullif(t.meta->>'atHub',''), t.o), t.d) end) end,
        -- 14 Oct 2026: only what the app reads (the full meta, mostly processHistory, was 3/4 of a 310 KB refresh)
        'meta', (select coalesce(jsonb_object_agg(e.k, e.v), '{}'::jsonb) from jsonb_each(t.meta) e(k, v)
                  where e.k in ('paymentMode','payment_mode','swapLeg','swapPairAwb','swapId','recover','pickupContact','weight','steps',
                                'nextAttempt','transitBatch','biltyNo','hub','atHub','viaHub','category','orderId','cashReceived','cashDepositStatus','comments','allowOpen','fragile')),
        'exception', t.exception,
        'customer_reply', (select jsonb_build_object('choice', cr.choice, 'note', cr.note, 'at', cr.created_at)
                             from public.nv_customer_replies cr
                            where cr.parcel_id = t.id and cr.created_at > now() - interval '4 days'
                            order by cr.created_at desc limit 1),
        'attempts', (select count(*) from public.nv_parcel_status_log l where l.parcel_id = t.id and l.to_status = 'Parcel out for delivery'),
        'shipper', (select jsonb_build_object('name', cl.name, 'phone', cl.phone,
                       'address', coalesce(nullif(btrim(pr.pickup_address),''), cl.address),
                       'from_request', pr.id is not null, 'requested_for', pr.requested_for, 'note', pr.note)
                      from public.clients cl
                      left join lateral (select q.id, q.pickup_address, q.requested_for, q.note from public.pickup_requests q
                                          where t.bucket = 'pickup' and q.client_id = t.client_id and q.awbs ? t.awb
                                            and coalesce(q.status,'') not in ('Picked Up','Cancelled','Completed')
                                          order by q.created_at desc limit 1) pr on true
                     where cl.id = t.client_id)
      ) order by t.bucket, t.status_since) from tagged t where t.bucket is not null), '[]'::jsonb),
    'batches', coalesce((select jsonb_agg(jsonb_build_object('code', b.code, 'bilty_no', b.bilty_no, 'sent_by', b.sent_by, 'updated_at', b.updated_at, 'joined_into', b.joined_into, 'kind', b.kind, 'from_city', b.from_city, 'to_city', b.to_city,
        'reference', b.reference, 'awbs', to_jsonb(b.awbs), 'received', to_jsonb(b.received_awbs), 'status', b.status, 'sent_at', b.sent_at)
        order by b.sent_at desc)
      from public.nv_transit_batches b
      where (lower(b.to_city) = any(c) and b.status in ('Sent','Partly received')) or (b.rider_id = r and b.sent_at > now() - interval '3 days')
         -- bilties still open from this rider's city: he can add parcels to them
         or (lower(b.from_city) = any(c) and b.status = 'Sent' and cardinality(b.received_awbs) = 0 and b.sent_at > now() - interval '3 days')), '[]'::jsonb),
    'route', public.nv_rider_route(r, (now() at time zone 'Asia/Karachi')::date),
    'stamp', public.nv_rider_station_stamp(r, c),
    'server_time', now()
  ) into out;
  return out;
end $function$;
CREATE OR REPLACE FUNCTION public.admin_station_overview()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if not (public.is_admin() or public.nv_staff_can('riders')) then raise exception 'Admin access required.'; end if;
  return jsonb_build_object(
    'cities', (select jsonb_agg(jsonb_build_object('city', initcap(cty),
        'to_pickup', (select count(*) from public.parcels p where p.status = 'New booked' and public.nv_parcel_origin(p) = cty and coalesce(p.meta->>'swapLeg','') <> 'back'),
        'incoming', (select count(*) from public.parcels p where p.status = 'Parcel now in transit' and public.nv_parcel_dest(p) = cty),
        'at_station', (select count(*) from public.parcels p where public.nv_parcel_dest(p) = cty and p.status in ('Parcel received at destination','Refused','Consignee not available','Reattempt','Reassigned')),
        'out_now', (select count(*) from public.parcels p where public.nv_parcel_dest(p) = cty and p.status = 'Parcel out for delivery'),
        'to_send', (select count(*) from public.parcels p where public.nv_parcel_origin(p) = cty and public.nv_parcel_dest(p) <> cty and p.status in ('Collected by rider','Arrived at warehouse')),
        'no_gps_7d', (select count(*) from public.parcels p where public.nv_parcel_dest(p) = cty and p.status = 'Delivered'
            and p.delivered_at > now() - interval '7 days' and jsonb_typeof(p.meta->'deliveryLocation'->'lat') is distinct from 'number'),
        'delivered_today', (select count(*) from public.parcels p where public.nv_parcel_dest(p) = cty and p.status = 'Delivered' and (p.delivered_at at time zone 'Asia/Karachi')::date = (now() at time zone 'Asia/Karachi')::date),
        'riders', (select coalesce(jsonb_agg(jsonb_build_object('name', rd.name, 'access', rd.access)), '[]'::jsonb) from public.riders rd where lower(cty) = any(select lower(x) from unnest(rd.cities) x))
      ) order by u.ord) from unnest(array['karachi','lahore','islamabad','rawalpindi','faisalabad','multan','sahiwal','okara','chichawatni','harappa','yousuf wala','adda gamber']) with ordinality u(cty, ord)),
    'batches', (select coalesce(jsonb_agg(jsonb_build_object('code', b.code, 'bilty_no', b.bilty_no, 'sent_by', b.sent_by, 'joined_into', b.joined_into, 'kind', b.kind, 'from', b.from_city, 'to', b.to_city,
        'reference', b.reference, 'sent', cardinality(b.awbs), 'received', cardinality(b.received_awbs), 'status', b.status, 'sent_at', b.sent_at,
        'missing', to_jsonb(array(select a from unnest(b.awbs) a where a <> all(b.received_awbs)))) order by b.sent_at desc), '[]'::jsonb)
      from public.nv_transit_batches b where b.sent_at > now() - interval '14 days' or b.status in ('Sent','Partly received')),
    -- 11 Dec 2026: the running number must have no holes; anything listed here is a fault
    'bilty_last', (select c.last_no from public.nv_bilty_counter c where c.id = 1),
    'bilty_gaps', to_jsonb(array(select g from generate_series(1, coalesce((select c.last_no from public.nv_bilty_counter c where c.id = 1), 0)) g
                                  where not exists (select 1 from public.nv_transit_batches x where x.bilty_no = g) order by g limit 50)),
    'deposits', (select coalesce(jsonb_agg(jsonb_build_object('rider', rd.name, 'net', d.net, 'method', d.method, 'reference', d.reference, 'at', d.created_at)
        order by d.created_at desc), '[]'::jsonb)
      from public.rider_cash_deposits d join public.riders rd on rd.id = d.rider_id where d.created_at > now() - interval '14 days')
  );
end $function$;

-- 9. who may call what
revoke all on function public.nv_bilty_leg(text, text) from public, anon, authenticated;
revoke all on function public.nv_bilty_pick(text, text, text, bigint, uuid, text, text, text[]) from public, anon, authenticated;
revoke all on function public.nv_bilty_merge_core(bigint, bigint) from public, anon, authenticated;
revoke all on function public.admin_bilty_preview(text[]) from public, anon;
revoke all on function public.admin_bilty_send(text[], bigint, text, text) from public, anon;
revoke all on function public.admin_bilty_receive(bigint, text[]) from public, anon;
revoke all on function public.admin_bilty_merge(bigint, bigint) from public, anon;
grant execute on function public.admin_bilty_preview(text[]) to authenticated;
grant execute on function public.admin_bilty_send(text[], bigint, text, text) to authenticated;
grant execute on function public.admin_bilty_receive(bigint, text[]) to authenticated;
grant execute on function public.admin_bilty_merge(bigint, bigint) to authenticated;

-- 10. Karachi -> Lahore: the 2 of 9 Dec and the 24 of 10 Dec are one sack
do $$
declare f bigint; t bigint;
begin
  select bilty_no into f from public.nv_transit_batches where code = 'KAR-LAH-1209-HO' and status = 'Sent' and cardinality(received_awbs) = 0;
  select bilty_no into t from public.nv_transit_batches where code = 'KAR-LAH-1210-HO' and status = 'Sent' and cardinality(received_awbs) = 0;
  if f is not null and t is not null then
    perform public.nv_bilty_merge_core(f, t);
    raise notice 'Joined bilty #% into #%', f, t;
  else
    raise notice 'Karachi to Lahore bilties not joined (one has started arriving or is gone)';
  end if;
end $$;

-- 11. what it looks like now
select bilty_no, code, from_city || ' -> ' || to_city route, cardinality(awbs) parcels, cardinality(received_awbs) arrived, status
  from public.nv_transit_batches where status <> 'Received' order by bilty_no;
commit;
