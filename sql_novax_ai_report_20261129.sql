-- 29 Nov 2026: report an AI answer (Google Play AI-generated content rule).
-- nv-ai-report.js sends the question and the answer; each report becomes an
-- Ops issue the office already sees. Public on purpose (visitors and parcel
-- customers have no account), so lengths are capped and the hour is capped.
-- Safe to run again.
create or replace function public.nv_ai_report(p_surface text, p_question text, p_answer text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_client uuid; v_name text;
  v_answer text := left(btrim(coalesce(p_answer, '')), 3000);
  v_question text := left(btrim(coalesce(p_question, '')), 1000);
begin
  if p_surface is null or p_surface not in ('site','tracking','merchant') or v_answer = '' then
    return jsonb_build_object('ok', false);
  end if;
  if (select count(*) from public.operations_issues
       where meta->>'kind' = 'ai_report' and created_at > now() - interval '1 hour') >= 30 then
    return jsonb_build_object('ok', false, 'busy', true);
  end if;
  if auth.uid() is not null then
    begin v_client := public.my_client_id(); exception when others then v_client := null; end;
  end if;
  if v_client is not null then select name into v_name from public.clients where id = v_client; end if;
  insert into public.operations_issues (branch, urgency, problem, meta)
  values ('AI reports', 'normal',
          'AI answer reported (' || p_surface || coalesce(', ' || v_name, '') || ') '
            || to_char(clock_timestamp() at time zone 'Asia/Karachi', 'DD Mon HH24:MI:SS') || ': "' || left(v_answer, 300) || '"'
            || case when v_question <> '' then ' | asked: "' || left(v_question, 200) || '"' else '' end,
          jsonb_build_object('kind', 'ai_report', 'surface', p_surface, 'client_id', v_client,
                             'question', v_question, 'answer', v_answer))
  on conflict do nothing;
  return jsonb_build_object('ok', true);
end $$;
revoke all on function public.nv_ai_report(text, text, text) from public;
grant execute on function public.nv_ai_report(text, text, text) to anon, authenticated;
