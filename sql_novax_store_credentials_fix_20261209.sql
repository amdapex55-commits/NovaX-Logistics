-- 9 Dec 2026: "Save connection" for WooCommerce and "Your own website (API)" failed with
--   column reference "intake_token" is ambiguous   (ticket TKT-000325, Haya Wears)
-- Both functions RETURN TABLE(intake_token, webhook_secret), and those output names collide
-- with the store_secrets columns read inside. Fixed by qualifying the columns.
-- A second fault sat right behind it: gen_random_bytes lives in the extensions schema and the
-- functions' search_path is public only, so a first-time connection could never be created.
-- Now extensions.gen_random_bytes. Nothing else changes; grants are kept by CREATE OR REPLACE.
begin;
CREATE OR REPLACE FUNCTION public.client_set_store_credentials(p_platform text, p_store_url text, p_consumer_key text, p_consumer_secret text)
 RETURNS TABLE(intake_token text, webhook_secret text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_client_id uuid;
  v_intake_token text;
  v_webhook_secret text;
begin
  v_client_id := my_client_id();
  if v_client_id is null then
    raise exception 'No client account found for this login.';
  end if;

  if p_platform is null or p_store_url is null or p_consumer_key is null or p_consumer_secret is null then
    raise exception 'Store URL, consumer key, and consumer secret are all required.';
  end if;
  -- Any seat could replace the store connection; only an Owner may now.
  if not public.is_client_owner_seat() then
    raise exception 'Only the workspace Owner can connect a store.' using errcode = '42501';
  end if;
  -- NovaX's servers call this address, so it must be a public https site.
  if p_platform in ('woocommerce', 'web') and not public.nv_public_https_url(p_store_url) then
    raise exception 'Use your store''s public https address, like https://yourstore.com.';
  end if;

  select s.intake_token, s.webhook_secret into v_intake_token, v_webhook_secret
    from public.store_secrets s where s.client_id = v_client_id and s.platform = p_platform;

  if v_intake_token is null then
    v_intake_token := encode(extensions.gen_random_bytes(24), 'hex');
    v_webhook_secret := encode(extensions.gen_random_bytes(32), 'hex');
    insert into public.store_secrets (client_id, platform, store_url, consumer_key, consumer_secret, webhook_secret, intake_token)
    values (v_client_id, p_platform, p_store_url, p_consumer_key, p_consumer_secret, v_webhook_secret, v_intake_token);
  else
    update public.store_secrets
      set store_url = p_store_url, consumer_key = p_consumer_key, consumer_secret = p_consumer_secret, updated_at = now()
      where client_id = v_client_id and platform = p_platform;
  end if;

  if exists (select 1 from public.store_connections where client_id = v_client_id and platform = p_platform) then
    update public.store_connections
      set store_url = p_store_url, connected = true,
          meta = coalesce(meta, '{}'::jsonb) || jsonb_build_object('hasCreds', true, 'connectedAt', now()::text)
      where client_id = v_client_id and platform = p_platform;
  else
    insert into public.store_connections (client_id, platform, store_url, connected, meta)
    values (v_client_id, p_platform, p_store_url, true, jsonb_build_object('hasCreds', true, 'connectedAt', now()::text));
  end if;

  return query select v_intake_token, v_webhook_secret;
end;
$function$;

CREATE OR REPLACE FUNCTION public.admin_set_store_credentials(p_client_id uuid, p_platform text, p_store_url text, p_consumer_key text, p_consumer_secret text)
 RETURNS TABLE(intake_token text, webhook_secret text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_intake_token text;
  v_webhook_secret text;
begin
  if not is_admin() then
    raise exception 'Only admins can configure store integrations.';
  end if;

  if p_client_id is null or p_store_url is null or p_consumer_key is null or p_consumer_secret is null then
    raise exception 'client, store URL, consumer key, and consumer secret are all required.';
  end if;

  select s.intake_token, s.webhook_secret into v_intake_token, v_webhook_secret
    from public.store_secrets s where s.client_id = p_client_id and s.platform = p_platform;

  if v_intake_token is null then
    v_intake_token := encode(extensions.gen_random_bytes(24), 'hex');
    v_webhook_secret := encode(extensions.gen_random_bytes(32), 'hex');
    insert into public.store_secrets (client_id, platform, store_url, consumer_key, consumer_secret, webhook_secret, intake_token)
    values (p_client_id, p_platform, p_store_url, p_consumer_key, p_consumer_secret, v_webhook_secret, v_intake_token);
  else
    update public.store_secrets
      set store_url = p_store_url, consumer_key = p_consumer_key, consumer_secret = p_consumer_secret, updated_at = now()
      where client_id = p_client_id and platform = p_platform;
  end if;

  if exists (select 1 from public.store_connections where client_id = p_client_id and platform = p_platform) then
    update public.store_connections
      set store_url = p_store_url, connected = true,
          meta = coalesce(meta, '{}'::jsonb) || jsonb_build_object('hasCreds', true, 'connectedAt', now()::text)
      where client_id = p_client_id and platform = p_platform;
  else
    insert into public.store_connections (client_id, platform, store_url, connected, meta)
    values (p_client_id, p_platform, p_store_url, true, jsonb_build_object('hasCreds', true, 'connectedAt', now()::text));
  end if;

  return query select v_intake_token, v_webhook_secret;
end;
$function$;

-- Check: both functions now carry the fix.
select proname, prosrc like '%s.intake_token%' as qualified, prosrc like '%extensions.gen_random_bytes%' as pgcrypto
  from pg_proc where proname in ('client_set_store_credentials','admin_set_store_credentials');
commit;
