-- Account deletion: what is still left for one merchant (2 Dec 2026, audit item 98).
--   PGPASSFILE=~/.pgpass psql -h aws-1-ap-southeast-2.pooler.supabase.com -p 5432 \
--     -U postgres.rhzunbzbdzicajqtohwp -d postgres -X -v client=<client uuid> -f scripts/account-deletion-check.sql
--
-- Read only. Run it before step 1 of the runbook ("Account deletion runbook"
-- in the NovaX vault), again after every step, and once more at the end. A
-- step that failed half way shows up here as a non-zero line; do that step
-- again (every step is safe to repeat) and re-run this until every
-- "must be 0" line is 0. Only then mark the request completed.
-- Prints counts, never names, phones, addresses or CNIC data.

\set ON_ERROR_STOP on
begin;
set transaction read only;

select 'request' as what, coalesce((select status || ', due ' || to_char(due_at, 'DD Mon YYYY')
         from public.nv_account_deletion_requests where client_id = :'client'::uuid
         order by requested_at desc limit 1), 'NO REQUEST') as value, 'pending until the end' as rule
union all select 'parcels still moving', count(*)::text, 'must be 0 before step 3'
  from public.parcels where client_id = :'client'::uuid
   and status not in ('Delivered', 'Return to shipper', 'Cancelled by client')
union all select 'wallet balance (Rs)', coalesce((select wallet_balance from public.clients where id = :'client'::uuid), 0)::text, 'must be 0 before step 3'
union all select 'withdrawals not paid', count(*)::text, 'must be 0 before step 3'
  from public.withdrawals where client_id = :'client'::uuid and lower(coalesce(status, '')) not in ('paid', 'rejected / cancelled')
union all select 'CNIC photos (client-kyc)', count(*)::text, 'must be 0'
  from storage.objects where bucket_id = 'client-kyc' and name like :'client' || '/%'
union all select 'CNIC record (client_kyc)', count(*)::text, 'must be 0'
  from public.client_kyc where client_id = :'client'::uuid
union all select 'logo (merchant-logos)', count(*)::text, 'must be 0'
  from storage.objects where bucket_id = 'merchant-logos' and name like :'client' || '/%'
union all select 'push phones + queue', ((select count(*) from public.nv_push_devices where client_id = :'client'::uuid)
                                        + (select count(*) from public.nv_push_queue where client_id = :'client'::uuid))::text, 'must be 0'
union all select 'AI conversations, messages, memory', ((select count(*) from public.nv_ai_conversations where client_id = :'client'::uuid)
                                        + (select count(*) from public.nv_ai_messages where client_id = :'client'::uuid)
                                        + (select count(*) from public.nv_ai_memory where client_id = :'client'::uuid))::text, 'must be 0'
union all select 'API keys', count(*)::text, 'must be 0' from public.nv_api_key where client_id = :'client'::uuid
union all select 'store connections + secrets + Shopify shops', ((select count(*) from public.store_connections where client_id = :'client'::uuid)
                                        + (select count(*) from public.store_secrets where client_id = :'client'::uuid)
                                        + (select count(*) from public.nvsh_shop where client_id = :'client'::uuid))::text, 'must be 0'
union all select 'pickup addresses', ((select count(*) from public.pickup_addresses where client_id = :'client'::uuid)
                                        + (select count(*) from public.client_pickup_locations where client_id = :'client'::uuid))::text, 'must be 0'
union all select 'team seats (staff_users)', count(*)::text, 'must be 0' from public.staff_users where client_id = :'client'::uuid
union all select 'logins (auth.users)', count(*)::text, 'must be 0'
  from auth.users u where u.id in (select id from public.profiles where client_id = :'client'::uuid)
union all select 'profiles rows', count(*)::text, 'must be 0' from public.profiles where client_id = :'client'::uuid
union all select 'clients row', coalesce((select case when name ilike 'closed account%' then 'closed (' || coalesce(status, '?') || ')'
                                                   else 'still has the merchant''s details' end
                                          from public.clients where id = :'client'::uuid), 'deleted'), 'closed or deleted'
union all select 'kept on purpose: parcels / invoices / ledger rows',
  (select count(*) from public.parcels where client_id = :'client'::uuid) || ' / ' ||
  (select count(*) from public.invoices where client_id = :'client'::uuid) || ' / ' ||
  (select count(*) from public.wallet_ledger where client_id = :'client'::uuid), 'kept (privacy.html)';

rollback;
