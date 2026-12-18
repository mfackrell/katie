import test from 'node:test';
import assert from 'node:assert/strict';
import {modules} from './helpers/load-project-modules.mjs';

const {closeSupersededExceptions, supersessionUnavailable} = modules()('@/lib/projects/exception-closure');
const project = '5af9f23a-4746-475b-a7f4-87f19fb9e20a';
const dbOf = answer => { const calls = []; return {calls, rpc: async (name, args) => { calls.push([name, args]); return answer; }}; };

test('closes superseded exceptions of the project through the database function and reports how many', async () => {
  const db = dbOf({data: 25, error: null});
  assert.equal(await closeSupersededExceptions(db, project), 25);
  assert.deepEqual(db.calls, [['project_org_supersede_exceptions', {p_project: project}]]);
});

test('a database without the function closes nothing; every other failure is raised', async () => {
  assert.equal(await closeSupersededExceptions(dbOf({data: null, error: {message: 'Could not find the function public.project_org_supersede_exceptions(p_project) in the schema cache'}}), project), 0);
  assert.equal(await closeSupersededExceptions(dbOf({data: null, error: {message: '{"code":"PGRST202"}'}}), project), 0);
  assert.equal(supersessionUnavailable('permission denied for function project_org_supersede_exceptions'), false);
  await assert.rejects(closeSupersededExceptions(dbOf({data: null, error: {message: 'permission denied for function project_org_supersede_exceptions'}}), project), /could not be closed: permission denied/);
});

test('the offer path closes superseded exceptions before it reads the snapshot the plan is sized from', async () => {
  const {readFileSync} = await import('node:fs');
  const source = readFileSync(new URL('../lib/agents/development.ts', import.meta.url), 'utf8');
  const body = source.slice(source.indexOf('export async function prepareLifecycleOwnerProposal'));
  const closing = body.indexOf('closeSupersededExceptions(');
  const snapshot = body.indexOf('authenticatedLifecycleCheckpoint(taskId)');
  assert.ok(closing > 0 && snapshot > closing, 'supersession precedes the snapshot read');
  assert.ok(body.indexOf('deliveryProposalFromSnapshot') > snapshot);
});
