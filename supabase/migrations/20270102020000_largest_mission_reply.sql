-- An open call of a mission is held at the most it can cost. The longest answer of a mission has 28,000 tokens (16,000 of
-- text and 12,000 of thought: LARGEST_MISSION_REPLY in lib/missions/request-budget.ts), and only 24,000 of them were held
-- at the price of an answer, so the plan of a game could begin with a few cents less room than it can cost.
begin;
do $changes$
declare body text:=pg_get_functiondef('public.project_call_cost(text,bigint,jsonb,jsonb,numeric)'::regprocedure);
begin
 if position('then 28000 else 20000 end reply' in body)>0 then return; end if;
 if position('then 24000 else 20000 end reply' in body)=0 then raise exception 'project_call_cost changed'; end if;
 execute replace(body,'then 24000 else 20000 end reply','then 28000 else 20000 end reply');
end $changes$;
commit;
