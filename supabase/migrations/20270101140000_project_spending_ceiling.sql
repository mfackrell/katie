-- One spending ceiling for a whole project. What its model calls cost and what its open calls can still cost is counted
-- over every mission, assignment, retry and coding run; a call that would pass the ceiling is refused before it is made.
-- Only the owner's own word raises a ceiling: no retry, plan, release or standing authorization does. All token, call and
-- time limits stay as they are. Provider trials and benchmark projects keep the dollar limits of their own.
begin;
select pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));

create or replace function pg_temp.patch(p_function text,p_old text,p_new text) returns void language plpgsql as $patch$
declare body text;
begin
 if to_regprocedure(p_function) is null then return; end if;
 body:=pg_get_functiondef(to_regprocedure(p_function));
 if position(p_new in body)>0 then return; end if;
 if position(p_old in body)=0 then raise exception '% changed',p_function; end if;
 execute replace(body,p_old,p_new);
end $patch$;

-- A project without a row has the default of a small project.
create table if not exists public.project_spending_ceilings(
 project_id uuid primary key references public.work_projects(id) on delete cascade,
 ceiling_microusd bigint not null check(ceiling_microusd between 1 and 1000000000),
 authorized_by uuid not null,
 authorized_at timestamptz not null default now()
);
alter table public.project_spending_ceilings enable row level security;
revoke all on public.project_spending_ceilings from public,anon,authenticated,service_role;
grant select on public.project_spending_ceilings to service_role;

create or replace function public.project_spending_ceiling(p_project uuid) returns bigint language sql stable security definer set search_path to 'public','pg_temp' as $function$
 select coalesce((select ceiling_microusd from public.project_spending_ceilings where project_id=p_project),5000000)
$function$;

-- What one call costs, in millionths of a dollar. A rate in dollars per million tokens is the price of one token in that
-- unit. With the provider's own usage the cost is exact, tokens read from its cache included at their lower price. Without
-- it (an open call, or one whose outcome stayed unknown) it is the most the call can cost: a reply of a coding run has at
-- most 20,000 tokens (NATIVE_WORKER.replyTokens) and one of a mission 24,000, thought included; the rest was input.
-- A model without any known price counts as an expensive one, never as a free one.
create or replace function public.project_call_cost(p_model text,p_tokens bigint,p_usage jsonb,p_price jsonb,p_unit numeric)
returns numeric language sql stable security definer set search_path to 'public','pg_temp' as $function$
 with model as (select case when strpos(p_model,':')>0 then split_part(p_model,':',1) else 'openai' end provider,
   case when strpos(p_model,':')>0 then substr(p_model,strpos(p_model,':')+1) else p_model end id,
   case when strpos(p_model,':')>0 then 24000 else 20000 end reply),
 listed as (select m.*,r.pricing_input_per_1m input,r.pricing_output_per_1m output,r.source_metadata#>'{routing_pricing,price}' catalog
   from model m left join public.model_registry r on r.provider_name=m.provider and r.model_id=m.id),
 rate as (select provider,reply,coalesce((p_price->>'inputPerMillion')::numeric,input,p_unit,30) input,
   coalesce((p_price->>'outputPerMillion')::numeric,output,p_unit,150) output,
   case when catalog->>'cachedInputNanoUsd' ~ '^[0-9]{1,12}$' then (catalog->>'cachedInputNanoUsd')::numeric/1000 end cached,
   case when coalesce(catalog->>'cacheWrite5mNanoUsd',catalog->>'cacheWriteNanoUsd') ~ '^[0-9]{1,12}$'
    then coalesce(catalog->>'cacheWrite5mNanoUsd',catalog->>'cacheWriteNanoUsd')::numeric/1000 end written from listed),
 used as (select case when p_usage->>'input_tokens' ~ '^[0-9]{1,12}$' and p_usage->>'output_tokens' ~ '^[0-9]{1,12}$' then (p_usage->>'input_tokens')::numeric end input,
   (p_usage->>'output_tokens')::numeric output,
   case when p_usage#>>'{input_tokens_details,cached_tokens}' ~ '^[0-9]{1,12}$' then (p_usage#>>'{input_tokens_details,cached_tokens}')::numeric else 0 end cached,
   case when p_usage#>>'{input_tokens_details,cache_write_tokens}' ~ '^[0-9]{1,12}$' then (p_usage#>>'{input_tokens_details,cache_write_tokens}')::numeric else 0 end written
   where jsonb_typeof(p_usage)='object')
 select ceil(case when u.input is not null
   then greatest(u.input-u.cached-u.written,0)*r.input+u.cached*least(coalesce(r.cached,r.input),r.input)
    +u.written*coalesce(r.written,case when r.provider='anthropic' then r.input*1.25 else r.input end)+u.output*r.output
  else least(p_tokens,r.reply)*greatest(r.output,r.input)+greatest(p_tokens-r.reply,0)*case when r.provider='anthropic' then r.input*1.25 else r.input end end)
 from rate r left join used u on true
$function$;

