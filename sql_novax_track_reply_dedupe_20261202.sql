-- 2 Dec 2026: customer answers on the tracking page (audit items 79-80).
--  * The same answer sent again within 10 minutes returns the saved one
--    instead of inserting a duplicate (a retry after a lost response).
--  * A "wrong address" answer needs 10+ characters, two words and a letter.
-- Generated from pg_get_functiondef with asserted replacements. Safe to run again.
CREATE OR REPLACE FUNCTION public.public_track_reply(p_token text, p_choice text, p_note text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_id uuid; v_client uuid; v_awb text; v_status text;
  v_note text; v_n int; v_at timestamptz; v_last record;
begin
  if length(btrim(coalesce(p_token, ''))) < 20 then
    return jsonb_build_object('ok', false, 'reason', 'bad_link');
  end if;
  select p.id, p.client_id, p.awb, p.status into v_id, v_client, v_awb, v_status
    from public.parcels p
   where p.tracking_token is not null and p.tracking_token = btrim(p_token)
   limit 1;
  if v_id is null then
    return jsonb_build_object('ok', false, 'reason', 'bad_link');
  end if;
  if p_choice is null or p_choice not in ('home_today','tomorrow','call_first','wrong_address') then
    return jsonb_build_object('ok', false, 'reason', 'bad_choice');
  end if;
  if not (v_status = any(public.nv_customer_reply_statuses())) then
    return jsonb_build_object('ok', false, 'reason', 'closed');
  end if;

  -- Only the address answer carries the customer's own words, and they are
  -- flattened to one plain line of at most 200 characters.
  v_note := null;
  if p_choice = 'wrong_address' then
    v_note := left(nullif(btrim(regexp_replace(regexp_replace(coalesce(p_note, ''), '[[:cntrl:]]+', ' ', 'g'), '\s+', ' ', 'g')), ''), 200);
    -- 2 Dec 2026 (audit item 80): at least 10 characters, two words and a
    -- letter, so "12345678" or "same" is not passed to a rider as an address.
    if v_note is null or char_length(v_note) < 10 or v_note !~ '[[:alpha:]]'
       or array_length(regexp_split_to_array(v_note, '\s+'), 1) < 2 then
      return jsonb_build_object('ok', false, 'reason', 'need_address');
    end if;
  end if;

  -- One writer at a time for a parcel, so the daily limit cannot be raced.
  perform pg_advisory_xact_lock(hashtext('nv_customer_reply:' || v_id::text));
  -- 2 Dec 2026 (audit item 79): the same answer again within 10 minutes is
  -- the same answer, usually a retry after the first reply was lost on a bad
  -- connection. Return the one already saved instead of adding a second.
  select r.choice, r.note, r.created_at into v_last
    from public.nv_customer_replies r
   where r.parcel_id = v_id order by r.created_at desc limit 1;
  if v_last.choice = p_choice and v_last.note is not distinct from v_note
     and v_last.created_at > now() - interval '10 minutes' then
    return jsonb_build_object('ok', true, 'choice', v_last.choice, 'note', v_last.note, 'at', v_last.created_at, 'repeat', true);
  end if;
  select count(*) into v_n
    from public.nv_customer_replies r
   where r.parcel_id = v_id and r.created_at > now() - interval '24 hours';
  if v_n >= 6 then
    return jsonb_build_object('ok', false, 'reason', 'too_many');
  end if;

  -- clock_timestamp(), not now(): two answers in one transaction must still
  -- sort in the order they were given.
  insert into public.nv_customer_replies (parcel_id, client_id, awb, choice, note, parcel_status, created_at)
  values (v_id, v_client, v_awb, p_choice, v_note, v_status, clock_timestamp())
  returning created_at into v_at;

  return jsonb_build_object('ok', true, 'choice', p_choice, 'note', v_note, 'at', v_at);
end
$function$;
