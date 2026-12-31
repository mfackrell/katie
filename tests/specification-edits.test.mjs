import test from 'node:test';
import assert from 'node:assert/strict';
import {modules} from './helpers/load-project-modules.mjs';
import {gameFixture} from './fixtures/game-project.mjs';

// The recorded planning of a game project wrote its whole plan again for every correction, nine times because of one rule
// whose status was "unresolved", which the refusal did not name. The defects below are the ones of that record.
const load=modules();
const {planProblems,validateProjectPlan,canonical}=load('@/lib/projects/contract');
const {applySpecificationEdits,currentSpecification,editableSpecification}=load('@/lib/missions/specification-edits');
const STATEMENTS=['Build a counter.'];
function saved(change=()=>{}){
 const f=gameFixture(),plan={name:'Counter',summary:'A counter.',requirements:['It starts at zero','It adds one'],allowedPaths:f.allowedPaths,
  milestones:[{title:'Counter',instruction:'Build it.',contract:f.contract}],finalContract:f.contract,game:f.game,
  definitionOfDone:{outcomes:[{statements:[1],criteria:['A click adds one'],verify:[{live:'Count'}]}],context:[],live:[{name:'Count',signedIn:false,steps:[{action:'goto',path:'/counter'},{action:'click',selector:'#increment'},{action:'expectText',selector:'#count',value:'1'}]}]}};
 change(plan);return JSON.stringify(plan);
}
const edit=(base,...edits)=>applySpecificationEdits(base,JSON.stringify({edits}));
const problems=text=>planProblems(JSON.parse(text),true,STATEMENTS);
const openRule=plan=>{plan.game.rules.rules.push({id:'r-draw',description:'When is it a draw',category:'other',status:'unresolved',sourceIds:['brief']});
 plan.game.rules.unknowns.push({id:'u-draw',question:'Automatic or claimed?',status:'open',blocking:true,ruleIds:['r-draw']});};

test('every defect of a draft is named at once, with its field',()=>{
 assert.deepEqual(problems(saved()),[]);
 const text=saved(p=>{openRule(p);p.definitionOfDone.live.push({name:'Smoke',signedIn:false,steps:[{action:'goto',path:'/'},{action:'expectVisible',selector:'#home'}]});}),found=problems(text).join('\n');
 assert.match(found,/game\.rules\.rules\[id=r-draw\]\.status is "unresolved"/);assert.match(found,/game\.rules\.unknowns\[id=u-draw\] is open and blocking/);
 assert.match(found,/Live check "Smoke" proves nothing/);assert.match(found,/Live check "Smoke" proves no outcome/);
 // A broken form does not hide the rest.
 const broken=problems(saved(p=>{openRule(p);p.definitionOfDone.context=[{statement:1}];})).join('\n');
 assert.match(broken,/definitionOfDone\.context\[0\]: Expected number, received object/);assert.match(broken,/rules\[id=r-draw\]/);
 // Two scenarios with their own defect are both named.
 assert.equal(problems(saved(p=>{for(const s of p.game.acceptance.scenarios)s.ruleIds=['unknown-rule'];})).filter(x=>/^Game contract invalid: scenario (model|browser) ruleIds references must resolve/.test(x)).length,2);
});

test('the diagnosis accepts nothing that the validation refuses, and refuses nothing that it accepts',()=>{
 for(const change of [()=>{},openRule,p=>{p.allowedPaths=['.env'];},p=>{p.milestones[0].contract={...p.milestones[0].contract,path:'/else'};},p=>{delete p.game.rules.sources;},p=>{p.game.acceptance.scenarios.pop();},p=>{p.summary='';},p=>{p.game.enginePath='lib/other.ts';}]){
  const text=saved(change);let valid=true;try{validateProjectPlan(JSON.parse(text));}catch{valid=false;}
  assert.equal(planProblems(JSON.parse(text),true,null).length===0,valid,text.slice(0,80));
 }
});

test('an edit changes the place it names, and everything else stays word for word',()=>{
 const base=saved(openRule),{text,specificationEdits}=edit(base,{op:'remove',path:'game.rules.rules[id=r-draw]'},{op:'remove',path:'game.rules.unknowns[id=u-draw]'});
 assert.equal(canonical(JSON.parse(text)),canonical(JSON.parse(saved())));assert.deepEqual(problems(text),[]);
 assert.equal(specificationEdits.edits.length,2);assert.notEqual(specificationEdits.baseHash,specificationEdits.resultHash);
 // The recorded defect: an object where a number belongs.
 const form=saved(p=>{p.definitionOfDone.context=[{statement:1}];});
 assert.deepEqual(problems(edit(form,{op:'remove',path:'definitionOfDone.context[0]'}).text),[]);
});

