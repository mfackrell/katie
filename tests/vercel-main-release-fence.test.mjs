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
// assignment every production deployment it creates goes live. So every document that gives the configuration order
// deletes every existing hook first and stores only a new one, and turns automatic assignment on only after that.
const prose=path=>readFileSync(new URL('../'+path,import.meta.url),'utf8').replace(/\s+/g,' ');
const configuration=[
 ['delete every existing hook',/delete every existing deploy hook of the Vercel project/i],
 ['store only a new hook',/create a new deploy hook of (?:`main`|the default branch) and store only its URL as the sensitive production variable `PROJECT_RELEASE_PRODUCTION_DEPLOY_HOOK`/i],
 ['turn on automatic assignment and read it back',/turn on automatic (?:domain )?assignment[^.;]*? and read it back/i],
 ['deploy once',/make one production deployment\b[^.]*?which carries the variable to the runtime/i]
];
test('the deploy hook is configured with a new hook before automatic assignment is turned on, in every document',()=>{
 for(const path of ['docs/deployment.md','docs/developer-orchestrator/general-delivery.md','CLAUDE.md']){
  const text=prose(path);
  const at=configuration.map(([step,pattern])=>{const match=pattern.exec(text);assert.ok(match,path+': '+step);return match.index;});
  for(let i=1;i<at.length;i++)assert.ok(at[i-1]<at[i],path+': '+configuration[i-1][0]+' before '+configuration[i][0]);
  assert.match(text,/Never turn automatic assignment on while a deploy hook created before the first step still exists/,path);
  assert.doesNotMatch(text,/first turn on automatic|automatic assignment on, a new deploy hook/i,path);
  assert.doesNotMatch(text,/(?:deleting|delete) or regenerat/i,path+': regenerating is no revocation step');
 }
 const fence=prose('docs/qualification/mission79-production-release-fence.md');
 assert.doesNotMatch(fence,/as the first step/i);
 assert.match(fence,/turned on \(`autoAssignCustomDomains=true`\) as the third step of configuring/);
 assert.match(fence,/It is turned on only after every earlier deploy hook of the project was deleted and a new hook was stored/);
 assert.match(fence,/If the setting is found on while an earlier hook still exists, delete that hook at once\./);
 assert.doesNotMatch(fence,/delete or regenerate the deploy hook/i);
});
