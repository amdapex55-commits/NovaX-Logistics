-- One-off follow-up email (30 Nov 2026) to the 80 newest merchants who opened
-- an account and never booked a parcel (test accounts and merchants whose
-- parcels were deleted left out). Copy approved by Aisha on 30 Nov 2026.
--
-- Part 1 (safe any time): allow the new kind and let the stop link cancel it.
-- Part 2 (only after novax-email-drain with 'follow_up_nov' is deployed):
--   queue the emails. Same rules as the 8 Oct nudges: owner login only, active
--   account, not stopped, email not switched off, never booked, once per
--   merchant ever, and never within 20 hours of another email to that inbox.
--   Rerunning queues nothing twice.
--
-- psql "<connection>" -X -1 -v ON_ERROR_STOP=1 -v part=1 -f <this file>
-- psql "<connection>" -X -1 -v ON_ERROR_STOP=1 -v part=2 -f <this file>

\if :{?part}
\else
  \echo 'set -v part=1 or -v part=2'
  \quit
\endif

select (:'part' = '1') as is_part1 \gset
\if :is_part1

alter table public.nv_email_queue drop constraint if exists nv_email_queue_kind_check;
alter table public.nv_email_queue add constraint nv_email_queue_kind_check check (kind = any (array[
  'recover_refused', 'recover_won', 'recover_launch', 'welcome', 'first_booking', 'payout_paid',
  'cnic_verified', 'cnic_rejected', 'first_parcel_d1', 'first_parcel_d3', 'first_parcel_d7',
  'back_quiet', 'back_tried', 'setup_ready', 'stations_launch', 'flyers_launch', 'reattempt_digest',
  'portal_open', 'rates_launch', 'follow_up_nov']));

