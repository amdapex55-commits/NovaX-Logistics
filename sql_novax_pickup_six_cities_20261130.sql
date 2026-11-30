-- 30 Nov 2026: NovaX now collects from six cities.
-- Karachi, Lahore, Islamabad, Rawalpindi, Multan, Faisalabad.
-- Until now nv_signup_provision turned any other sign-up city into Karachi,
-- so a Multan or Faisalabad shop would get a Karachi pickup city.
-- Run once:
--   psql "$NOVAX_DB" -v ON_ERROR_STOP=1 -f sql_novax_pickup_six_cities_20261130.sql
-- Safe to re-run: on a second run it reports "already six cities".
do $$
declare
  d   text := pg_get_functiondef('public.nv_signup_provision'::regproc);
  old text := $q$if v_city not in ('Karachi','Lahore','Islamabad','Rawalpindi') then$q$;
  new text := $q$if v_city not in ('Karachi','Lahore','Islamabad','Rawalpindi','Multan','Faisalabad') then$q$;
  n   int;
begin
  if position(new in d) > 0 then
    raise notice 'nv_signup_provision: already six cities';
    return;
  end if;
  n := (length(d) - length(replace(d, old, ''))) / length(old);
  if n <> 1 then
    raise exception 'nv_signup_provision: expected the four-city check once, found %', n;
  end if;
  d := replace(d, old, new);
  d := replace(d, '-- Only the four cities NovaX actually collects from.', '-- Only the six cities NovaX actually collects from (Multan and Faisalabad since 30 Nov 2026).');
  execute d;
  raise notice 'nv_signup_provision: now accepts Multan and Faisalabad';
end $$;
