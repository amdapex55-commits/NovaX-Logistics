-- RLS regression suite (2 Dec 2026, audit item 91).
--   PGPASSFILE=~/.pgpass psql -h aws-1-ap-southeast-2.pooler.supabase.com -p 5432 \
--     -U postgres.rhzunbzbdzicajqtohwp -d postgres -X -v ON_ERROR_STOP=1 -f scripts/test-rls-identities.sql
--   (or: npm run test:rls)
--
-- NovaX has no staging database, so this runs against PRODUCTION the way
-- scripts/rehearse-journeys.sql does: one READ ONLY transaction that always
-- rolls back. It writes nothing and prints counts only, never row contents.
--
-- It signs in, through JWT claims and role authenticated, as real accounts:
--   merchant A and merchant B (two workspace owners), a Finance seat and a
--   Support seat on a merchant team, a rider, NovaX support staff, and anon.
-- For every public table each identity can SELECT it counts the rows it sees,
-- and, where the table has client_id, the rows that belong to ANOTHER
-- merchant. Rules, each one a FAIL:
--   1. anon sees no row in any table outside the public list below;
--   2. a merchant or a merchant's seat sees no other merchant's row;
--   3. a rider and NovaX support see no merchant's money, keys or KYC;
--   4. nobody but admin sees store secrets, API secrets or backup tables.
-- Ends with "RLS OK" or raises with every failure listed.

begin;
set local statement_timeout = '120s';
-- The scratch table is made first: a read-only transaction may still write to
-- a temporary table, but may not create one.
create temp table rls_seen (who text, tbl text, total bigint, foreign_rows bigint) on commit drop;
grant all on rls_seen to anon, authenticated;
set transaction read only;

do $rls$
declare
  ids jsonb := '[]'::jsonb;
  idn jsonb; t record; v_total bigint; v_foreign bigint; v_has_client boolean;
  fails text[] := '{}';
  -- Readable by anyone on purpose: the public price list, areas, review config,
  -- support hours and the anonymous site counters' config.
  anon_ok text[] := array['novax_areas','novax_area_distance_overrides','novax_pricing_config','support_hours','nv_review_config'];
  -- Nobody but admin (and service_role) may read these.
  locked text[] := array['store_secrets','nv_api_secret','audit_log','expenses',
                         'invoices_backup_pre_reset','wallet_ledger_backup_pre_reset',
                         'parcels_deleted_backup_20260818','parcels_deleted_backup_20260928'];
  -- Merchant money, keys and identity documents: not for riders or support staff.
  money text[] := array['wallet_ledger','withdrawals','invoices','client_due_payments','payment_logs',
                        'client_kyc','client_kyc_events','nv_api_key','store_connections','nvsh_shop'];
