-- The source proof joins the exact assignment, package and approval lineage.
-- The same proof is planned three times inside a single inspection. Exploring
-- permutations of its explicit joins can leave hundreds of MiB per pooled
-- backend. Follow the written join order only inside the two source readers.
-- Preserve the function bodies, owner, search path, ACLs and every predicate.
BEGIN;
ALTER FUNCTION public.project_org_retained_wip_capacity_source(uuid, uuid)
  SET join_collapse_limit TO 1;
ALTER FUNCTION public.project_org_retained_wip_capacity_source(uuid, uuid, text)
  SET join_collapse_limit TO 1;
COMMIT;