create or replace function public.nv_email_reminders_stop(p_token uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
declare v_client uuid;
begin
  update public.nv_email_reminders set stopped_at = coalesce(stopped_at, now())
  where token = p_token returning client_id into v_client;
  if v_client is null then return false; end if;
  -- A reminder still waiting in the queue is not sent either.
  update public.nv_email_queue set state = 'review', last_error = 'reminders_stopped'
  where state = 'pending' and coalesce(lease_until, '-infinity') < now()
    and event_key in ('first_parcel_d1:' || v_client, 'first_parcel_d3:' || v_client,
                      'first_parcel_d7:' || v_client, 'back_quiet:' || v_client,
                      'back_tried:' || v_client, 'setup_ready:' || v_client,
                      'stations_launch:' || v_client, 'flyers_launch:' || v_client, 'rates_launch:' || v_client,
                      'follow_up_nov:' || v_client);
  return true;
end $$;

\else

do $$
declare
  v_now timestamptz := now();
  v_room integer;
  v_token uuid;
  v_n integer := 0;
  r record;
begin
  -- Resend's free plan sends 100 emails a day. Leave room for account emails.
  select 95 - count(*) into v_room from public.nv_email_queue
  where accepted_at > v_now - interval '24 hours' or state = 'pending';

  for r in
    select c.id as client_id, c.name as business, btrim(u.email) as email,
      coalesce(nullif(btrim(u.raw_user_meta_data->>'full_name'), ''),
        nullif(btrim(to_jsonb(p)->>'full_name'), ''), '') as name
    from public.clients c
    join public.profiles p on p.client_id = c.id and p.role::text = 'client'
    join auth.users u on u.id = p.id
    where c.id = any (array[
    '150beb14-0d78-4704-92e9-5b4349b7b061'::uuid,
    '861d50bf-21dc-4a99-b46a-e71a834c2e24'::uuid,
    'dcc29057-fb84-4e05-9edb-1c5143bf8b9c'::uuid,
    '60f610f4-8f4f-4976-ad03-7d790c613591'::uuid,
    'a4d56bf5-b44c-4b57-8128-843276d83104'::uuid,
    'f96d4d7c-feb1-4a50-af69-a582e61ef134'::uuid,
    '5d97b988-91a7-486d-bba2-e7e952bd9f30'::uuid,
    '586787be-af11-4eaa-90c3-87f990ac2a2a'::uuid,
    'de8e685e-dea2-40e8-bc73-44a26960d515'::uuid,
    'daf53e57-153b-4623-8e91-d83b536515f7'::uuid,
    'b50a1da5-4ef7-4783-80df-1f495ce70e09'::uuid,
    '78262243-434f-4b1d-98d0-d34b3e0a97af'::uuid,
    '5141fd89-e5b3-47a2-aad8-d6e460daa5a1'::uuid,
    '4d9b1afa-3d48-4bf5-bbec-7f869af33250'::uuid,
    '647e0917-e12e-4460-b58e-47a5dcf1b632'::uuid,
    'edd9ecd0-0d3c-410d-906b-e29eb86db5b7'::uuid,
    '91b6bb0f-1b97-42e0-a805-ff43691627f6'::uuid,
    '81db2f45-0ace-43fc-8591-f84ebba37077'::uuid,
    '7efd7511-7d3c-4b2f-95ee-db959279f319'::uuid,
    'aaee9862-b845-41a8-a640-40651dec2a35'::uuid,
    'd0e79e3a-79ba-415f-967c-745a3157419a'::uuid,
    'd3932add-8806-443f-a3b1-2f57d8942740'::uuid,
    '5aed8ad1-d048-4171-befe-cfc6dcae6c10'::uuid,
    '8131ceed-3550-40ca-83f1-d54fdcd398f8'::uuid,
    '69f5deeb-7ff5-4e2b-9ef2-51120195bd0f'::uuid,
    'ee6a0ea5-6c54-4eb7-bbb3-a29fa389a21c'::uuid,
    '06670311-8fa0-437d-aa0b-bb36e8c4d99c'::uuid,
    '3c4a7b85-f72f-4b85-bbca-8d3bbdcbaae8'::uuid,
    'e8bf83cb-c194-4298-8e03-a4e179cd6ed5'::uuid,
    'e92cec46-44bd-44c0-aaf6-be5e69e1959c'::uuid,
    '584b9ae7-ffab-4843-9875-888e6875bef5'::uuid,
    'c2b8ae3b-cca4-4701-991c-e13eca3bb50b'::uuid,
    'f9965984-7315-41c7-a2b0-e05597416bff'::uuid,
    'ed1a94eb-14e7-4faf-a88e-507a5c5d021e'::uuid,
    '72750ef2-8538-4601-a22a-8d9a091386d8'::uuid,
    '2ca6a195-6fab-424e-a352-8dd6c764db23'::uuid,
    '9d9f8fb7-4da7-4f76-aff6-fa3eab140fd3'::uuid,
    'f9f5cacd-70dd-4411-b4ef-c0e76c7fc0d5'::uuid,
    '873f7533-8c8b-4d89-9136-d92e73b46283'::uuid,
    '63b12609-0b14-4ce0-b0da-233459318da4'::uuid,
    'db806431-df04-470e-aa73-72cfc7082b06'::uuid,
    '87910722-0a66-4dbf-a888-8a7e911b42a4'::uuid,
    '3d9a3c1b-436e-4006-9a7c-c7b32c883ba7'::uuid,
    'd2485e75-dde9-446a-a0ab-c5db158df20f'::uuid,
    'b26b3792-bdb8-4353-a077-9669b5a4115b'::uuid,
    'b1262c37-b854-47d3-913b-fc569e39a434'::uuid,
    '1832a552-c055-4008-aa5d-f091d2fd3ccb'::uuid,
    'c521cfb0-6a3c-4173-9e2a-047199b80575'::uuid,
    'd789247a-6eee-40fb-9810-8d32a002aea0'::uuid,
    '48e80869-9e21-4cd7-909e-c20e31abb05e'::uuid,
    '7fe708de-1d29-404b-b209-2f5c3537cc9e'::uuid,
    '28a1472f-f613-4b14-9aa8-bc6362a05fc1'::uuid,
    '53825cb6-bda7-4452-94b3-2fd3e3236851'::uuid,
    '918d19ce-0543-48d4-9cde-1106b05e8685'::uuid,
    'cbe3b25a-2178-4b5d-be3b-43910fe72ba3'::uuid,
    '4345f164-31be-416f-89ad-fc0dbde35dc0'::uuid,
    'c98afea5-c72d-48ec-86d4-336306365d0d'::uuid,
    '6803a895-e1e1-4b6f-9219-2b6559dcd7aa'::uuid,
    '6ee649de-6d49-472c-9c65-187fb34e4a62'::uuid,
    '9ca3ea70-75b6-4fe7-a98b-e1c9bdc613e7'::uuid,
    '354bfe7b-8b71-4133-9b1f-795ba3ff7cb7'::uuid,
    '2b559eb5-0e61-4489-9b76-f6e63cc5c6f0'::uuid,
    'a58e9bce-137f-41dc-bd18-cabd490b4691'::uuid,
    '9a973a3c-9ccc-4d9d-8790-6c389fb6102f'::uuid,
    'bb03dbc7-d2b3-4ab1-9a4a-87b7030aef73'::uuid,
    'c00f8a08-d6a1-4af0-b396-99b5958a4eef'::uuid,
    'e64dd4f4-a618-442f-98bc-10441616dd93'::uuid,
    'cd4d2060-5012-4992-ab08-13f924b65bdb'::uuid,
    'e480b52b-f10c-4fe9-9ec6-89fd31b093c7'::uuid,
    '4069199e-afa4-466a-ac1c-480d79c0065b'::uuid,
    '44c066ad-088d-4520-979a-d5ed977166ae'::uuid,
    'ce7231de-5e5d-4103-8457-31e3ffa0a64b'::uuid,
    'eac2b0d3-bccb-4016-b53c-c6330ebbb3ea'::uuid,
    'abab912c-92a1-4d62-a518-1ed09dd41b16'::uuid,
    '16eaeaa4-1a3b-4248-a181-0d73622a06ab'::uuid,
    '5de14e3c-3111-4c7c-9411-8bfcd53dd5e8'::uuid,
    '9ebb3be8-4694-4c79-9bcc-3442ae6ef6ec'::uuid,
    'd21176c8-ddfb-4c66-a96b-e7e27ee019ce'::uuid,
    '93e4bc91-33a8-416b-9d4f-3bdc2064673f'::uuid,
    'ba99eb02-a621-411e-b46b-258cd9f0ff3a'::uuid])
      and lower(coalesce(c.status, 'active')) = 'active'
      and u.email ~ '^[^[:space:]<>@,;]+@[^[:space:]<>@,;]+[.][^[:space:]<>@,;]+$'
      and lower(u.email) = lower(public.nv_email_owner(c.id))
      and not exists (select 1 from public.parcels x where x.client_id = c.id)
      and not exists (select 1 from public.nv_email_reminders s
                      where s.client_id = c.id and s.stopped_at is not null)
      and not exists (select 1 from public.client_notification_prefs n
                      where n.client_id = c.id and n.email_enabled is false)
      and not exists (select 1 from public.nv_email_milestones m
                      where m.event_key = 'follow_up_nov:' || c.id)
      and not exists (select 1 from public.nv_email_queue q
                      where q.event_key = 'follow_up_nov:' || c.id)
      and not exists (select 1 from public.nv_email_queue q
                      where lower(btrim(q.recipient)) = lower(btrim(u.email))
                        and q.created_at > v_now - interval '20 hours')
    order by c.created_at desc
  loop
    exit when v_n >= v_room;
    insert into public.nv_email_reminders(client_id) values (r.client_id)
      on conflict (client_id) do nothing;
    select token into v_token from public.nv_email_reminders where client_id = r.client_id;
    perform public.nv_email_enqueue('follow_up_nov:' || r.client_id, 'follow_up_nov', r.email,
      jsonb_strip_nulls(jsonb_build_object('name', nullif(r.name, ''), 'business', r.business, 'token', v_token)));
    v_n := v_n + 1;
  end loop;
  raise notice 'queued % follow-up emails (room was %)', v_n, v_room;
end $$;

\endif
