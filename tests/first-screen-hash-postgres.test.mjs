// The database and the tools hash a browser contract independently, and every coding run compares the two. They must agree
// on a contract that names its first screen: with its new key, its nested lists of numbers and any text a selector may hold.
import test, {after, before} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {startCluster} from './helpers/controller-hygiene-postgres.mjs';
import {modules} from './helpers/load-project-modules.mjs';
import {canonicalJSON, contractHash, validateContract} from '../scripts/project-context.mjs';

const CANONICAL = readFileSync('supabase/migrations/20261017141136_chat_projects.sql', 'utf8').match(/create function public\.project_canonical\(v jsonb\)[\s\S]*?end \$\$;/)[0];
let cluster, db;
before(async () => { cluster = await startCluster('first-screen-hash-'); db = await cluster.connect(); await db.query(CANONICAL); }, {timeout: 120_000});
after(async () => { await cluster?.stop(); });

const scenarios = [{name: 'Late position', steps: [{action: 'goto', path: '/game?position=nearly-over'}, {action: 'expectText', selector: '#status', value: 'One move left'}, {action: 'expectVisible', selector: '[data-cell="a1"]'}]}];
const contracts = {
  'without the key': {path: '/game', scenarios},
  'one element': {path: '/game', scenarios, firstscreen: [{selector: '#status'}]},
  'a grid and two elements': {path: '/game', scenarios, firstscreen: [{selector: '#board', cells: [8, 8]}, {selector: '#status'}, {selector: '#new-game'}]},
  'keys in another order': {firstscreen: [{cells: [40, 1], selector: '#lane'}], scenarios, path: '/game'},
  'quotes, backslashes and other scripts in a selector': {path: '/game', scenarios, firstscreen: [{selector: '[aria-label="Brett \\"A\\""]', cells: [1, 40]}, {selector: 'text=Zug für Weiß 対局 \u{1F3C1}'}, {selector: 'role=button[name="<New> & more"]'}]}
};

test('a contract with a first screen has one hash, in the database, in the tools and on the server', async () => {
  const {digest} = modules()('@/lib/projects/contract');
  for (const [name, contract] of Object.entries(contracts)) {
    validateContract(contract);
    const {text, hash} = (await db.query("select project_canonical($1::jsonb) as text, encode(sha256(convert_to(project_canonical($1::jsonb), 'UTF8')), 'hex') as hash", [JSON.stringify(contract)])).rows[0];
    assert.equal(text, canonicalJSON(contract), name);
    assert.deepEqual([contractHash(contract), digest(contract)], [hash, hash], name);
  }
});

test('every key of a contract is a lower-case word, so no collation of the database orders the keys differently', () => {
  const keys = new Set(), collect = value => { if (Array.isArray(value)) value.forEach(collect); else if (value && typeof value === 'object') for (const [key, inner] of Object.entries(value)) { keys.add(key); collect(inner); } };
  Object.values(contracts).forEach(collect);
  assert.deepEqual([...keys].filter(key => !/^[a-z]+$/.test(key)), []);
  assert.ok(['firstscreen', 'selector', 'cells'].every(key => keys.has(key)));
});