test('a scenario stands once for its writer, and an edit reaches every copy of it',()=>{
 const base=saved(),view=editableSpecification(base);
 assert.deepEqual(view.finalContract,{path:'/counter',scenariosRef:'game.acceptance.scenarios'});assert.equal(view.milestones[0].contractRef,'finalContract');
 const steps=[{action:'click',selector:'#increment'},{action:'click',selector:'#increment'},{action:'expectText',selector:'#count',value:'2'}];
 const plan=validateProjectPlan(JSON.parse(edit(base,{op:'set',path:'game.acceptance.scenarios[id=browser].steps',value:steps}).text));
 for(const s of [plan.finalContract.scenarios[0],plan.milestones[0].contract.scenarios[0],plan.game.acceptance.scenarios[1]])assert.deepEqual(s.steps,steps);
 // Copies that differ are a defect of the draft. They stay visible, and nothing chooses between them.
 const differ=saved(p=>{p.finalContract={...p.finalContract,scenarios:[{name:'browser',steps:[{action:'expectVisible',selector:'#count'}]}]};});
 assert.equal('scenariosRef' in editableSpecification(differ).finalContract,false);assert.equal(canonical(JSON.parse(edit(differ).text)),canonical(JSON.parse(differ)));
 assert.match(problems(differ).join(),/final browser contract must exactly execute registered game scenarios: finalContract\.scenarios\[0\]\.steps/);
});

test('entries are added, inserted and named by id, name or index',()=>{
 const plan=JSON.parse(edit(saved(),{op:'add',path:'requirements',value:'It resets'},{op:'add',path:'requirements[0]',value:'It is blue'},{op:'set',path:'requirements[1]',value:'It starts at 0'},
  {op:'set',path:'definitionOfDone.live[name="Count"].signedIn',value:true},{op:'set',path:'game.rules.sources[id=brief].edition',value:'v1'}).text);
 assert.deepEqual(plan.requirements,['It is blue','It starts at 0','It adds one','It resets']);
 assert.equal(plan.definitionOfDone.live[0].signedIn,true);assert.equal(plan.game.rules.sources[0].edition,'v1');
});

test('a complete new entry set at its own id joins the list; one with another id is refused',()=>{
 const base=saved(),before=JSON.parse(base).game.rules.rules,rule={...before[0],id:'r-new'};
 const rules=JSON.parse(edit(base,{op:'set',path:'game.rules.rules[id=r-new]',value:rule}).text).game.rules.rules;
 assert.deepEqual(rules,[...before,rule]);
 assert.throws(()=>edit(base,{op:'set',path:'game.rules.rules[id=r-other]',value:rule}),/nothing stands at this path/);
});

test('a whole part is not rewritten, and one edit that cannot be applied changes nothing',()=>{
 const base=saved(),refused=(pattern,...edits)=>assert.throws(()=>edit(base,...edits),pattern);
 for(const path of ['game','game.rules','game.rules.rules','requirements','milestones','definitionOfDone','finalContract'])refused(/whole part of the specification cannot be replaced/,{op:'set',path,value:{}});
 refused(/whole part of the specification cannot be removed/,{op:'remove',path:'definitionOfDone'});
 refused(/edit 2 \(set game\.rules\.rules\[id=none\]\.status\): nothing stands at this path\nedit 3 \(remove requirements\[9\]\): nothing stands/,{op:'set',path:'summary',value:'New'},{op:'set',path:'game.rules.rules[id=none].status',value:'verified'},{op:'remove',path:'requirements[9]'});
 refused(/the path cannot be read/,{op:'set',path:'__proto__.x',value:1});refused(/the path cannot be read/,{op:'set',path:'game..rules',value:1});
 assert.throws(()=>applySpecificationEdits(base,base),/complete specification\. Return only the edits/);
 assert.throws(()=>applySpecificationEdits(base,'I cannot'),/no JSON object/);
 assert.throws(()=>edit(base,...Array(41).fill({op:'set',path:'summary',value:'x'})),/at most 40 edits/);
});

test('the writer is shown the version once, what is wrong with it, and its size',()=>{
 const shown=currentSpecification(saved(openRule),true,STATEMENTS);
 assert.match(shown.validationProblems.join(),/r-draw/);assert.match(shown.status,/NOT APPROVED/);assert.equal(shown.characterLimit,40000);assert.ok(shown.characters>500);
 assert.equal(JSON.stringify(shown.specification).split('"#increment"').length-1,2,'the scenario of the contract and the step of the live check');
});
