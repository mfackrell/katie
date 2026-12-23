begin;

-- A plan or research mission that another one has replaced is over, but a job of it that still waited stayed open: its two
-- hours had passed between two jobs, the owner had resumed the project after a long pause, or had added context while a
-- manager's session was active. Nothing showed it until the final assessment of the finished project. There the managers
-- are shown every open job, an open job of another phase cannot be placed ("pending mission phase binding"), and the
-- project stopped at its last step. For a covered project (project_usage_metered) such a job is stopped now, as an
-- amendment always stopped it. Everything that is saved stays.
-- This migration changes no record, grants nothing and starts nothing.

do $patch$
declare body text:=pg_get_functiondef('public.project_org_schedule_hierarchy(uuid,uuid)'::regprocedure);
 next_step text:=$old$ -- The next step of a covered project's plan is the project worker's, not a manager's. An order that waits goes before it.
$old$;
begin
 if position('that another one has replaced is over' in body)>0 then return; end if;
 if (length(body)-length(replace(body,next_step,'')))/length(next_step)<>1 then raise exception 'Unexpected predecessor of project_org_schedule_hierarchy'; end if;
 execute replace(body,next_step,$new$ -- A plan or research that another one has replaced is over. What of it still waited is stopped: no later phase could place it.
 if public.project_usage_metered(p.id) then
 update mission_assignments j set status='stopped',lease=null,lease_until=null,updated_at=now() from agent_missions m
  where m.id=j.mission_id and m.project_id=p.id and m.project_kind in ('research','specification') and j.status in ('queued','awaiting_approval')
   and m.id is distinct from public.project_org_lifecycle_mission(p.id);
 end if;
$new$||next_step);
end $patch$;

commit;
