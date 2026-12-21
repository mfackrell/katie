import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const config=JSON.parse(readFileSync(new URL('../vercel.json',import.meta.url),'utf8'));
const preservedDisabled=[
 'fix/owner-renewal-resume-controls-20261116',
 'fix/commissioning-diagnostics-1061',
 'codex/visual-review-integration',
 'fix/scoped-root-delegation-retry-20261114',
 'fix/management-loop-1048',
 'fix/paused-expired-window-renewal-1050',
 'fix/generated-image-perception-20261116',
 'fix/generated-image-recall-20261116'
];

test('Git main cannot automatically deploy or reassign original DO production alias',()=>{
 assert.deepEqual(config.git.deploymentEnabled.main,false,
  'main production releases must use the guarded operator, not a Git push');
 assert.deepEqual(config.git.deploymentEnabled['*'],undefined,
  'Other feature branches retain Vercel default preview deployment behavior');
 for(const [branch,enabled] of Object.entries(config.git.deploymentEnabled)){
  assert.equal(enabled,false,'No wildcard true override or reenabled branch: '+branch);
 }
});

test('feature branch previews, existing opt-outs, production cron and chat settings are preserved',()=>{
 const rules=config.git.deploymentEnabled;
 for(const branch of preservedDisabled)assert.equal(rules[branch],false,branch);
 assert.equal(rules['fix/protected-release-example'],undefined,
  'Ordinary feature PRs continue generating preview deployments');
 assert.equal(config.functions['app/api/chat/route.ts'].maxDuration,800);
 assert.equal(config.crons.length,10,'Existing application cron schedule must not be dropped');
 assert.ok(config.crons.some(x=>x.path==='/api/internal/conversation-grading'
  &&x.schedule==='2 */3 * * *'),'Conversation grading runs every 3 hours, off the registry refresh ticks');
 assert.ok(config.crons.some(x=>x.path==='/api/internal/missions/run'
  &&x.schedule==='* * * * *'),'Existing orchestrator cron must remain');
 assert.ok(!('github' in config&&config.github?.enabled===false),
  'Do not globally disconnect GitHub or disable preview branch development');
});

// The release phase's deploy hook, once configured, is a live trigger for whoever holds its URL: with automatic domain
// assignment every production deployment it creates goes live. Vercel lets no agent confirm the deletion of a hook. So
// every document that gives the configuration order stores only a new hook first, has a person delete every other hook
// (one whose URL someone without access to the Vercel project could read before automatic assignment is turned on),
// turns automatic assignment on, and deploys once a checked commit.
const prose=path=>readFileSync(new URL('../'+path,import.meta.url),'utf8').replace(/\s+/g,' ');
const configuration=[
 ['store only a new hook',/create a new deploy hook of (?:`main`|the default branch) for the release phase and store only its URL as the sensitive production variable `PROJECT_RELEASE_PRODUCTION_DEPLOY_HOOK`/i],
 ['never store an earlier hook',/never store (?:a hook that existed before|a hook that existed before this step)/i],
 ['delete every other hook',/delete every other deploy hook of the project/i],
 ['a person deletes',/Deleting a hook needs a person's confirmation at Vercel; an agent never deletes one alone/],
 ['a readable hook goes before step 3',/whose URL was ever shown where someone without access to the Vercel project could read it[^.;]*? is deleted before step 3, by a person/],
 ['a remaining hook is named',/the release record then names it, says where its URL was shown, and asks the owner to delete it/],
 ['turn on automatic assignment and read it back',/turn on automatic (?:domain )?assignment[^.;]*? and read it back/i],
 ['deploy once a checked commit',/make one production deployment, of the commit production runs now or of the head of (?:`main`|the default branch) once its `ci` \(with its `gate` job\), `migrate-and-deploy` and `website-reviews` succeeded on exactly that commit/i],
 ['the variable from that deployment on',/reads the variable only from this deployment on/],
 ['the invariant',/Never turn automatic assignment on while a deploy hook exists whose URL someone without access to the Vercel project could read; if one is found while assignment is on, a person deletes it at once/],
 ['replace with a new hook before deleting the old one',/To replace the release phase's hook: create a new hook(?: of `main`)?, replace the variable with only its URL, make one production deployment as in step 4, then delete the old hook/]
];
test('the deploy hook is configured with a new hook, the others deleted by a person, before automatic assignment is turned on, in every document',()=>{
 for(const path of ['docs/deployment.md','docs/developer-orchestrator/general-delivery.md','CLAUDE.md']){
  const text=prose(path);
  // Each step is found after the one before it.
  let from=text.search(configuration[0][1]);
  assert.ok(from>=0,path+': '+configuration[0][0]);
  const found=[from];
  for(let i=1;i<configuration.length;i++){
   const at=text.slice(from).search(configuration[i][1]);
   assert.ok(at>0,path+': '+configuration[i-1][0]+' before '+configuration[i][0]);
   from+=at;
   found.push(from);
  }
  // Nothing before the step that turns automatic assignment on (after the deletions) turns it on.
  const turnOn=configuration.findIndex(([name])=>name==='turn on automatic assignment and read it back');
  assert.doesNotMatch(text.slice(0,found[turnOn]),/turn (?:on automatic|automatic (?:domain )?assignment on)/i,path);
  assert.match(text,/deleting a hook revokes every copy of its URL/i,path);
  // The order of bcc86412 (every hook deleted first, by whoever configures) and its invariant are gone.
  assert.doesNotMatch(text,/delete every existing deploy hook|first delete every|created before the first step/i,path);
  assert.doesNotMatch(text,/first turn on automatic|automatic assignment on, a new deploy hook/i,path);
  assert.doesNotMatch(text,/(?:deleting|delete) or regenerat/i,path+': regenerating is no revocation step');
 }
 // The fence note is procedure for when the setting is turned on, never a record that it is or has been on.
 const fence=prose('docs/qualification/mission79-production-release-fence.md');
 assert.doesNotMatch(fence,/as the first step/i);
 assert.match(fence,/When automatic assignment is turned on for the release phase, in the order of `docs\/deployment\.md`/);
 assert.match(fence,/it is turned on \(`autoAssignCustomDomains=true`\) as the third step of configuring/);
 assert.match(fence,/It is turned on only after a new hook was stored and a person deleted every other deploy hook whose URL someone without access to the Vercel project could read/);
 assert.match(fence,/Never turn it on while such a hook exists; if one is found while the setting is on, a person deletes it at once\./);
 assert.match(fence,/The release record of the release that turns the setting on states when it was turned on and read back/);
 assert.match(fence,/Turn the setting on again afterwards, only while no deploy hook exists whose URL someone without access to the Vercel project could read, and read it back\./);
 assert.doesNotMatch(fence,/\bsince (?:January|February|March|April|May|June|July|August|September|October|November|December|\d{4}-\d{2}-\d{2})/i);
 assert.doesNotMatch(fence,/automatic domain assignment turned on\b|(?:is|has been|was) (?:turned )?on since/i);
 assert.doesNotMatch(fence,/delete or regenerate the deploy hook|every earlier deploy hook of the project was deleted/i);
});
