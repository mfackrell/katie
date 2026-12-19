// What a reviewer may reject work for. A review that may fail work for anything it would have
// done differently never ends: every repair changes something, and the next review rejects the
// change. Reviewers are therefore given one standard, stated by the platform for every project:
// defects against the request, and for screenshots material failures against its requirements.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {VISUAL_PROFILES,bindVisualReview} from '../scripts/project-visual-check.mjs';

const read=path=>readFileSync(new URL('../'+path,import.meta.url),'utf8');
const child=read('scripts/benchmark/native-development-child.mjs');
const constant=name=>{const found=child.match(new RegExp('\\nconst '+name+"=' (.*)';\\n"));assert.ok(found,name);return found[1];};
const sha=n=>String(n).repeat(64).slice(0,64);

test('a screenshot fails only for a material visual failure against the requirements; placement that they do not state is the choice of the implementer',()=>{
 const standard=constant('visualStandard');
 assert.match(standard,/^A MATERIAL VISUAL FAILURE is one of these and nothing else:/);
 assert.match(standard,/something the original requirements call for is missing from the view in which they expect it, is cut off, is covered by other content, or cannot be read or operated at this size/);
 assert.match(standard,/contradicts a placement, layout or appearance that the original requirements state/);
 assert.match(standard,/Position, alignment, spacing, empty space, proportions and styling that the requirements do not state are the choice of the implementer/);
 assert.match(standard,/never fail a profile and are never a reason to reject the work/);
 assert.match(standard,/A profile passes exactly when its screenshot shows no material visual failure\.$/);
});

test('a regression is something that worked or met a requirement before and no longer does; a difference is not one',()=>{
 const regression=constant('regressionStandard');
 assert.match(regression,/^A REGRESSION \(comparison\.regression true\) is only this:/);
 assert.match(regression,/something that PRIOR showed visible, readable and operable, or in a state the original requirements state, and that CURRENT no longer shows so/);
 assert.match(regression,/Content that moved, was resized or was restyled is a difference to describe in comparison\.findings, not a regression/);
 assert.match(regression,/never fail it for differing from PRIOR/);
});

test('changes are requested only for a defect against the request, never for a preference it does not state',()=>{
 const grounds=constant('reviewStandard');
 assert.match(grounds,/^GROUNDS FOR CHANGES_REQUESTED: only a defect, which is a requirement of the request that the work does not meet, behaviour that is wrong or unsafe, or a change outside the approved scope\./);
 assert.match(grounds,/A preference that the request does not state \(naming, structure, style, placement\) is not a defect/);
 assert.match(grounds,/never a reason for CHANGES_REQUESTED\.$/);
});

test('every review of a coding run is given the standards, where it is told what to report',()=>{
 assert.match(child,/\(reviewing\?prompts\[phase\]\+reviewStandard\+' If \/trusted\/review-findings\.txt is supplied/,'both review phases');
 assert.match(child,/hashes alone are not comparison evidence\.'\+regressionStandard:'No prior captured candidate is available/,'only where a prior candidate is shown');
 assert.match(child,/Report any material visual failure as CHANGES_REQUESTED, with actionable findings\.'\+visualStandard\+' In your final reply include exactly one line VISUAL_REVIEW=/);
 // The words that the qualification harnesses recognise each phase by are unchanged.
 for(const words of ['fresh independent reviewer','Request changes if prior findings remain','Fix only the independent reviewer findings in approved scope'])assert.ok(child.includes(words),words);
 assert.match(child,/Missing\/uncertain evidence cannot pass\./,'a reviewer still cannot pass what it cannot see');
 assert.match(child,/Click-test success and DOM visibility do not prove visible UI\./);
});

test('the reviewer of the deployed result is held to the same words',()=>{
 const worker=read('lib/missions/worker.ts');
 assert.ok(worker.includes('material failures of the approved interface requirements. '+constant('visualStandard')+' Deterministic measurements are evidence'),'same definition, in the deployed visual acceptance instruction');
 assert.match(worker,/A material visual failure must also fail the corresponding original-outcome acceptance check\./);
});

test('the standards are general: no project, game, tool or size is named',()=>{
 for(const name of ['visualStandard','regressionStandard','reviewStandard'])
  assert.doesNotMatch(constant(name),/tic-tac|\btoe\b|checkers|chess|board|milestone|mission|iphone|\d+\s?px|playwright/i,name);
});

test('a described difference leaves a profile passed; a regression or a failed profile still stops the review from passing',()=>{
 const capture=(p,i)=>({id:p.id,screenshot:{sha256:sha(i+1)},reviewScreenshot:{sha256:sha(i+1)},previousScreenshot:{sha256:sha(9)}});
 const evidence={manifest:{projectId:'project',headSha:'c'.repeat(40),previousHeadSha:'b'.repeat(40),contractHash:sha(7),profiles:VISUAL_PROFILES.map(capture)},manifestHash:sha(8)};
 const accepted=new Set(evidence.manifest.profiles.map(p=>p.reviewScreenshot.sha256));
 const profile=(p,over={})=>({id:p.id,passed:true,findings:'Everything the request calls for is visible, readable and operable.',
  comparison:{regression:false,findings:'The content sits lower than in PRIOR; nothing that was usable there is lost.'},...over});
 const decide=(verdict,change=()=>({}))=>bindVisualReview(evidence,{verdict,visualReview:{headSha:evidence.manifest.headSha,profiles:VISUAL_PROFILES.map((p,i)=>profile(p,change(i)))}},accepted);
 const moved=decide('pass');
 assert.equal(moved.passed,true,'moved content is a difference');assert.ok(moved.profiles.every(p=>p.passed));
 const regressed=decide('pass',i=>i===2?{comparison:{regression:true,findings:'The control that PRIOR showed is cut off in CURRENT.'}}:{});
 assert.equal(regressed.passed,false);assert.deepEqual(regressed.profiles.map(p=>p.passed),[true,true,false,true,true,true]);
 const failed=decide('pass',i=>i===4?{passed:false,findings:'A required control is covered by other content.'}:{});
 assert.equal(failed.passed,false);assert.equal(failed.profiles[4].passed,false);
 assert.equal(decide('changes_requested').passed,false,'the verdict of the reviewer still decides');
});
