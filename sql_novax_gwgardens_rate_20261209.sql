-- GW Gardens (42647c50…, sales@gwgardens.com, pickup Karachi): agreed rate, owner's instruction, 9 Dec 2026.
--   First kg unchanged: Rs 225 to Karachi (zone A), Rs 250 to every other city (zone B)
--   Each additional kg: Rs 50 (standard Rs 85), in both zones
-- Weight is billed in whole kg, rounded up: 1.4 kg and 1.6 kg are both the 2 kg slab.
-- The card is read at the moment a parcel is priced, so the portal, the Merchant API's
-- GET /rates and real bookings use it from the next request. GW Gardens has no parcels
-- yet, so nothing booked needs re-pricing. Detain and overland lines are unchanged.
-- Running it again changes nothing.
do $$
declare v_client uuid := '42647c50-20b4-4d2f-9b1c-07ab8f1af888'; v_admin uuid; v_card jsonb;
begin
  if (select name from public.clients where id = v_client) is distinct from 'GW Gardens' then raise exception 'this is not GW Gardens'; end if;
  select rate_card into v_card from public.clients where id = v_client;
  if jsonb_typeof(v_card->'A') <> 'object' or jsonb_typeof(v_card->'B') <> 'object' then raise exception 'unexpected rate card shape: stop and look'; end if;
  v_card := jsonb_set(jsonb_set(jsonb_set(jsonb_set(v_card, '{A,overnight}', '225'), '{B,overnight}', '250'), '{A,additionalKg}', '50'), '{B,additionalKg}', '50');

  select pr.id into v_admin from public.profiles pr join auth.users u on u.id = pr.id
   where lower(pr.role::text) = 'admin' and lower(pr.status::text) = 'active' order by u.last_sign_in_at desc nulls last limit 1;
  if v_admin is null then raise exception 'no active admin'; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  set local role authenticated;
  update public.clients set rate = 225, rate_card = v_card where id = v_client and (rate is distinct from 225 or rate_card is distinct from v_card);
  reset role;

  if (select rate_card from public.clients where id = v_client) is distinct from v_card then raise exception 'the rate card did not save'; end if;
  raise notice 'GW Gardens: Karachi Rs % + Rs %/kg, other cities Rs % + Rs %/kg', v_card->'A'->>'overnight', v_card->'A'->>'additionalKg', v_card->'B'->>'overnight', v_card->'B'->>'additionalKg';
end $$;

-- Check: 1, 1.4, 1.6, 2, 3, 10, 100 kg to Karachi and to Lahore.
select w as weight, (public.novax_quote_fee('42647c50-20b4-4d2f-9b1c-07ab8f1af888','Karachi', w))->>'fee' as karachi,
       (public.novax_quote_fee('42647c50-20b4-4d2f-9b1c-07ab8f1af888','Lahore', w))->>'fee' as other_cities
  from unnest(array['1 kg','1.4 kg','1.6 kg','2 kg','3 kg','10 kg','100 kg']) w;
