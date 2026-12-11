-- NovaX: the office records an expense for a rider (11 Dec 2026, Aisha: "Haan, minus ho")
-- It goes into the rider's own expenses (nv_rider_expense), so it is taken off
-- what the rider hands over at the next cash handover, exactly like an expense
-- the rider types in the app, and it is settled with that handover.
-- Retry-safe: the same p_key twice saves once.
-- Rollback: drop function public.admin_rider_expense_add(text,uuid,text,numeric,text,date);
begin;
set local lock_timeout = '10s';
create or replace function public.admin_rider_expense_add(p_key text, p_rider uuid, p_category text, p_amount numeric, p_note text, p_date date default null)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare v_cat text; v_br text; v_name text; v jsonb;
begin
  if not public.is_admin() then raise exception 'Only an admin can record a rider expense.'; end if;
  if p_key is null or length(p_key) < 16 or length(p_key) > 200 or p_key ~ '[[:cntrl:]]' then raise exception 'Expense reference is invalid.'; end if;
  select r.branch, r.name into v_br, v_name from public.riders r where r.id = p_rider;
  if not found then raise exception 'That rider was not found.'; end if;
  if exists (select 1 from public.nv_rider_expense e where e.id = p_key) then
    select jsonb_build_object('id', e.id, 'amount', e.amount, 'replayed', true) into v from public.nv_rider_expense e where e.id = p_key and e.rider_id = p_rider;
    if v is null then raise exception 'Expense reference is already used.'; end if;
    return v;
  end if;
  if p_amount is null or p_amount <= 0 or p_amount > 100000 or p_amount <> round(p_amount, 2) then raise exception 'Invalid expense amount.'; end if;
  if length(coalesce(p_note, '')) > 160 then raise exception 'Expense note is too long.'; end if;
  if p_date is not null and (p_date > (now() at time zone 'Asia/Karachi')::date or p_date < (now() at time zone 'Asia/Karachi')::date - 60) then
    raise exception 'Pick a date in the last 60 days.'; end if;
  -- the rider table keeps its own five categories
  v_cat := case when p_category in ('Fuel','Toll','Bike repair','Meal','Other') then p_category
                when p_category ilike '%fuel%' or p_category ilike '%petrol%' then 'Fuel'
                when p_category ilike '%maint%' or p_category ilike '%repair%' then 'Bike repair'
                else 'Other' end;
  insert into public.nv_rider_expense (id, rider_id, category, amount, note, expense_date, status)
  values (p_key, p_rider, v_cat, p_amount,
          coalesce(nullif(btrim(p_note), ''), coalesce(p_category, v_cat)) || ' (office)',
          coalesce(p_date, (now() at time zone 'Asia/Karachi')::date), 'Office recorded');
  return jsonb_build_object('id', p_key, 'amount', p_amount, 'category', v_cat, 'rider', v_name, 'branch', v_br);
end $$;
revoke all on function public.admin_rider_expense_add(text,uuid,text,numeric,text,date) from public, anon;
grant execute on function public.admin_rider_expense_add(text,uuid,text,numeric,text,date) to authenticated;
commit;