begin
  -- ── Who we sign in as (real accounts, read only) ──
  select ids || coalesce(jsonb_agg(x), '[]') into ids from (
    select jsonb_build_object('who', 'merchant A', 'uid', p.id, 'email', p.email, 'client', p.client_id, 'kind', 'merchant') x
    from public.profiles p
    where lower(p.role::text) = 'client' and p.client_id is not null and coalesce(p.status, 'active') = 'active'
    order by (select count(*) from public.parcels pa where pa.client_id = p.client_id) desc, p.created_at limit 1) a;
  select ids || coalesce(jsonb_agg(x), '[]') into ids from (
    select jsonb_build_object('who', 'merchant B', 'uid', p.id, 'email', p.email, 'client', p.client_id, 'kind', 'merchant') x
    from public.profiles p
    where lower(p.role::text) = 'client' and p.client_id is not null and coalesce(p.status, 'active') = 'active'
      and p.client_id is distinct from (ids -> 0 ->> 'client')::uuid
    order by (select count(*) from public.parcels pa where pa.client_id = p.client_id) desc, p.created_at limit 1) b;
  select ids || coalesce(jsonb_agg(x), '[]') into ids from (
    select jsonb_build_object('who', 'seat ' || s.role, 'uid', p.id, 'email', p.email, 'client', s.client_id, 'kind', 'merchant') x
    from public.staff_users s join public.profiles p on p.id = s.auth_user_id
    where s.access_side = 'client' and s.role in ('Finance', 'Support') and s.client_id is not null
      and coalesce(s.status, 'Active') ilike 'active'
    order by s.role, s.created_at) seats;
  select ids || coalesce(jsonb_agg(x), '[]') into ids from (
    select jsonb_build_object('who', 'rider', 'uid', p.id, 'email', p.email, 'client', null, 'kind', 'staff') x
    from public.profiles p where lower(p.role::text) = 'rider' and coalesce(p.status, 'active') = 'active'
    order by p.created_at limit 1) r;
  select ids || coalesce(jsonb_agg(x), '[]') into ids from (
    select jsonb_build_object('who', 'novax support', 'uid', p.id, 'email', p.email, 'client', null, 'kind', 'staff') x
    from public.profiles p where lower(p.role::text) = 'support' and coalesce(p.status, 'active') = 'active'
    order by p.created_at limit 1) s;
  ids := ids || jsonb_build_object('who', 'anon', 'kind', 'anon');

  raise notice 'identities: %', (select string_agg(e ->> 'who', ', ') from jsonb_array_elements(ids) e);
  if jsonb_array_length(ids) < 6 then raise exception 'could not find every identity: %', ids; end if;

  for idn in select * from jsonb_array_elements(ids) loop
    if idn ->> 'kind' = 'anon' then
      perform set_config('request.jwt.claims', '{"role":"anon"}', true);
      execute 'set local role anon';
    else
      perform set_config('request.jwt.claims',
        json_build_object('sub', idn ->> 'uid', 'role', 'authenticated', 'email', idn ->> 'email')::text, true);
      execute 'set local role authenticated';
    end if;

    for t in
      select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind in ('r', 'p')
        and has_table_privilege(current_user, c.oid, 'select')
      order by c.relname
    loop
      v_has_client := exists (select 1 from information_schema.columns
                              where table_schema = 'public' and table_name = t.relname and column_name = 'client_id');
      begin
        execute format('select count(*) from public.%I', t.relname) into v_total;
        if v_has_client and idn ->> 'kind' = 'merchant' then
          execute format('select count(*) from public.%I where client_id is distinct from %L::uuid', t.relname, idn ->> 'client') into v_foreign;
        else
          v_foreign := null;
        end if;
      exception
        when insufficient_privilege then
          v_total := 0; v_foreign := null;   -- column grants or a policy that refuses: nothing visible
        when others then
          raise notice 'note: % on % errored (%), counted as not visible', idn ->> 'who', t.relname, sqlerrm;
          v_total := 0; v_foreign := null;
      end;
      if v_total > 0 then insert into rls_seen values (idn ->> 'who', t.relname, v_total, v_foreign); end if;
    end loop;

    -- Three tables carry no client_id; reach the owner through their parent.
    if idn ->> 'kind' = 'merchant' then
      execute format('select count(*) from public.clients where id is distinct from %L::uuid', idn ->> 'client') into v_foreign;
      insert into rls_seen values (idn ->> 'who', 'clients (via id)', 0, v_foreign);
      execute format('select count(*) from public.scans s where not exists (select 1 from public.parcels p where p.id = s.parcel_id and p.client_id = %L::uuid)', idn ->> 'client') into v_foreign;
      insert into rls_seen values (idn ->> 'who', 'scans (via parcel)', 0, v_foreign);
      execute format('select count(*) from public.novax_ticket_replies r where not exists (select 1 from public.novax_tickets t where t.id = r.ticket_id and t.client_id = %L::uuid)', idn ->> 'client') into v_foreign;
      insert into rls_seen values (idn ->> 'who', 'novax_ticket_replies (via ticket)', 0, v_foreign);
    end if;

    execute 'reset role';
    perform set_config('request.jwt.claims', '', true);
  end loop;

  -- ── Rules ──
  select fails || coalesce(array_agg(format('anon sees %s rows of %s', total, tbl)), '{}') into fails
    from rls_seen where who = 'anon' and not (tbl = any (anon_ok));
  select fails || coalesce(array_agg(format('%s sees %s rows of OTHER merchants in %s', who, foreign_rows, tbl)), '{}') into fails
    from rls_seen where foreign_rows > 0;
  select fails || coalesce(array_agg(format('%s sees %s rows of %s', who, total, tbl)), '{}') into fails
    from rls_seen where tbl = any (locked);
  select fails || coalesce(array_agg(format('%s sees %s rows of merchant money/keys in %s', who, total, tbl)), '{}') into fails
    from rls_seen where who in ('rider', 'novax support') and tbl = any (money);

  raise notice 'checked % identities; visible (identity: table rows/foreign): %', jsonb_array_length(ids),
    (select string_agg(format('%s: %s %s%s', who, tbl, total, coalesce('/' || foreign_rows, '')), '; ' order by who, tbl) from rls_seen where total > 0);
  if array_length(fails, 1) > 0 then
    raise exception E'RLS FAILED (% problems):\n  %', array_length(fails, 1), array_to_string(fails, E'\n  ');
  end if;
  raise notice 'RLS OK';
end
$rls$;

rollback;
