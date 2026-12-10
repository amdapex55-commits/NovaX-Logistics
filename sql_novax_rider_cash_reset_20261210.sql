-- 10 Dec 2026 (Aisha): every rider except arsalan has handed over all cash.
-- Zero their cash reconciliation, written to the rider_cash_deposits ledger
-- so an audit can see each reset (method 'Cash to office', reference below).
--  1. pending handovers waiting for office confirmation are confirmed
--  2. all undeclared COD is recorded as collected, one ledger row per rider
--  3. unsettled rider expenses are settled against that row
-- arsalan (84074b85-8489-4ccb-a94d-5b3193452b72) is not touched.
begin;
-- the office path through the rider cash guard, this transaction only
select set_config('novax.rider_write','1',true);
do $$
declare rd record; ids uuid[]; g numeric; x numeric; xids text[]; k text; n int := 0;
  keep constant uuid := '84074b85-8489-4ccb-a94d-5b3193452b72';
  ref constant text := 'Opening reset 10 Dec 2026 (all cash received)';
begin
  -- 1. confirm pending handovers
  for rd in select d.batch_key, d.parcel_ids, d.rider_id from public.rider_cash_deposits d
             where d.confirmed_at is null and d.rider_id <> keep loop
    update public.parcels p set meta = coalesce(p.meta,'{}'::jsonb) || jsonb_build_object('cashReceived', true,
        'cashDepositStatus','confirmed','cashConfirmedAt', now(),'cashConfirmedBy','office reset 10 Dec')
     where p.id = any(rd.parcel_ids) and coalesce(p.meta->>'cashReceived','false') <> 'true';
    update public.rider_cash_deposits set confirmed_at = now() where batch_key = rd.batch_key;
  end loop;
  -- 2 + 3. one ledger row per rider for what is still in hand
  for rd in select id from public.riders where id <> keep loop
    select array_agg(p.id order by p.id), coalesce(sum(p.cod_amount),0) into ids, g from public.parcels p
     where p.rider_id = rd.id and p.status = 'Delivered' and coalesce(p.cod_amount,0) > 0
       and coalesce(p.meta->>'cashReceived','false') <> 'true';
    select coalesce(array_agg(e.id), '{}'), coalesce(sum(e.amount),0) into xids, x
      from public.nv_rider_expense e where e.rider_id = rd.id and not e.settled;
    if ids is null and cardinality(xids) = 0 then continue; end if;
    k := 'RESET-20261210-' || left(rd.id::text, 8);
    insert into public.rider_cash_deposits (batch_key, rider_id, gross, expenses, net, parcel_ids, method, reference, confirmed_at)
    values (k, rd.id, g, x, greatest(0, g - x), coalesce(ids, '{}'), 'Cash to office', ref, now());
    update public.parcels p set meta = coalesce(p.meta,'{}'::jsonb) || jsonb_build_object('cashReceived', true,
        'cashDepositStatus','confirmed','cashDepositBatchId', k,'cashConfirmedAt', now(),'cashConfirmedBy','office reset 10 Dec')
     where p.id = any(coalesce(ids, '{}'));
    update public.nv_rider_expense set settled = true, settled_batch = k, settled_at = now(), status = 'Settled'
     where rider_id = rd.id and id = any(xids);
    perform public.nv_rider_refresh_access(rd.id);
    n := n + 1;
  end loop;
  raise notice 'ledger rows written: %', n;
end $$;
-- check: every rider except arsalan must show 0 in hand, 0 pending, 0 expenses
select rd.name, rd.branch,
  (select coalesce(sum(cod_amount),0) from public.parcels p where p.rider_id=rd.id and p.status='Delivered' and coalesce(cod_amount,0)>0 and coalesce(p.meta->>'cashReceived','false')<>'true') as still_in_hand,
  (select coalesce(sum(amount),0) from public.nv_rider_expense e where e.rider_id=rd.id and not e.settled) as open_expenses
from public.riders rd order by still_in_hand desc, rd.name;
commit;