-- What a project has spent and what its open calls still hold.
create or replace function public.project_spending(p_project uuid) returns jsonb language sql stable security definer set search_path to 'public','pg_temp' as $function$
 with calls as (select c.status='completed' or paid.provider_usage is not null settled,
   public.project_call_cost(c.model,coalesce(c.actual_tokens,c.reserved_tokens),coalesce(paid.provider_usage,c.provider_receipt#>'{receipt,usage}'),
    coalesce(paid.pricing_snapshot,c.provider_receipt->'pricingSnapshot'),c.organization_unit_microusd) cost
  from public.agent_missions m join public.mission_assignments j on j.mission_id=m.id join public.mission_calls c on c.job_id=j.id
   left join public.benchmark_budget_calls paid on paid.legacy_mission_call_id=c.id
  where m.project_id=p_project)
 select jsonb_build_object('ceiling',public.project_spending_ceiling(p_project),'spent',coalesce(sum(cost) filter (where settled),0),
  'reserved',coalesce(sum(cost) filter (where not settled),0),'calls',count(*)) from calls
$function$;

-- Whether the ceiling applies.
create or replace function public.project_spending_limited(p_project uuid) returns boolean language sql stable security definer set search_path to 'public','pg_temp' as $function$
 select exists(select 1 from public.work_projects p where p.id=p_project and p.organization_version=1)
  and not public.project_provider_mode(p_project)
  and not exists(select 1 from public.benchmark_full_project_bindings b where b.project_id=p_project)
$function$;

-- Every reservation of a model call, of a mission and of a coding run, is one row of this ledger, written under one lock:
-- calls made at the same time are counted one after the other.
create or replace function public.project_spending_admission() returns trigger language plpgsql security definer set search_path to 'public','pg_temp' as $function$
declare project uuid; state jsonb; needed numeric;
begin
 select m.project_id into project from public.mission_assignments j join public.agent_missions m on m.id=j.mission_id where j.id=new.job_id;
 if project is null or not public.project_spending_limited(project) then return new; end if;
 perform pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));
 state:=public.project_spending(project);
 needed:=public.project_call_cost(new.model,new.reserved_tokens,null,null,new.organization_unit_microusd);
 if (state->>'spent')::numeric+(state->>'reserved')::numeric+needed>(state->>'ceiling')::numeric then
  raise exception 'PROJECT_SPENDING_CEILING needed=% spent=% reserved=% ceiling=%',needed,state->>'spent',state->>'reserved',state->>'ceiling';
 end if;
 return new;
end $function$;
drop trigger if exists project_spending_ceiling on public.mission_calls;
create trigger project_spending_ceiling before insert on public.mission_calls for each row execute function public.project_spending_admission();

-- A project that cannot pay its next step stands still, by the same hold as every other stop: its work stays, its owner is
-- told once, and nothing takes it up before the ceiling is another one. Null while there is room. p_needed: what the refused
-- call can cost; without it, what the largest request of the project's coding model can cost, so that no coding run starts
-- only to be refused. While other work of the project still runs, its answers are paid for and its reservations still
-- shrink: then the refused step only waits, and the project stands still when the last of them has ended. The stop holds as
-- long as there is no room for the step that was refused. A project that stands still on a repeated failure keeps that reason.
create or replace function public.project_spending_hold(p_project uuid,p_needed numeric default null)
returns jsonb language plpgsql security definer set search_path to 'public','pg_temp' as $function$
declare p public.work_projects; state jsonb; used numeric; needed numeric:=p_needed; held boolean;
begin
 perform pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));
 select * into p from public.work_projects where id=p_project for update;
 if p.id is null or not public.project_spending_limited(p.id) then return null; end if;
 state:=public.project_spending(p.id); used:=(state->>'spent')::numeric+(state->>'reserved')::numeric;
 held:=p.status='blocked' and coalesce(p.impediment ? 'heldFailure',false);
 if held and p.impediment ? 'spendingCeiling' then needed:=greatest(needed,(p.impediment->>'spendingNeeded')::numeric); end if;
 if needed is null then
  select public.project_call_cost(a.model,120000,null,null,null) into needed from public.benchmark_native_spending_approvals a
   where a.project_id=p.id order by a.created_at desc limit 1;
 end if;
 if used+coalesce(needed,0)<=(state->>'ceiling')::numeric then return null; end if;
 if exists(select 1 from public.mission_assignments j join public.agent_missions m on m.id=j.mission_id
   where m.project_id=p.id and j.status='running' and j.lease_until>now()) then return state; end if;
 if not held or p.impediment ? 'spendingCeiling' and p.impediment->'spendingCeiling' is distinct from state->'ceiling' then
  perform public.project_hold_failure(p.id,null,'Stopped: this project reached its spending limit. It has used $'||to_char(used/1000000,'FM999990.00')||' of $'||to_char((state->>'ceiling')::numeric/1000000,'FM999990.00')
    ||', and its next step could pass the limit.'||E'\n\nLast progress: all finished work is saved.\n\nNext: nothing more is spent. To go on from the saved work, reply "raise the spending limit to $..." with the new total for this project.',
   jsonb_build_object('kind','blocked','step',p.phase,'impediment','The spending limit of the project is reached.','attempted',jsonb_build_array(state->>'calls'||' model calls.'),
    'minimumAction','Raise the spending limit, or leave the project as it is.','lastProgress','all finished work is saved.','spendingCeiling',state->'ceiling','spendingNeeded',coalesce(needed,0)));
 end if;
 return state;
