-- A worker's SMART allocation pays for that worker's request. Required later
-- specification stages draw on the shared mission/project allowance. Preserve
-- both bounds without charging all future stages against the current worker.
DO $patch$
DECLARE body text; change record; anchor text;
BEGIN
 body:=pg_get_functiondef('public.mission_call_capacity(uuid,uuid)'::regprocedure);
 FOR change IN SELECT * FROM (VALUES
  ('remaining bigint;parent_remaining bigint;', 'remaining bigint;parent_remaining bigint;shared_remaining bigint;'),
  ($old$ if exists(select 1 from work_projects p where p.id=m.project_id and p.organization_version=1) and m.project_kind<>'management' then$old$,
   $new$ shared_remaining:=remaining;
 if exists(select 1 from work_projects p where p.id=m.project_id and p.organization_version=1) and m.project_kind<>'management' then$new$),
  ($old$return jsonb_build_object('authorized',true,'remainingTokens',greatest(0,remaining),$old$,
   $new$return jsonb_build_object('authorized',true,'remainingTokens',greatest(0,remaining),'sharedRemainingTokens',greatest(0,shared_remaining),$new$)
 ) AS edits(old_text,new_text) LOOP
  IF (length(body)-length(replace(body,change.old_text,'')))/length(change.old_text)<>1
   THEN RAISE EXCEPTION 'Unexpected shared specification capacity boundary: %',change.old_text;END IF;
  body:=replace(body,change.old_text,change.new_text);
 END LOOP;
 EXECUTE body;
 body:=pg_get_functiondef('public.specification_call_capacity(uuid,uuid)'::regprocedure);
 anchor:=$old$return capacity||jsonb_build_object('stageRemainingTokens',greatest(0,stage_cap-spent));$old$;
 IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1
  THEN RAISE EXCEPTION 'Unexpected specification stage capacity boundary';END IF;
 EXECUTE replace(body,anchor,$new$return capacity||jsonb_build_object(
  'remainingTokens',capacity->'sharedRemainingTokens',
  'stageRemainingTokens',least(greatest(0,stage_cap-spent),(capacity->>'remainingTokens')::bigint));$new$);
END $patch$;
