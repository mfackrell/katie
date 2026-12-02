-- The lifecycle selects the appointed execution roster. Its specification
-- wrapper must use that immutable mission snapshot, not the project's original
-- conversational roster. Existing assignment and SMART guards remain intact.
DO $patch$
DECLARE body text; change record;
BEGIN
 body:=pg_get_functiondef('public.finish_work_project(uuid,uuid,text,jsonb)'::regprocedure);
 FOR change IN SELECT * FROM (VALUES
  ('spec_mid uuid;', 'spec_mid uuid; spec_agents uuid[];'),
  ($old$   if p.team[2] is null or p.team[2]=p.team[1] then raise exception 'Independent specification reviewer required';end if;$old$,
   $new$   -- Independent identities are checked against the resolved child roster below.$new$),
  ($old$  if spec_mid is not null then
   update agent_missions set token_allowance=spec_required$old$,
   $new$  if spec_mid is not null then
   select array[(m.team->0->>'id')::uuid,(m.team->1->>'id')::uuid] into spec_agents
    from agent_missions m where m.id=spec_mid and m.project_id=p.id and m.project_kind='specification';
   if spec_agents[1] is null or spec_agents[2] is null or spec_agents[1]=spec_agents[2]
    then raise exception 'Independent specification reviewer required';end if;
   update agent_missions set token_allowance=spec_required$new$),
  ($old$(spec_mid,'compose','compose',p.team[1],$old$,
   $new$(spec_mid,'compose','compose',spec_agents[1],$new$),
  ($old$(spec_mid,'review','review',p.team[2],$old$,
   $new$(spec_mid,'review','review',spec_agents[2],$new$)
 ) AS edits(old_text,new_text) LOOP
  IF (length(body)-length(replace(body,change.old_text,'')))/length(change.old_text)<>1
   THEN RAISE EXCEPTION 'Unexpected specification execution-owner boundary: %',change.old_text;END IF;
  body:=replace(body,change.old_text,change.new_text);
 END LOOP;
 EXECUTE body;
END $patch$;