end $function$;

-- The owner's word: the new total for the whole project. A project that stands still for this reason goes on from its
-- saved work; one that was paused, or stands still for another reason, stays as it is.
create or replace function public.project_authorize_spending(p_id uuid,p_actor uuid,p_chat uuid,p_ceiling bigint)
returns jsonb language plpgsql security definer set search_path to 'public','pg_temp' as $function$
declare p public.work_projects; state jsonb; stopped timestamptz; restored jsonb; held boolean:=false;
begin
 perform pg_advisory_xact_lock(hashtextextended('katie.mission.state',0));
 select * into p from public.work_projects where id=p_id and actor_id=p_actor and chat_id=p_chat for update;
 if p.id is null or p.status in ('completed','stopped','failed') or not public.project_spending_limited(p.id) then return null; end if;
 if p_ceiling is null or p_ceiling not between 1 and 1000000000 then raise exception 'A spending limit is an amount up to $1000'; end if;
 state:=public.project_spending(p.id);
 insert into public.project_spending_ceilings(project_id,ceiling_microusd,authorized_by) values(p.id,p_ceiling,p_actor)
  on conflict(project_id) do update set ceiling_microusd=excluded.ceiling_microusd,authorized_by=excluded.authorized_by,authorized_at=now();
 insert into public.project_events(project_id,event,data) values(p.id,'spending_authorized',state||jsonb_build_object('previousCeiling',state->'ceiling','ceiling',p_ceiling,'actorId',p_actor));
 if p.status='blocked' and coalesce(p.impediment ? 'spendingCeiling',false) then held:=public.project_spending_hold(p.id) is not null; end if;
 if p.status='blocked' and coalesce(p.impediment ? 'spendingCeiling',false) and p.deadline>now() and not held then
  select max(created_at) into stopped from public.project_events where project_id=p.id and event='failure_held';
  restored:=public.project_restore_mission_window(p.id,p.active_mission_id,stopped);
  insert into public.project_events(project_id,event,data) values(p.id,'resume',jsonb_build_object('recovery','spending-authorized','ceiling',p_ceiling,'missionWindow',restored));
  update public.work_projects set status='running',failures=0,lease=null,lease_until=null,impediment=null,progress_signature=null,progress_since=null,
   detail='The spending limit was raised. Work continues from the saved position.',updated_at=now() where id=p.id;
 end if;
 return public.project_spending(p.id)||jsonb_build_object('status',(select status from public.work_projects where id=p.id),'held',held);
end $function$;

do $changes$
begin
 -- No standing rule and no release lifts this stop, nor the one of a plan whose corrections did not settle it.
 perform pg_temp.patch('public.project_hold_failure(uuid,uuid,text,jsonb)',$o$'stoppedDetail',case when p_task is not null then null$o$,
  $n$'stoppedDetail',case when p_task is not null or p_impediment ?| array['spendingCeiling','plan'] then null$n$);
 -- "Continue" is no amount.
 perform pg_temp.patch('public.project_retry_held_failure(uuid,uuid,uuid)',$o$or not coalesce(p.impediment ? 'heldFailure',false) then return null; end if;$o$,
  $n$or not coalesce(p.impediment ? 'heldFailure',false) or public.project_spending_hold(p.id,1) is not null then return null; end if;
 -- There is room again below the same ceiling: what was still reserved cost less. The project goes on as after a raise.
 if p.impediment ? 'spendingCeiling' then
  perform public.project_authorize_spending(p.id,p.actor_id,p.chat_id,public.project_spending_ceiling(p.id));
  select * into p from public.work_projects where id=p.id;return to_jsonb(p);
 end if;$n$);
 perform pg_temp.patch('public.control_work_project(uuid,uuid,uuid,text,text,text,uuid)',$o$ if p_action='status' then return to_jsonb(p);end if;$o$,
  $n$ if p_action='status' then return to_jsonb(p);end if;
 if p_action='resume' and public.project_spending_hold(p.id,1) is not null then
  select * into p from work_projects where id=p.id;return to_jsonb(p);
 end if;$n$);
end $changes$;

revoke all on function public.project_spending_ceiling(uuid),public.project_call_cost(text,bigint,jsonb,jsonb,numeric),public.project_spending(uuid),public.project_spending_limited(uuid),
 public.project_spending_admission(),public.project_spending_hold(uuid,numeric),public.project_authorize_spending(uuid,uuid,uuid,bigint) from public,anon,authenticated;
grant execute on function public.project_spending_ceiling(uuid),public.project_call_cost(text,bigint,jsonb,jsonb,numeric),public.project_spending(uuid),public.project_spending_limited(uuid),
 public.project_spending_hold(uuid,numeric),public.project_authorize_spending(uuid,uuid,uuid,bigint) to service_role;
notify pgrst,'reload schema';
commit;
