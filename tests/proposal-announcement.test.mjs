import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {modules} from './helpers/load-project-modules.mjs';

// Every call is a separate server instance: the in-memory record of announced proposals starts empty.
const instance = () => modules()('@/lib/projects/proposal-announcement');
const {projectUpdate} = modules()('@/lib/ui/project-update');
const project = '12345678-1234-4234-8234-123456789abc', task = '22345678-1234-4234-8234-123456789abc', id = 'c'.repeat(64);
const delivery = {authorization: 'delivery-authorization-v1', maximumAuthorizedExposureMicrousd: '133871618', expectedCostMicrousd: '3787512', expiresAt: Date.UTC(2026, 11, 25, 19, 8, 56)};
const live = (over = {}) => ({state: 'pending', stale: false, projectId: project, taskId: task, proposal: {id, proposal: delivery}, ...over});
const dbOf = ({prior = [], fail = {}} = {}) => {
  const calls = [];
  const answer = (kind, value) => fail[kind] ? {data: null, error: {message: fail[kind]}} : value;
  return {calls,
    from: table => ({
      select: columns => { const filters = []; const query = {eq: (column, value) => { filters.push([column, value]); return query; }, limit: async count => { calls.push(['select', table, columns, filters, count]); return answer('select', {data: prior, error: null}); }}; return query; },
      insert: async row => { calls.push(['insert', table, row]); return answer('insert', {error: null}); },
    }),
    rpc: async (name, args) => { calls.push(['rpc', name, args]); return answer('rpc', {error: null}); }};
};
const card = text => projectUpdate(`<!-- katie-project-status:${project}:blocked -->\n\n${text}`);

test('the announcement is shown as written: what is needed, what one approval covers, its cost and its validity', () => {
  const {proposalAnnouncement} = instance();
  const shown = card(proposalAnnouncement(delivery));
  assert.equal(shown.summary, 'Developer Orchestrator needs your approval before it can continue this project. Saved work and existing charges are preserved.');
  assert.equal(shown.action, 'Review the development approval in this conversation, then approve or reject it. One approval covers the remaining work through implementation and repair, independent review, preview acceptance, release and live verification. Maximum $133.871618, expected $3.787512; only actual usage is charged. The request is valid until Dec 25, 2026, 19:08 UTC.');
});

test('terms a proposal does not state are not announced', () => {
  const {proposalAnnouncement} = instance();
  const legacy = card(proposalAnnouncement({version: 'lifecycle-owner-proposal-v1', maximumAuthorizedExposureMicrousd: '5', expiresAt: Date.UTC(2027, 0, 2, 3, 4)}));
  assert.equal(legacy.action, 'Review the development approval in this conversation, then approve or reject it. The request is valid until Jan 2, 2027, 03:04 UTC.');
  assert.equal(card(proposalAnnouncement({authorization: 'delivery-authorization-v1', maximumAuthorizedExposureMicrousd: 'unknown', expiresAt: null})).action,
    'Review the development approval in this conversation, then approve or reject it. One approval covers the remaining work through implementation and repair, independent review, preview acceptance, release and live verification.');
  assert.match(proposalAnnouncement({authorization: 'delivery-authorization-v1', maximumAuthorizedExposureMicrousd: '2500000'}), /Maximum \$2\.500000; only actual usage is charged\.$/);
});

test('a live proposal is published once in the project conversation and the publication is recorded', async () => {
  const {announceLiveProposal, awaitsAnnouncement, proposalAnnouncement} = instance();
  const db = dbOf();
  assert.equal(awaitsAnnouncement(live()), true);
  assert.equal(await announceLiveProposal(db, live()), true);
  assert.deepEqual(db.calls, [
    ['select', 'project_events', 'id', [['project_id', project], ['event', 'lifecycle_owner_approval_announced'], ['data->>proposalId', id]], 1],
    ['rpc', 'project_publish', {p_id: project, p_text: proposalAnnouncement(delivery)}],
    ['insert', 'project_events', {project_id: project, event: 'lifecycle_owner_approval_announced', data: {taskId: task, proposalId: id}}],
  ]);
  assert.equal(awaitsAnnouncement(live()), false);
  assert.equal(await announceLiveProposal(db, live()), false);
  assert.equal(db.calls.length, 3);
  // A replacement proposal is a new decision and is announced in its turn.
  assert.equal(await announceLiveProposal(db, live({proposal: {id: 'd'.repeat(64), proposal: delivery}})), true);
  assert.equal(db.calls.length, 6);
});

test('another server instance does not repeat a recorded announcement', async () => {
  const {announceLiveProposal, awaitsAnnouncement} = instance();
  const db = dbOf({prior: [{id: 'recorded'}]});
  assert.equal(await announceLiveProposal(db, live()), false);
  assert.deepEqual(db.calls.map(call => call[0]), ['select']);
  assert.equal(awaitsAnnouncement(live()), false);
});

test('only a proposal the owner can decide is announced', async () => {
  const {announceLiveProposal, awaitsAnnouncement} = instance();
  const db = dbOf();
  for (const state of [live({state: 'none'}), live({state: 'authorized'}), live({stale: true}), live({proposal: null})]) {
    assert.equal(awaitsAnnouncement(state), false);
    assert.equal(await announceLiveProposal(db, state), false);
  }
  assert.deepEqual(db.calls, []);
});

test('a failed step is raised as a typed impediment and the proposal stays unannounced for the next attempt', async () => {
  for (const [kind, reason, steps] of [['select', 'announcement_unavailable', ['select']], ['rpc', 'announcement_failed', ['select', 'rpc']], ['insert', 'announcement_unrecorded', ['select', 'rpc', 'insert']]]) {
    const {announceLiveProposal, awaitsAnnouncement} = instance();
    const db = dbOf({fail: {[kind]: 'permission denied'}});
    await assert.rejects(announceLiveProposal(db, live()), error => error.name === 'LifecycleImpediment' && error.reason === reason && error.detail.message === 'permission denied');
    assert.deepEqual(db.calls.map(call => call[0]), steps);
    assert.equal(awaitsAnnouncement(live()), true);
  }
});

test('the per-minute upkeep announces a waiting proposal and respects the retry delay of a recorded impediment', () => {
  const source = readFileSync(new URL('../lib/agents/development.ts', import.meta.url), 'utf8');
  const body = source.slice(source.indexOf('export async function maintainDeliveryAuthorizations()'));
  const start = body.indexOf("if(action==='wait'){");
  assert.ok(start > 0);
  const waiting = body.slice(start, body.indexOf('// The same impediment on an unchanged state', start));
  assert.match(waiting, /if\(awaitsAnnouncement\(live\)&&!impedimentBacksOff\(await latestImpediment\(authority\.project_id,task\.id\),snapshotHash\)\)\s*await announceLiveProposal\(db as unknown as AnnouncementDb,live\);\s*continue;\s*\}/);
});
