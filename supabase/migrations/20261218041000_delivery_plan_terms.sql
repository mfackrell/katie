begin;

-- General delivery authorization, part 2: the server sends a delivery-plan-v1.
-- SQL validates it (shape, bounds, arithmetic, verified prices) and derives
-- everything that touches a ledger. One rule for every ledger:
--   next = greatest(current, already consumed + plan maximum for that ledger).

create or replace function public.developer_delivery_integer(p_value jsonb)
 returns bigint language sql immutable set search_path to 'public','pg_temp' as $function$
 select case when jsonb_typeof(p_value)='number' and p_value::text~'^[0-9]{1,15}$' then (p_value::text)::bigint else null end;
$function$;

create or replace function public.developer_delivery_money(p_value jsonb)
 returns numeric language sql immutable set search_path to 'public','pg_temp' as $function$
 select case when jsonb_typeof(p_value)='string' and (p_value#>>'{}')~'^(0|[1-9][0-9]{0,17})$' then (p_value#>>'{}')::numeric else null end;
$function$;

create or replace function public.developer_delivery_absent(p_value jsonb)
 returns boolean language sql immutable set search_path to 'public','pg_temp' as $function$
 select p_value is null or p_value='null'::jsonb;
$function$;

create or replace function public.developer_delivery_stage(p_plan jsonb,p_id text)
 returns jsonb language sql immutable set search_path to 'public','pg_temp' as $function$
 select x from jsonb_array_elements(case when jsonb_typeof(p_plan->'stages')='array' then p_plan->'stages' else '[]'::jsonb end) x
 where x->>'id'=p_id limit 1;
$function$;

-- Refuses anything that is not an internally consistent delivery-plan-v1
-- bound to this checkpoint, this account model and the verified prices.
create or replace function public.developer_delivery_plan_check(p_plan jsonb,p_context jsonb,p_checkpoint jsonb,p_checkpoint_sha text)
 returns void language plpgsql stable set search_path to 'public','pg_temp' as $function$
declare phase text; ph jsonb; stage jsonb; ids text[]; i integer; position integer; previous integer:=0;
 native jsonb:=p_plan->'native'; rounds jsonb:=p_plan#>'{native,rounds}'; totals jsonb:=p_plan->'totals';
 platform jsonb:=p_context->'platform'; reservation bigint; calls bigint:=0; tokens bigint:=0; c bigint; t bigint;
 completion jsonb; management jsonb; assessment jsonb; exposure numeric:=0; floor_seconds bigint; role text; price numeric;
 role_tokens bigint; stage_tokens bigint:=0; stage_calls bigint:=0;
 known constant text[]:=array['completion','management','assessment','delivery','release'];
begin
 if jsonb_typeof(p_plan) is distinct from 'object' or p_plan->>'kind' is distinct from 'delivery-plan-v1' then
  raise exception 'DELIVERY_PLAN_INVALID: %',jsonb_build_object('path','kind','reason','delivery-plan-v1 required'); end if;
 if exists(select 1 from jsonb_object_keys(p_plan) k where k not in ('kind','policyDigest','basis','native','stages','window','contingency','totals'))
  or (select count(*) from jsonb_object_keys(p_plan))<>8 then
  raise exception 'DELIVERY_PLAN_INVALID: %',jsonb_build_object('path','','reason','exactly the delivery-plan-v1 keys are required'); end if;
 if coalesce(p_plan->>'policyDigest','')!~'^[a-f0-9]{64}$' then
  raise exception 'DELIVERY_PLAN_INVALID: %',jsonb_build_object('path','policyDigest','reason','sha256 hex required'); end if;
 reservation:=(platform->>'maxReservationTokens')::bigint;
 -- Immutable basis: this checkpoint and exactly the verified registry prices.
 if jsonb_typeof(p_plan->'basis') is distinct from 'object'
  or jsonb_typeof(p_plan#>'{basis,checkpoint}') is distinct from 'object'
  or jsonb_typeof(p_plan#>'{basis,change}') is distinct from 'object'
  or jsonb_typeof(p_plan#>'{basis,observed}') is distinct from 'object' then
  raise exception 'DELIVERY_PLAN_INVALID: %',jsonb_build_object('path','basis','reason','checkpoint, change, observed and prices are required'); end if;
 if p_plan#>>'{basis,checkpoint,runId}' is distinct from p_checkpoint->>'runId'
  or p_plan#>>'{basis,checkpoint,sourceCommit}' is null
  or p_plan#>>'{basis,checkpoint,sourceCommit}' not in (coalesce(p_checkpoint_sha,''),coalesce(p_checkpoint->>'completedCheckpointSha',''))
  or length(coalesce(p_plan#>>'{basis,checkpoint,nextAction}','')) not between 1 and 64
  or public.developer_delivery_integer(p_plan#>'{basis,checkpoint,repairIteration}') is null then
  raise exception 'DELIVERY_PLAN_INVALID: %',jsonb_build_object('path','basis.checkpoint','reason','plan is not derived from this authenticated checkpoint'); end if;
 if p_context->'prices' is null or jsonb_typeof(p_context->'prices') is distinct from 'object'
  or p_plan#>'{basis,prices}' is distinct from p_context->'prices' then
  raise exception 'DELIVERY_PLAN_INVALID: %',jsonb_build_object('path','basis.prices','reason','prices must equal the verified registry values'); end if;
 -- Native work: per-phase-instance caps over bounded rounds.
 if jsonb_typeof(native) is distinct from 'object' or native->>'model' is distinct from p_context#>>'{account,model}' then
  raise exception 'DELIVERY_PLAN_INVALID: %',jsonb_build_object('path','native.model','reason','model must be the developer account model'); end if;
 if jsonb_typeof(native->'phases') is distinct from 'object'
  or (select count(*) from jsonb_object_keys(native->'phases'))<>4 then
  raise exception 'DELIVERY_PLAN_INVALID: %',jsonb_build_object('path','native.phases','reason','implementation, repair, review and final_review are required'); end if;
 if public.developer_delivery_integer(rounds->'expectedRepairs') is null or public.developer_delivery_integer(rounds->'contingencyRepairs') is null
  or public.developer_delivery_integer(rounds->'maxRepairs') is null or public.developer_delivery_integer(rounds->'maxReviews') is null
  or (rounds->>'maxRepairs')::bigint<>(rounds->>'expectedRepairs')::bigint+(rounds->>'contingencyRepairs')::bigint
  or (rounds->>'maxRepairs')::bigint>1000 or (rounds->>'maxReviews')::bigint>1000 then
  raise exception 'DELIVERY_PLAN_INVALID: %',jsonb_build_object('path','native.rounds','reason','maxRepairs must equal expectedRepairs plus contingencyRepairs'); end if;
 foreach phase in array array['implementation','repair','review','final_review'] loop
  ph:=native->'phases'->phase; c:=public.developer_delivery_integer(ph->'maxCalls'); t:=public.developer_delivery_integer(ph->'maxTokens');
  if c is null or t is null or (c=0)<>(t=0) or t>c*reservation or c>(platform->>'maxCalls')::bigint then
   raise exception 'DELIVERY_PLAN_INVALID: %',jsonb_build_object('path','native.phases.'||phase,'reason','integer caps required; a call reserves at most the platform reservation'); end if;
  i:=case phase when 'repair' then (rounds->>'maxRepairs')::integer when 'review' then (rounds->>'maxReviews')::integer else 1 end;
  calls:=calls+c*i; tokens:=tokens+t*i;
 end loop;
 if public.developer_delivery_integer(native->'maxCalls') is distinct from calls or public.developer_delivery_integer(native->'maxTokens') is distinct from tokens
  or calls<1 or tokens<1 then
  raise exception 'DELIVERY_PLAN_INVALID: %',jsonb_build_object('path','native.maxCalls','reason','native totals must equal the phase caps over the bounded rounds','expectedCalls',calls,'expectedTokens',tokens); end if;
 if public.developer_delivery_integer(native->'maxDispatches') is null
  or (native->>'maxDispatches')::bigint not between 1 and (platform->>'maxDispatches')::bigint
  or public.developer_delivery_integer(native#>'{run,timeoutSeconds}') is null or (native#>>'{run,timeoutSeconds}')::bigint<60 then
  raise exception 'DELIVERY_PLAN_INVALID: %',jsonb_build_object('path','native.maxDispatches','reason','bounded dispatches and a run timeout of at least 60 seconds are required'); end if;
 -- Stages after native READY, each at most once and in execution order.
 if jsonb_typeof(p_plan->'stages') is distinct from 'array' then
  raise exception 'DELIVERY_PLAN_INVALID: %',jsonb_build_object('path','stages','reason','array required'); end if;
 for i in 0..jsonb_array_length(p_plan->'stages')-1 loop
  stage:=p_plan->'stages'->i; position:=array_position(known,stage->>'id');
  if position is null or position<=previous then
   raise exception 'DELIVERY_PLAN_INVALID: %',jsonb_build_object('path','stages.'||i,'reason','unknown, repeated or out-of-order stage'); end if;
  previous:=position;
 end loop;
 completion:=public.developer_delivery_stage(p_plan,'completion');
 management:=public.developer_delivery_stage(p_plan,'management');
 assessment:=public.developer_delivery_stage(p_plan,'assessment');
 if completion is not null then
  if public.developer_delivery_integer(completion#>'{calls,expected}') is null or public.developer_delivery_integer(completion#>'{calls,max}') is null
   or public.developer_delivery_integer(completion->'tokensPerCall') is null or public.developer_delivery_integer(completion->'maxTokens') is null
   or (completion#>>'{calls,expected}')::bigint>(completion#>>'{calls,max}')::bigint
   or (completion->>'tokensPerCall')::bigint>reservation
   or (completion->>'maxTokens')::bigint<>(completion#>>'{calls,max}')::bigint*(completion->>'tokensPerCall')::bigint
   or ((completion#>>'{calls,max}')::bigint=0)<>((completion->>'maxTokens')::bigint=0) then
   raise exception 'DELIVERY_PLAN_INVALID: %',jsonb_build_object('path','stages.completion','reason','maxTokens must equal calls.max times tokensPerCall'); end if;
  stage_tokens:=stage_tokens+(completion->>'maxTokens')::bigint; stage_calls:=stage_calls+(completion#>>'{calls,max}')::bigint;
 end if;
 if management is not null then
  if public.developer_delivery_integer(management#>'{turns,expected}') is null or public.developer_delivery_integer(management#>'{turns,max}') is null
   or public.developer_delivery_integer(management->'tokensPerTurn') is null or public.developer_delivery_integer(management->'maxTokens') is null
   or public.developer_delivery_integer(management->'missionSlots') is null
   or (management#>>'{turns,expected}')::bigint>(management#>>'{turns,max}')::bigint
   or (management->>'maxTokens')::bigint<>(management#>>'{turns,max}')::bigint*(management->>'tokensPerTurn')::bigint
   or ((management#>>'{turns,max}')::bigint=0)<>((management->>'maxTokens')::bigint=0)
   or (management->>'missionSlots')::bigint<(management#>>'{turns,max}')::bigint
   or (management->>'missionSlots')::bigint>(platform->>'maxCalls')::bigint then
   raise exception 'DELIVERY_PLAN_INVALID: %',jsonb_build_object('path','stages.management','reason','maxTokens must equal turns.max times tokensPerTurn and every turn needs a mission slot'); end if;
  -- The scheduler gives every management mission this allowance whatever the
  -- plan says, so a smaller per-turn cap would not bound a turn.
  if (management#>>'{turns,max}')::bigint>0 and (management->>'tokensPerTurn')::bigint<(platform->>'managementMissionTokens')::bigint then
   raise exception 'DELIVERY_PLAN_INVALID: %',jsonb_build_object('path','stages.management.tokensPerTurn','reason','a turn is bounded by the management mission allowance',
    'minimumTokensPerTurn',(platform->>'managementMissionTokens')::bigint); end if;
  if (management->>'maxTokens')::bigint>0 and public.developer_delivery_absent(p_context#>'{prices,management}') then
   raise exception 'DELIVERY_PLAN_INVALID: %',jsonb_build_object('path','stages.management','reason','no verified management model price'); end if;
  stage_tokens:=stage_tokens+(management->>'maxTokens')::bigint; stage_calls:=stage_calls+(management#>>'{turns,max}')::bigint;
 end if;
 if assessment is not null then
  if public.developer_delivery_integer(assessment#>'{calls,expected}') is null or public.developer_delivery_integer(assessment#>'{calls,max}') is null
   or public.developer_delivery_integer(assessment->'tokensPerCall') is null or public.developer_delivery_integer(assessment->'maxTokens') is null
   or public.developer_delivery_integer(assessment->'missionSlots') is null
   or (assessment#>>'{calls,expected}')::bigint>(assessment#>>'{calls,max}')::bigint
   or (assessment->>'tokensPerCall')::bigint>reservation
   or (assessment->>'maxTokens')::bigint<>(assessment#>>'{calls,max}')::bigint*(assessment->>'tokensPerCall')::bigint
   or ((assessment#>>'{calls,max}')::bigint=0)<>((assessment->>'maxTokens')::bigint=0)
   or ((assessment#>>'{calls,max}')::bigint>0 and (assessment->>'missionSlots')::bigint<1)
   or (assessment->>'missionSlots')::bigint>(platform->>'maxCalls')::bigint then
   raise exception 'DELIVERY_PLAN_INVALID: %',jsonb_build_object('path','stages.assessment','reason','maxTokens must equal calls.max times tokensPerCall and assessment needs a mission slot'); end if;
  stage_tokens:=stage_tokens+(assessment->>'maxTokens')::bigint; stage_calls:=stage_calls+(assessment#>>'{calls,max}')::bigint;
 end if;
 stage:=public.developer_delivery_stage(p_plan,'release');
 if stage is not null and coalesce(stage->>'target','') not in ('production','preview') then
  raise exception 'DELIVERY_PLAN_INVALID: %',jsonb_build_object('path','stages.release.target','reason','production or preview required'); end if;
 -- Window: starts at the authenticated owner commit; must hold one whole run
 -- plus the longest admission estimate the worker contracts enforce.
 floor_seconds:=coalesce((p_context#>>'{organization,smartEstimateFloorSeconds}')::bigint,0);
 if public.developer_delivery_integer(p_plan#>'{window,seconds}') is null
  or (p_plan#>>'{window,seconds}')::bigint not between (platform->>'minDurationSeconds')::bigint and (platform->>'maxDurationSeconds')::bigint
  or (p_plan#>>'{window,seconds}')::bigint<(native#>>'{run,timeoutSeconds}')::bigint+floor_seconds then
  raise exception 'DELIVERY_PLAN_INVALID: %',jsonb_build_object('path','window.seconds','reason','window must hold one run plus the worker admission estimate',
    'minimumSeconds',(native#>>'{run,timeoutSeconds}')::bigint+floor_seconds); end if;
 if jsonb_typeof(p_plan->'contingency') is distinct from 'object'
  or jsonb_typeof(p_plan#>'{contingency,statement}') is distinct from 'string'
  or length(btrim(p_plan#>>'{contingency,statement}')) not between 1 and 600
  or public.developer_delivery_integer(p_plan#>'{contingency,repairs}') is distinct from (rounds->>'contingencyRepairs')::bigint
  or public.developer_delivery_integer(p_plan#>'{contingency,managementTurns}') is null
  or (p_plan#>>'{contingency,managementTurns}')::bigint>coalesce((management#>>'{turns,max}')::bigint,0) then
  raise exception 'DELIVERY_PLAN_INVALID: %',jsonb_build_object('path','contingency','reason','statement and the contingency actually contained in the bounds are required'); end if;
 -- Totals are recomputed here; a tampered total is refused.
 for role,role_tokens in select * from (values ('native',tokens),('completion',coalesce((completion->>'maxTokens')::bigint,0)),
   ('management',coalesce((management->>'maxTokens')::bigint,0)),('assessment',coalesce((assessment->>'maxTokens')::bigint,0))) v(role,role_tokens) loop
  if role_tokens>0 then
   price:=public.developer_delivery_money(p_context#>array['prices',role,'maximum','ledgerMicrousdPerMillion']);
   if price is null or price<=0 then
    raise exception 'DELIVERY_PLAN_INVALID: %',jsonb_build_object('path','basis.prices.'||role,'reason','no verified price for a role the plan uses'); end if;
   exposure:=exposure+ceil(role_tokens::numeric*price/1000000);
  end if;
 end loop;
 if public.developer_delivery_integer(totals->'maxTokens') is distinct from tokens+stage_tokens
  or public.developer_delivery_integer(totals->'maxCalls') is distinct from calls+stage_calls
  or public.developer_delivery_money(totals->'maxExposureMicrousd') is distinct from exposure
  or public.developer_delivery_money(totals->'expectedMicrousd') is null
  or public.developer_delivery_money(totals->'expectedMicrousd')>exposure then
  raise exception 'DELIVERY_PLAN_INVALID: %',jsonb_build_object('path','totals','reason','totals differ from the plan arithmetic',
    'expectedMaxTokens',tokens+stage_tokens,'expectedMaxCalls',calls+stage_calls,'expectedMaxExposureMicrousd',exposure::text); end if;
 if tokens+stage_tokens>(platform->>'maxCumulativeTokens')::bigint or calls+stage_calls>(platform->>'maxCalls')::bigint then
  raise exception 'DELIVERY_PLAN_INVALID: %',jsonb_build_object('path','totals','reason','plan exceeds the platform maxima'); end if;
end $function$;

-- Per-ledger requirement of a plan against a ledger state (see
-- developer_delivery_state). Pure: no table is read here.
create or replace function public.developer_delivery_requirements(p_state jsonb,p_plan jsonb)
 returns jsonb language plpgsql immutable set search_path to 'public','pg_temp' as $function$
declare rows jsonb:='[]'::jsonb; l jsonb:=p_state#>'{account,limits}'; acct jsonb:=p_state->'account';
 project jsonb:=p_state->'project'; org jsonb:=p_state->'organization'; n jsonb; c jsonb;
 completion jsonb:=public.developer_delivery_stage(p_plan,'completion');
 management jsonb:=public.developer_delivery_stage(p_plan,'management');
 assessment jsonb:=public.developer_delivery_stage(p_plan,'assessment');
 n_calls bigint:=(p_plan#>>'{native,maxCalls}')::bigint; n_tok bigint:=(p_plan#>>'{native,maxTokens}')::bigint;
 c_calls bigint:=coalesce((completion#>>'{calls,max}')::bigint,0); c_tok bigint:=coalesce((completion->>'maxTokens')::bigint,0);
 m_tok bigint:=coalesce((management->>'maxTokens')::bigint,0); m_slots bigint:=coalesce((management->>'missionSlots')::bigint,0);
 a_calls bigint:=coalesce((assessment#>>'{calls,max}')::bigint,0); a_tok bigint:=coalesce((assessment->>'maxTokens')::bigint,0);
 a_slots bigint:=coalesce((assessment->>'missionSlots')::bigint,0);
 price_n numeric:=coalesce((p_plan#>>'{basis,prices,native,maximum,ledgerMicrousdPerMillion}')::numeric,0);
 price_c numeric:=coalesce((p_plan#>>'{basis,prices,completion,maximum,ledgerMicrousdPerMillion}')::numeric,0);
 price_a numeric:=coalesce((p_plan#>>'{basis,prices,assessment,maximum,ledgerMicrousdPerMillion}')::numeric,0);
 price_m numeric:=coalesce((p_plan#>>'{basis,prices,management,maximum,ledgerMicrousdPerMillion}')::numeric,0);
 cc bigint; ct bigint; ac bigint; atk bigint; dc bigint; dt bigint; cum bigint; dc_plan bigint; dt_plan bigint; cum_plan bigint; per_call bigint; per_turn bigint; need bigint;
 account_money numeric; call_money numeric; manager_money numeric;
 parent jsonb:='{}'::jsonb; held jsonb:='{}'::jsonb; cursor_id text; hops integer; committed bigint;
begin
 cc:=greatest((l->>'completionCalls')::bigint,c_calls); ct:=greatest((l->>'completionTokens')::bigint,c_tok);
 ac:=greatest((l->>'assessmentCalls')::bigint,a_calls); atk:=greatest((l->>'assessmentTokens')::bigint,a_tok);
 -- Native calls may not touch the completion reserve, and no call of the
 -- development mission may touch the assessment reserve. While native work
 -- remains the whole reserve must stay free on top of it; afterwards only the
 -- remaining stage maxima are needed.
 dc_plan:=n_calls+case when n_calls>0 then cc else c_calls end;
 dt_plan:=n_tok+case when n_tok>0 then ct else c_tok end;
 cum_plan:=n_tok+case when n_tok>0 then ct else c_tok end+case when n_tok>0 or c_tok>0 then atk else a_tok end;
 dc:=(acct->>'missionCalls')::bigint+dc_plan;
 dt:=(acct->>'missionTokens')::bigint+dt_plan;
 cum:=greatest((acct->>'spentTokens')::bigint+(acct->>'heldTokens')::bigint+cum_plan,greatest((l->>'developmentTokens')::bigint,dt));
 -- The largest single reservation any planned call can make.
 select least(120000,greatest(coalesce(max((x.value->>'maxTokens')::bigint),0),
   coalesce((completion->>'tokensPerCall')::bigint,0),coalesce((assessment->>'tokensPerCall')::bigint,0)))
 into per_call from jsonb_each(p_plan#>'{native,phases}') x;
 per_turn:=least(120000,coalesce((management->>'tokensPerTurn')::bigint,0));
 account_money:=ceil(n_tok::numeric*price_n/1000000)+ceil(c_tok::numeric*price_c/1000000)+ceil(a_tok::numeric*price_a/1000000);
 call_money:=ceil(per_call::numeric*greatest(price_n,case when c_tok>0 then price_c else 0 end,case when a_tok>0 then price_a else 0 end)/1000000);
 manager_money:=ceil(per_turn::numeric*price_m/1000000);
 rows:=rows||jsonb_build_array(
  jsonb_build_object('ledger','account.completionCalls','id',acct->'id','current',(l->>'completionCalls')::bigint,'consumed',0,'planMaximum',c_calls,'required',c_calls),
  jsonb_build_object('ledger','account.completionTokens','id',acct->'id','current',(l->>'completionTokens')::bigint,'consumed',0,'planMaximum',c_tok,'required',c_tok),
  jsonb_build_object('ledger','account.assessmentCalls','id',acct->'id','current',(l->>'assessmentCalls')::bigint,'consumed',0,'planMaximum',a_calls,'required',a_calls),
  jsonb_build_object('ledger','account.assessmentTokens','id',acct->'id','current',(l->>'assessmentTokens')::bigint,'consumed',0,'planMaximum',a_tok,'required',a_tok),
  jsonb_build_object('ledger','account.developmentCalls','id',acct->'id','current',(l->>'developmentCalls')::bigint,
   'consumed',(acct->>'missionCalls')::bigint,'planMaximum',dc_plan,'required',dc),
  jsonb_build_object('ledger','account.developmentTokens','id',acct->'id','current',(l->>'developmentTokens')::bigint,
   'consumed',(acct->>'missionTokens')::bigint,'planMaximum',dt_plan,'required',dt),
  jsonb_build_object('ledger','account.cumulativeTokens','id',acct->'id','current',(l->>'cumulativeTokens')::bigint,
   'consumed',(acct->>'spentTokens')::bigint+(acct->>'heldTokens')::bigint,'planMaximum',cum_plan,'required',cum),
  -- Each call's exposure is rounded up to a whole micro-USD by the guard.
  jsonb_build_object('ledger','account.ceilingMicrousd','id',acct->'id','current',(l->>'ceilingMicrousd')::numeric,
   'consumed',(acct->>'exposureMicrousd')::numeric,'planMaximum',account_money+n_calls+c_calls+a_calls,
   'required',(acct->>'exposureMicrousd')::numeric+account_money+n_calls+c_calls+a_calls),
  jsonb_build_object('ledger','account.perCallMicrousd','id',acct->'id','current',(l->>'perCallMicrousd')::numeric,
   'consumed',0,'planMaximum',call_money,'required',call_money),
  jsonb_build_object('ledger','project.tokenAllowance','id',project->'id','current',(project->>'tokenAllowance')::bigint,
   'consumed',(project->>'usedTokens')::bigint,'planMaximum',n_tok+c_tok+m_tok+a_tok,
   'required',(project->>'usedTokens')::bigint+n_tok+c_tok+m_tok+a_tok),
  jsonb_build_object('ledger','project.maxMissions','id',project->'id','current',(project->>'maxMissions')::bigint,
   'consumed',(project->>'missions')::bigint,'planMaximum',m_slots+a_slots,'required',(project->>'missions')::bigint+m_slots+a_slots));
 if not public.developer_delivery_absent(org) then
  if not public.developer_delivery_absent(org->'authority') then
   rows:=rows||jsonb_build_array(
    jsonb_build_object('ledger','organization.ceilingMicrousd','id',project->'id','current',(org#>>'{authority,ceilingMicrousd}')::numeric,
     'consumed',(org#>>'{authority,heldExposureMicrousd}')::numeric,
     'planMaximum',account_money+ceil(m_tok::numeric*price_m/1000000),
     'required',(org#>>'{authority,heldExposureMicrousd}')::numeric+account_money+ceil(m_tok::numeric*price_m/1000000)),
    jsonb_build_object('ledger','organization.perCallMicrousd','id',project->'id','current',(org#>>'{authority,perCallMicrousd}')::numeric,
     'consumed',0,'planMaximum',greatest(call_money,manager_money),'required',greatest(call_money,manager_money)));
  end if;
  -- The organization admits a call only while every node above the worker has
  -- unused tokens, and admits a new worker contract only while those nodes
  -- also cover everything the worker's contracts still hold
  -- (project_org_remaining_tokens, project_worker_unspent_commitments). A
  -- node therefore needs: what its subtree has used, what the other contracts
  -- of its workers still hold, what this package's contracts hold or will
  -- hold under the plan, and the stages not yet under any contract.
  for n in select * from jsonb_array_elements(org->'nodes') loop
   parent:=parent||jsonb_build_object(n->>'id',n->'parentId');
  end loop;
  for c in select * from jsonb_array_elements(org->'contracts') loop
   need:=greatest(case when c->>'role'='development' then n_tok else c_tok end,(c->>'tokenLimit')::bigint-(c->>'usedTokens')::bigint,0);
   cursor_id:=c->>'workerId'; hops:=0;
   while cursor_id is not null and hops<64 loop
    held:=held||jsonb_build_object(cursor_id,coalesce((held->>cursor_id)::bigint,0)+need);
    cursor_id:=parent->>cursor_id; hops:=hops+1;
   end loop;
  end loop;
  for n in select * from jsonb_array_elements(org->'nodes') loop
   need:=greatest(coalesce((held->>(n->>'id'))::bigint,0),
     case when (n->>'native')::boolean then n_tok else 0 end+case when (n->>'completion')::boolean then c_tok else 0 end)
    +case when (n->>'assessment')::boolean then a_tok else 0 end+case when (n->>'management')::boolean then m_tok else 0 end;
   committed:=(n->>'usedTokens')::bigint+coalesce((n->>'committedTokens')::bigint,0);
   if need>0 then
    rows:=rows||jsonb_build_object('ledger','node.tokenLimit','id',n->'id','role',n->'role','current',(n->>'tokenLimit')::bigint,
     'consumed',committed,'planMaximum',need,'required',committed+need);
   end if;
  end loop;
  if not public.developer_delivery_absent(org->'package') then
   rows:=rows||jsonb_build_array(
    jsonb_build_object('ledger','package.tokenLimit','id',org#>'{package,id}','current',(org#>>'{package,tokenLimit}')::bigint,
     'consumed',(org#>>'{package,usedTokens}')::bigint,'planMaximum',n_tok+c_tok,'required',(org#>>'{package,usedTokens}')::bigint+n_tok+c_tok),
    jsonb_build_object('ledger','package.ceilingMicrousd','id',org#>'{package,id}','current',(org#>>'{package,ceilingMicrousd}')::numeric,
     'consumed',(org#>>'{package,usedMicrousd}')::numeric,
     'planMaximum',ceil(n_tok::numeric*price_n/1000000)+ceil(c_tok::numeric*price_c/1000000),
     'required',(org#>>'{package,usedMicrousd}')::numeric+ceil(n_tok::numeric*price_n/1000000)+ceil(c_tok::numeric*price_c/1000000)));
  end if;
  for c in select * from jsonb_array_elements(org->'contracts') loop
   need:=case when c->>'role'='development' then n_tok else c_tok end;
   if need>0 then
    rows:=rows||jsonb_build_object('ledger','contract.tokenLimit','id',c->'id','role',c->'role','current',(c->>'tokenLimit')::bigint,
     'consumed',(c->>'usedTokens')::bigint,'planMaximum',need,'required',(c->>'usedTokens')::bigint+need);
   end if;
  end loop;
 end if;
 return rows;
end $function$;

-- Plain-language list of what one approval covers, built from the plan.
create or replace function public.developer_delivery_covers(p_plan jsonb)
 returns jsonb language plpgsql immutable set search_path to 'public','pg_temp' as $function$
declare items jsonb:='[]'::jsonb; stage jsonb;
begin
 items:=items||to_jsonb(format('Native development on the saved work: up to %s calls and %s tokens, over at most %s runs (%s repair rounds, of which %s are contingency, and %s reviews).',
  p_plan#>>'{native,maxCalls}',p_plan#>>'{native,maxTokens}',p_plan#>>'{native,maxDispatches}',
  p_plan#>>'{native,rounds,maxRepairs}',p_plan#>>'{native,rounds,contingencyRepairs}',p_plan#>>'{native,rounds,maxReviews}'));
 for stage in select * from jsonb_array_elements(p_plan->'stages') loop
  items:=items||to_jsonb(case stage->>'id'
   when 'completion' then format('Development completion (write-up and independent check): up to %s calls and %s tokens.',stage#>>'{calls,max}',stage->>'maxTokens')
   when 'management' then format('Management decisions: up to %s director turns and %s tokens.',stage#>>'{turns,max}',stage->>'maxTokens')
   when 'assessment' then format('Independent assessment of the outcome: up to %s calls and %s tokens.',stage#>>'{calls,max}',stage->>'maxTokens')
   when 'delivery' then 'Delivery of the accepted result.'
   else format('Release to %s, followed by live verification of the released result.',stage->>'target') end);
 end loop;
 items:=items||to_jsonb(format('An execution window of %s seconds that starts when you approve.',p_plan#>>'{window,seconds}'));
 return items;
end $function$;

-- Server-derived terms for one plan. s is the authoritative snapshot of this
-- transaction, cp the authenticated checkpoint, offer the server proposal
-- carrying the plan. The result is the complete proposal that is stored.
create or replace function public.developer_delivery_terms(s jsonb,cp jsonb,offer jsonb)
 returns jsonb language plpgsql stable set search_path to 'public','pg_temp' as $function$
declare plan jsonb:=offer->'delivery'; ctx jsonb:=s->'deliveryContext'; ledger_state jsonb:=s#>'{stable,ledgers}';
 org jsonb:=s#>'{stable,ledgers,organization}'; platform jsonb:=s#>'{deliveryContext,platform}'; pos jsonb:=s->'position';
 rows jsonb; r jsonb; ledgers jsonb:='[]'::jsonb; amendments jsonb:='[]'::jsonb; proposed jsonb; additions jsonb;
 next_value numeric; cap numeric; deadlines jsonb:='[]'::jsonb; organization_ceiling jsonb; n jsonb; k text; reason text;
 window_seconds bigint; limits jsonb;
begin
 if plan is null or jsonb_typeof(plan) is distinct from 'object' then raise exception 'DELIVERY_PLAN_REQUIRED'; end if;
 if ledger_state is null or ctx is null then
  raise exception 'DELIVERY_TERMS_UNAVAILABLE: %',jsonb_build_object('reason','ledger_state_unavailable'); end if;
 perform public.developer_delivery_plan_check(plan,ctx,cp,offer->>'checkpointSha');
 -- Structural facts a ledger amendment cannot repair. Fail closed.
 reason:=case
  when (ledger_state#>>'{project,organizationVersion}')::int=1 and (public.developer_delivery_absent(org) or public.developer_delivery_absent(org->'authority')) then 'organization_authority_missing'
  when not public.developer_delivery_absent(org) and org->>'taskNodeId' is null then 'task_not_delegated'
  when not public.developer_delivery_absent(org) and public.developer_delivery_absent(org->'package') then 'work_package_missing'
  when not public.developer_delivery_absent(org) and org#>>'{package,status}'<>'running' then 'work_package_not_running'
  when not public.developer_delivery_absent(org) and exists(select 1 from jsonb_array_elements(org->'nodes') x
    where ((x->>'native')::boolean or (x->>'completion')::boolean) and x->>'status'<>'active') then 'delegation_inactive'
  when not public.developer_delivery_absent(org) and not exists(select 1 from jsonb_array_elements(org->'contracts') x where x->>'role'='development') then 'development_contract_missing'
  when not public.developer_delivery_absent(org) and org#>>'{window,decisionId}' is null then 'organization_decision_missing'
  when not public.developer_delivery_absent(org) and jsonb_array_length(org#>'{window,usedPriorCutoffs}')>0 then 'window_ledger_conflict'
  when public.developer_delivery_money(plan#>'{basis,prices,native,maximum,ledgerMicrousdPerMillion}')>(platform->>'maxLedgerMicrousdPerMillion')::numeric then 'price_above_platform_maximum'
  else null end;
 if reason is not null then raise exception 'DELIVERY_TERMS_UNAVAILABLE: %',jsonb_build_object('reason',reason); end if;
 rows:=public.developer_delivery_requirements(ledger_state,plan);
 for r in select * from jsonb_array_elements(rows) loop
  next_value:=greatest((r->>'current')::numeric,(r->>'required')::numeric);
  cap:=case r->>'ledger'
   when 'account.cumulativeTokens' then (platform->>'maxCumulativeTokens')::numeric
   when 'account.developmentCalls' then (platform->>'maxCalls')::numeric
   when 'account.assessmentCalls' then (platform->>'maxCalls')::numeric
   when 'project.tokenAllowance' then (platform->>'maxProjectTokens')::numeric
   when 'organization.ceilingMicrousd' then (platform->>'organizationCeilingCapMicrousd')::numeric
   else null end;
  if cap is not null and next_value>cap then
   raise exception 'DELIVERY_TERMS_UNAVAILABLE: %',jsonb_build_object('reason','platform_cap','ledger',r->>'ledger','required',next_value,'cap',cap); end if;
  ledgers:=ledgers||(r||jsonb_build_object('next',next_value));
  if next_value>(r->>'current')::numeric then
   amendments:=amendments||(jsonb_build_object('ledger',r->'ledger','id',r->'id','prior',r->'current','next',next_value,
     'consumed',r->'consumed','planMaximum',r->'planMaximum')||case when r ? 'role' then jsonb_build_object('role',r->'role') else '{}'::jsonb end);
  end if;
  if r->>'ledger'='organization.ceilingMicrousd' and next_value>(r->>'current')::numeric then
   organization_ceiling:=jsonb_build_object('priorMicrousd',r->>'current','nextMicrousd',next_value::text,
    'heldExposureMicrousd',r->>'consumed','planMaximumExposureMicrousd',r->>'planMaximum',
    'platformCapMicrousd',platform->>'organizationCeilingCapMicrousd');
  end if;
 end loop;
 -- The organization per-call ceiling may never exceed its total ceiling.
 if (select (x->>'next')::numeric from jsonb_array_elements(ledgers) x where x->>'ledger'='organization.perCallMicrousd')
   >(select (x->>'next')::numeric from jsonb_array_elements(ledgers) x where x->>'ledger'='organization.ceilingMicrousd') then
  raise exception 'DELIVERY_TERMS_UNAVAILABLE: %',jsonb_build_object('reason','organization_per_call_above_ceiling'); end if;
 window_seconds:=(plan#>>'{window,seconds}')::bigint;
 limits:=jsonb_build_object(
  'cumulativeTokens',(select (x->>'next')::bigint from jsonb_array_elements(ledgers) x where x->>'ledger'='account.cumulativeTokens'),
  'developmentTokens',(select (x->>'next')::bigint from jsonb_array_elements(ledgers) x where x->>'ledger'='account.developmentTokens'),
  'developmentCalls',(select (x->>'next')::bigint from jsonb_array_elements(ledgers) x where x->>'ledger'='account.developmentCalls'),
  'completionTokens',(select (x->>'next')::bigint from jsonb_array_elements(ledgers) x where x->>'ledger'='account.completionTokens'),
  'completionCalls',(select (x->>'next')::bigint from jsonb_array_elements(ledgers) x where x->>'ledger'='account.completionCalls'),
  'assessmentTokens',(select (x->>'next')::bigint from jsonb_array_elements(ledgers) x where x->>'ledger'='account.assessmentTokens'),
  'assessmentCalls',(select (x->>'next')::bigint from jsonb_array_elements(ledgers) x where x->>'ledger'='account.assessmentCalls'),
  'ceilingMicrousd',(select trunc((x->>'next')::numeric)::text from jsonb_array_elements(ledgers) x where x->>'ledger'='account.ceilingMicrousd'),
  'perCallMicrousd',(select trunc((x->>'next')::numeric)::bigint from jsonb_array_elements(ledgers) x where x->>'ledger'='account.perCallMicrousd'),
  'durationSeconds',window_seconds);
 if not public.developer_validate_limits(limits) then
  raise exception 'DELIVERY_TERMS_UNAVAILABLE: %',jsonb_build_object('reason','account_limits_invalid','limits',limits); end if;
 proposed:=limits||jsonb_build_object('windowStartsAt','authenticated_commit','expiresAt',null,'delivery',plan);
 additions:='{}'::jsonb;
 foreach k in array array['cumulativeTokens','developmentTokens','developmentCalls','completionTokens','completionCalls','assessmentTokens','assessmentCalls'] loop
  additions:=additions||jsonb_build_object(k,(limits->>k)::bigint-(pos->>k)::bigint);
 end loop;
 additions:=additions||jsonb_build_object('ceilingMicrousd',((limits->>'ceilingMicrousd')::numeric-(pos->>'ceilingMicrousd')::numeric)::text);
 -- Every deadline moves to commit time + window; the prior values are shown.
 deadlines:=jsonb_build_array(
  jsonb_build_object('object','approval','id',ledger_state#>'{account,approvalId}','prior',ledger_state#>'{account,deadline}'),
  jsonb_build_object('object','project','id',ledger_state#>'{project,id}','prior',ledger_state#>'{project,deadline}'),
  jsonb_build_object('object','mission','id',ledger_state#>'{mission,id}','prior',ledger_state#>'{mission,deadline}'));
 if not public.developer_delivery_absent(org) then
  deadlines:=deadlines||jsonb_build_object('object','package','id',org#>'{package,id}','prior',org#>'{package,deadline}');
  for n in select * from jsonb_array_elements(org->'nodes') loop
   deadlines:=deadlines||jsonb_build_object('object','node','id',n->'id','role',n->'role','prior',n->'deadline');
  end loop;
  for n in select * from jsonb_array_elements(org->'contracts') loop
   deadlines:=deadlines||jsonb_build_object('object','contract','id',n->'id','role',n->'role','prior',n->'deadline');
  end loop;
 end if;
 return jsonb_build_object('version','lifecycle-owner-proposal-v1','kind','proposal_not_authorization',
  'authorization','delivery-authorization-v1','binding',s->'binding','snapshotHash',s->>'snapshotHash',
  'checkpointSha',offer->>'checkpointSha','current',pos,'proposed',proposed,'additions',additions,
  'ledgers',ledgers,'amendments',amendments,
  'window',jsonb_build_object('startsAt','authenticated_commit','seconds',window_seconds,'deadlines',deadlines,
    'smartEstimateFloorSeconds',coalesce((org->>'smartEstimateFloorSeconds')::bigint,0)),
  'organizationCeiling',organization_ceiling,
  'maximumAuthorizedExposureMicrousd',plan#>>'{totals,maxExposureMicrousd}',
  'expectedCostMicrousd',plan#>>'{totals,expectedMicrousd}',
  -- Computed: every ledger is at least consumed + plan maximum, the window
  -- holds a whole run plus the admission estimate, and no cap is exceeded.
  'guaranteedCompletion',true,'capacity',jsonb_build_object('guaranteed',true,'shortages','[]'::jsonb),
  'covers',public.developer_delivery_covers(plan),'contingency',plan->'contingency',
  'shortages',(select coalesce(jsonb_agg(distinct x->>'ledger'),'[]'::jsonb) from jsonb_array_elements(amendments) x)
    ||'["executionAuthority","time"]'::jsonb,
  'monetarySemantics',jsonb_build_object('unit','micro-USD','maximumIsCeilingNotCharge',true,
    'chargedAt','verified registry price of each call; only actual usage is charged'),
  'expiresAt',offer->'expiresAt');
end $function$;

-- Why the saved position cannot be put before the owner, or null when it can.
create or replace function public.developer_delivery_position_refusal(s jsonb,cp jsonb)
 returns text language plpgsql stable set search_path to 'public','pg_temp' as $function$
declare task jsonb:=s#>'{snapshot,task}'; leaf jsonb:=s#>'{snapshot,approval}'; ran uuid; claimed boolean;
begin
 if cp is null or jsonb_typeof(cp) is distinct from 'object' or cp->>'taskId' is distinct from s#>>'{binding,taskId}'
  or cp->>'scopeHash' is distinct from s#>>'{binding,scopeHash}'
  or coalesce(cp->>'projectId',s#>>'{binding,projectId}') is distinct from s#>>'{binding,projectId}'
  or coalesce(cp->>'checkpointSha','')!~'^[a-f0-9]{40}$' or coalesce(cp->>'runId','')!~'^[1-9][0-9]*$'
  or coalesce(cp->>'approvalId','')!~'^[a-f0-9-]{36}$' then return 'checkpoint_binding'; end if;
 if task#>>'{external,receipt,outcome}' is distinct from 'BLOCKED'
  or task#>>'{external,receipt,run_id}' is distinct from cp->>'runId' then return 'receipt_mismatch'; end if;
 -- The checkpoint must come from the most recent run of this approval chain.
 with recursive chain(id,parent,depth) as (
  select a.id,a.previous_developer_approval_id,0 from benchmark_native_spending_approvals a where a.id=(leaf->>'id')::uuid
  union all select a.id,a.previous_developer_approval_id,c.depth+1 from chain c
   join benchmark_native_spending_approvals a on a.id=c.parent where c.depth<256)
 select c.id into ran from chain c join benchmark_execution_grants g on g.developer_approval_id=c.id order by c.depth limit 1;
 if ran is null or ran::text is distinct from cp->>'approvalId'
  or (cp ? 'grantId' and not exists(select 1 from benchmark_execution_grants g where g.developer_approval_id=ran and g.id::text=cp->>'grantId'))
 then return 'checkpoint_not_latest_run'; end if;
 claimed:=exists(select 1 from project_events e where e.project_id=(s#>>'{binding,projectId}')::uuid
   and e.event='developer_native_dispatch_claimed' and e.data->>'approvalId'=leaf->>'id');
 if not (task->>'status'='blocked' or (leaf->>'consumed_at' is null and not claimed and task->>'status'='dispatching')) then
  return 'run_in_flight'; end if;
 if (s#>>'{stable,calls,unsettled}')::bigint>0 then return 'calls_unsettled'; end if;
 return null;
end $function$;

-- The proposal an owner decides. p_proposal is the server proposal:
-- {version, kind, binding, snapshotHash, checkpointSha, expiresAt, delivery}.
-- Exactly one proposal is live per project: an identical material position
-- returns the existing row; a different one supersedes every older undecided
-- proposal through the supersession ledger.
create or replace function public.benchmark_lifecycle_offer(p_task uuid,p_proposal jsonb,p_checkpoint jsonb)
 returns jsonb language plpgsql security definer set search_path to 'public' as $function$
declare s jsonb;existing benchmark_lifecycle_proposals;hash text;v_fingerprint text;expires timestamptz;
 terms jsonb;refusal text;superseded jsonb;validity jsonb;decided text;
begin
 s:=benchmark_lifecycle_snapshot(p_task);
 if (s->>'revoked')::boolean or (s->>'frozen')::boolean then raise exception 'Existing authority denied';end if;
 if s->>'authorityKind' is distinct from 'ordinary-developer' then
  -- Benchmark-arm proposals keep their existing contract unchanged.
  if p_proposal->>'version' is distinct from 'lifecycle-owner-proposal-v1' or p_proposal->>'kind' is distinct from 'proposal_not_authorization'
   or p_proposal->'binding' is distinct from s->'binding' or p_proposal->'current' is distinct from s->'position'
   or p_proposal->>'snapshotHash' is distinct from s->>'snapshotHash'
   or p_proposal->'scope' is distinct from s->'scope' or p_proposal->'acceptance' is distinct from s->'acceptance'
   or jsonb_array_length(p_proposal->'shortages')=0
   or p_checkpoint->>'taskId' is distinct from p_task::text or p_checkpoint->>'checkpointSha' is distinct from p_proposal->>'checkpointSha'
   or p_checkpoint->>'scopeHash' is distinct from s->'binding'->>'scopeHash'
  then raise exception 'Proposal differs from authoritative snapshot';end if;
  v_fingerprint:=encode(sha256(convert_to(project_canonical(jsonb_build_object('snapshot',s->>'snapshotHash','checkpoint',p_checkpoint,
   'proposed',p_proposal->'proposed','remaining',p_proposal->'remaining','shortages',p_proposal->'shortages')),'UTF8')),'hex');
  select * into existing from benchmark_lifecycle_proposals o where task_id=p_task and o.fingerprint=v_fingerprint
   and (expires_at>clock_timestamp() or exists(select 1 from benchmark_lifecycle_decisions d where d.proposal_id=o.id and d.decision='rejected'))
   order by created_at desc limit 1;
  if found then return to_jsonb(existing);end if;
  expires:=to_timestamp((p_proposal->>'expiresAt')::numeric/1000);
  if expires<=clock_timestamp() or expires>clock_timestamp()+interval '24 hours' then raise exception 'Proposal expiration invalid';end if;
  hash:=encode(sha256(convert_to(project_canonical(p_proposal-'id'),'UTF8')),'hex');
  insert into benchmark_lifecycle_proposals(id,owner_id,task_id,project_id,snapshot_hash,fingerprint,proposal,checkpoint,expires_at)
  values(hash,(s->>'ownerId')::uuid,p_task,(s->'binding'->>'projectId')::uuid,s->>'snapshotHash',v_fingerprint,
   (p_proposal-'id')||jsonb_build_object('id',hash),p_checkpoint,expires) returning * into existing;
  insert into project_events(project_id,event,data) values(existing.project_id,'lifecycle_owner_approval_requested',jsonb_build_object('proposalId',hash,'taskId',p_task));
  return to_jsonb(existing);
 end if;
 if jsonb_typeof(p_proposal) is distinct from 'object' or not p_proposal ? 'delivery' then raise exception 'DELIVERY_PLAN_REQUIRED';end if;
 if p_proposal->>'version' is distinct from 'lifecycle-owner-proposal-v1' or p_proposal->>'kind' is distinct from 'proposal_not_authorization'
  or exists(select 1 from jsonb_object_keys(p_proposal) k where k not in ('version','kind','binding','snapshotHash','checkpointSha','expiresAt','delivery'))
  or p_proposal->'binding' is distinct from s->'binding'
  or p_checkpoint->>'taskId' is distinct from p_task::text or p_checkpoint->>'checkpointSha' is distinct from p_proposal->>'checkpointSha'
  or p_checkpoint->>'scopeHash' is distinct from s->'binding'->>'scopeHash'
 then raise exception 'Proposal differs from authoritative snapshot';end if;
 if p_proposal->>'snapshotHash' is distinct from s->>'snapshotHash' then raise exception 'DELIVERY_SNAPSHOT_STALE';end if;
 validity:=s#>'{deliveryContext,platform,proposalValiditySeconds}';
 if public.developer_delivery_integer(p_proposal->'expiresAt') is null then raise exception 'DELIVERY_PROPOSAL_VALIDITY_INVALID';end if;
 expires:=to_timestamp((p_proposal->>'expiresAt')::numeric/1000);
 if expires<clock_timestamp()+make_interval(secs=>(validity->>'min')::integer)
  or expires>clock_timestamp()+make_interval(secs=>(validity->>'max')::integer) then
  raise exception 'DELIVERY_PROPOSAL_VALIDITY_INVALID';end if;
 refusal:=public.developer_delivery_position_refusal(s,p_checkpoint);
 if refusal is not null then
  raise exception 'DELIVERY_TERMS_UNAVAILABLE: %',jsonb_build_object('reason',refusal);end if;
 terms:=public.developer_delivery_terms(s,p_checkpoint,p_proposal);
 -- Validity is not material: the same position never creates a second row.
 v_fingerprint:=encode(sha256(convert_to(project_canonical(jsonb_build_object('authorization','delivery-authorization-v1',
  'snapshot',s->>'snapshotHash','checkpoint',p_checkpoint,'terms',terms-'expiresAt')),'UTF8')),'hex');
 select * into existing from benchmark_lifecycle_proposals o where o.task_id=p_task and o.fingerprint=v_fingerprint
  and not exists(select 1 from benchmark_lifecycle_supersessions x where x.proposal_id=o.id)
  and ((o.expires_at>clock_timestamp() and not exists(select 1 from benchmark_lifecycle_decisions d where d.proposal_id=o.id))
   or exists(select 1 from benchmark_lifecycle_decisions d where d.proposal_id=o.id and d.decision='rejected'))
  order by created_at desc limit 1;
 if found then
  select d.decision into decided from benchmark_lifecycle_decisions d where d.proposal_id=existing.id;
  return to_jsonb(existing)||jsonb_build_object('reused',true,'decision',decided,'supersededProposalIds','[]'::jsonb);
 end if;
 hash:=encode(sha256(convert_to(project_canonical(terms),'UTF8')),'hex');
 insert into benchmark_lifecycle_proposals(id,owner_id,task_id,project_id,snapshot_hash,fingerprint,proposal,checkpoint,expires_at)
 values(hash,(s->>'ownerId')::uuid,p_task,(s->'binding'->>'projectId')::uuid,s->>'snapshotHash',v_fingerprint,
  terms||jsonb_build_object('id',hash),p_checkpoint,expires) returning * into existing;
 with replaced as (
  insert into benchmark_lifecycle_supersessions(proposal_id,superseded_by,project_id,task_id,reason)
  select o.id,existing.id,o.project_id,o.task_id,'material_change' from benchmark_lifecycle_proposals o
  where o.project_id=existing.project_id and o.id<>existing.id
   and not exists(select 1 from benchmark_lifecycle_decisions d where d.proposal_id=o.id)
   and not exists(select 1 from benchmark_lifecycle_supersessions x where x.proposal_id=o.id)
  returning proposal_id)
 select coalesce(jsonb_agg(proposal_id order by proposal_id),'[]'::jsonb) into superseded from replaced;
 insert into project_events(project_id,event,data) values(existing.project_id,'lifecycle_owner_approval_requested',
  jsonb_build_object('proposalId',hash,'taskId',p_task,'authorization','delivery-authorization-v1',
   'supersededProposals',jsonb_array_length(superseded),'expiresAt',p_proposal->'expiresAt'));
 return to_jsonb(existing)||jsonb_build_object('reused',false,'decision',null,'supersededProposalIds',superseded);
end $function$;

revoke all on function public.developer_delivery_integer(jsonb) from public,anon,authenticated;
revoke all on function public.developer_delivery_money(jsonb) from public,anon,authenticated;
revoke all on function public.developer_delivery_stage(jsonb,text) from public,anon,authenticated;
revoke all on function public.developer_delivery_absent(jsonb) from public,anon,authenticated;
revoke all on function public.developer_delivery_plan_check(jsonb,jsonb,jsonb,text) from public,anon,authenticated;
revoke all on function public.developer_delivery_requirements(jsonb,jsonb) from public,anon,authenticated;
revoke all on function public.developer_delivery_covers(jsonb) from public,anon,authenticated;
revoke all on function public.developer_delivery_position_refusal(jsonb,jsonb) from public,anon,authenticated;

commit;
