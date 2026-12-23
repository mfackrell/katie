import {isDeepStrictEqual} from 'node:util';
// Game-domain contract only: no executive orchestration or authority to deploy.
const PREFIX = 'Game contract invalid: ';
const ok = (condition, message) => { if (!condition) throw Error(PREFIX + message); return true; };
const object = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const list = x => Array.isArray(x) ? x : [];
const label = x => typeof x === 'string' && x.trim().length > 0;
const id = x => label(x) && /^[a-z][a-z0-9-]{0,79}$/.test(x);
const json = value => {try {return isDeepStrictEqual(JSON.parse(JSON.stringify(value)),value)} catch {return false}};
function ids(items, name) {
  ok(Array.isArray(items) && items.length > 0, name + ' must be nonempty');
  const found = new Set();
  for (const item of items) {
    ok(object(item) && id(item.id) && !found.has(item.id), name + ' needs unique stable ids');
    found.add(item.id);
  }
  return found;
}
function refs(values, allowed, name, check=ok) {
  if(check(Array.isArray(values) && values.length > 0 && values.every(value=>allowed.has(value)),name+' references must resolve'))
    check(new Set(values).size===values.length,name+' contains duplicate references');
}
// The acceptance formats these tools read. A plan of a later format needs tools that name its version.
export const GAME_ACCEPTANCE_VERSIONS=Object.freeze([1,2]);
// A module the verifier loads by itself: the engine, and under version 2 the computer player.
const modulePath = path => typeof path==='string' && /^(?:app|lib)\/[a-zA-Z0-9_/-]+\.(?:ts|mjs)$/.test(path) && !path.split('/').includes('..');
export const GAME_RULE_CATEGORIES = Object.freeze(['setup','action','turn','phase','combat','randomness','information','victory','persistence','reset','ui','other']);
const categories = new Set(GAME_RULE_CATEGORIES);
export function validateGameRules(spec) {
  ok(object(spec) && spec.schemaVersion===1 && object(spec.game),'schemaVersion/game required');
  ok(id(spec.game.id) && label(spec.game.title) && label(spec.game.edition) && ['original','reproduction'].includes(spec.game.kind),'identify game and edition');
  const sourceIds=ids(spec.sources,'sources');
  for(const source of spec.sources){
    ok(['user','official','authorized_reference','other'].includes(source.kind) && label(source.reference),'source needs kind and reference');
    if(source.kind==='official')ok(label(source.edition),'official source needs edition');
  }
  const ruleIds=ids(spec.rules,'rules');
  const invalidCategories=spec.rules.filter(rule=>!categories.has(rule.category));
  ok(invalidCategories.length===0,'unsupported rule categories: '+invalidCategories.map(rule=>rule.id+'='+String(rule.category)).join(', ')+'. Allowed categories: '+GAME_RULE_CATEGORIES.join(', '));
  const unresolvedRules=[];
  for(const rule of spec.rules){
    ok(label(rule.description) && categories.has(rule.category) && ['verified','approved_interpretation','unresolved'].includes(rule.status),'rule '+rule.id+' incomplete');
    refs(rule.sourceIds,sourceIds,'rule '+rule.id+' sourceIds');
    if(rule.status==='approved_interpretation')ok(rule.sourceIds.some(sourceId=>spec.sources.find(s=>s.id===sourceId).kind==='user'),'approved interpretation requires user decision source');
    if(rule.status==='unresolved')unresolvedRules.push(rule.id);
  }
  ok(Array.isArray(spec.unknowns),'unknowns array is required');
  const seenUnknowns=new Set();
  const unresolvedBlocking=[];
  for(const unknown of spec.unknowns){
    ok(object(unknown) && id(unknown.id) && !seenUnknowns.has(unknown.id),'unknowns need unique ids');
    seenUnknowns.add(unknown.id);
    ok(label(unknown.question) && ['open','resolved'].includes(unknown.status) && typeof unknown.blocking==='boolean','unknown '+unknown.id+' incomplete: require question, status (open|resolved) and boolean blocking; description alone is not a question');
    refs(unknown.ruleIds,ruleIds,'unknown '+unknown.id+' ruleIds');
    if(unknown.status==='resolved')refs([unknown.decisionSourceId],sourceIds,'resolution source');
    if(unknown.status==='open' && unknown.blocking)unresolvedBlocking.push(unknown.id);
  }
  const invariantIds=ids(spec.invariants,'invariants');
  for(const invariant of spec.invariants){
    ok(label(invariant.description),'invariant needs description');
    refs(invariant.ruleIds,ruleIds,'invariant '+invariant.id+' ruleIds');
  }
  ok(object(spec.stateModel) && json(spec.stateModel.initialState) && Array.isArray(spec.stateModel.phases) && spec.stateModel.phases.every(label),'stateModel needs serializable initialState and phases');
  return {gameId:spec.game.id,sourceIds,ruleIds,invariantIds,unresolvedRules,unresolvedBlocking};
}
// One scenario by itself, the same for both versions. Version 1 stops at the first violation: its check throws. The check
// of version 2 collects, so nothing here may rely on an earlier rule having held.
function checkScenario(s,rules,covered,check) {
  check(label(s.description) && ['model','browser'].includes(s.kind),'scenario '+s.id+' needs kind/description');
  refs(s.ruleIds,rules.ruleIds,'scenario '+s.id+' ruleIds',check);
  refs(s.invariantIds,rules.invariantIds,'scenario '+s.id+' invariantIds',check);
  for(const r of list(s.ruleIds)){check(!rules.unresolvedRules.includes(r),'scenario '+s.id+' claims unresolved rule '+r);covered.add(r)}
  if(!check(Array.isArray(s.steps) && s.steps.length>0,'scenario '+s.id+' needs steps'))return;
  if(s.kind==='model')check(s.steps.every(step=>object(step) && object(step.action) && label(step.action.type) && json(step.action) && json(step.expectedState)),'model scenario '+s.id+' needs exact expected states');
  if(s.kind!=='browser'||!check(s.steps.every(step=>object(step) && ['goto','click','fill','expectText','expectVisible'].includes(step.action)),'unsupported browser action'))return;
  check(s.steps.some(step=>['expectText','expectVisible'].includes(step.action)),'browser scenario '+s.id+' needs assertion');
  check(s.steps.every(step=>step.action==='goto'?typeof step.path==='string' && step.path.startsWith('/') && !step.path.startsWith('//') : label(step.selector)),'browser scenario '+s.id+' invalid path/selector');
  check(s.steps.every(step=>!['fill','expectText'].includes(step.action)||typeof step.value==='string'),'browser expected value missing');
}
const NEEDS_BOTH='a browser game needs model and real-browser contracts';
export function validateGameAcceptance(spec,acceptance) {
  if(object(acceptance) && acceptance.schemaVersion===2){const {found,result}=acceptanceTwo(spec,acceptance);refuse(found);return result;}
  const rules=validateGameRules(spec);
  ok(object(acceptance) && acceptance.schemaVersion===1 && acceptance.gameId===spec.game.id,'acceptance schema/game mismatch');
  // Version 1 has no meaning for these keys. Ignoring them would let a plan declare a check that nobody makes.
  const later=['opponent','positions'].filter(key=>Object.hasOwn(acceptance,key));
  ok(later.length===0,later.join(' and ')+' requires acceptance schemaVersion 2');
  const scenarioIds=ids(acceptance.scenarios,'scenarios');
  const covered=new Set();let model=0,browser=0;
  for(const s of acceptance.scenarios){
    ok(!Object.hasOwn(s,'from'),'from in scenario '+s.id+' requires acceptance schemaVersion 2');
    checkScenario(s,rules,covered,ok);
    if(s.kind==='model')model++;else browser++;
  }
  ok(model>0 && browser>0,NEEDS_BOTH);
  const missing=spec.rules.filter(rule=>rule.status!=='unresolved'&&!covered.has(rule.id)).map(rule=>rule.id);
  ok(missing.length===0,missing.map(id=>'approved rule '+id+' missing acceptance coverage').join('; '));
  return {gameId:spec.game.id,scenarioCount:scenarioIds.size,modelScenarioCount:model,browserScenarioCount:browser,pendingAmbiguities:rules.unresolvedBlocking,contractReady:rules.unresolvedBlocking.length===0&&rules.unresolvedRules.length===0};
}
// ---- Version 2: the computer player and late positions.
// The categories of rules that the engine decides. What the engine does is proved by replaying it, not by a picture.
const ENGINE_CATEGORIES=['action','turn','phase','combat','victory'];
const shortId=x=>typeof x==='string' && /^[a-z][a-z0-9-]{0,39}$/.test(x);
const kindOf=x=>x===null?'null':Array.isArray(x)?'array':typeof x;
const strange=(value,allowed)=>Object.keys(value).filter(key=>!allowed.includes(key)).join(', ');
// Platform bounds, not the numbers of one game: positions keep the plan and the sampling small, and all games of a plan
// are played within one allowance of the verifier (scripts/project-game-probe.mjs).
const MAX_POSITIONS=24,MAX_LEVELS=4,MAX_GAMES=20,MOVE_MS=[50,5000];
// What a writer reads of a refusal is bounded, so violations that do not fit are counted and none is cut in the middle.
const MESSAGE_LIMIT=1500;
function refuse(found) {
  if(!found.length)return;
  const room=MESSAGE_LIMIT-PREFIX.length,more=count=>count?'; and '+count+' more':'';
  let count=1,text=found[0].slice(0,room-more(found.length).length);
  while(count<found.length && (text+'; '+found[count]+more(found.length-count-1)).length<=room)text+='; '+found[count++];
  throw Error(PREFIX+text+more(found.length-count));
}
// Collects what does not hold; `gather` takes over what a rule that stops at its first violation threw.
function collector() {
  const found=[];
  const check=(condition,message)=>{if(!condition && !found.includes(message))found.push(message);return Boolean(condition)};
  const gather=run=>{try{return run()}catch(error){check(false,error.message.replace(PREFIX,''));return undefined}};
  return {found,check,gather};
}
function checkPositions(positions,initial,check) {
  const known=new Set();
  if(!check(Array.isArray(positions) && positions.length>0 && positions.length<=MAX_POSITIONS,'positions must list 1 to '+MAX_POSITIONS+' positions {id,state}'))return known;
  check(object(initial),'positions need an initialState that is a JSON object');
  for(const [index,p] of positions.entries()){
    if(!check(object(p) && shortId(p.id),'position '+(index+1)+' needs an id like late-capture (at most 40 characters of a-z, 0-9 and -)'))continue;
    check(!known.has(p.id),'position '+p.id+' is declared twice');known.add(p.id);
    const extra=strange(p,['id','state']);check(!extra,'position '+p.id+' has unknown keys: '+extra);
    if(!check(object(p.state) && json(p.state),'position '+p.id+' needs state: the top-level fields of initialState that differ')||!object(initial))continue;
    const lacking=Object.keys(p.state).filter(key=>!Object.hasOwn(initial,key));
    check(!lacking.length,'position '+p.id+' has fields that initialState lacks: '+lacking.join(', '));
    for(const [key,value] of Object.entries(p.state))if(Object.hasOwn(initial,key) && value!==null && initial[key]!==null)
      check(kindOf(value)===kindOf(initial[key]),'position '+p.id+' field '+key+' must be of kind '+kindOf(initial[key])+' as in initialState, not '+kindOf(value));
    check(Object.entries(p.state).some(([key,value])=>!isDeepStrictEqual(value,initial[key])),'position '+p.id+' is the initial state: list the fields that differ');
  }
  return known;
}
function checkOpponent(opponent,check) {
  if(opponent===null)return;
  if(!check(object(opponent),'opponent must be {path,levels,movems?}, or null when the game has no computer player'))return;
  const extra=strange(opponent,['path','levels','movems']);check(!extra,'opponent has unknown keys: '+extra);
  check(modulePath(opponent.path),'opponent.path must name a .ts or .mjs file under app/ or lib/');
  check(opponent.movems===undefined||Number.isInteger(opponent.movems) && opponent.movems>=MOVE_MS[0] && opponent.movems<=MOVE_MS[1],'opponent.movems must be an integer from '+MOVE_MS.join(' to '));
  if(!check(Array.isArray(opponent.levels) && opponent.levels.length>0 && opponent.levels.length<=MAX_LEVELS,'opponent.levels must list 1 to '+MAX_LEVELS+' levels {id,sound,beats?}'))return;
  const names=opponent.levels.map(level=>object(level)?level.id:undefined);let games=0;
  for(const [index,level] of opponent.levels.entries()){
    if(!check(object(level) && shortId(level.id),'level '+(index+1)+' needs an id like hard (at most 40 characters of a-z, 0-9 and -)'))continue;
    check(level.id!=='random','a level may not be called random: that word names the verifier\'s own random player');
    check(names.indexOf(level.id)===index,'level '+level.id+' is declared twice');
    const other=strange(level,['id','sound','beats']);check(!other,'level '+level.id+' has unknown keys: '+other);
    check(typeof level.sound==='boolean','level '+level.id+' needs sound: true or false');
    if(level.beats===undefined)continue;
    const [against,wins,total]=list(level.beats);
    if(!check(Array.isArray(level.beats) && level.beats.length===3 && Number.isInteger(wins) && Number.isInteger(total) && wins>=1 && wins<=total,'level '+level.id+' beats must be [<level id> or "random", wins, games] with 1 <= wins <= games'))continue;
    check(against==='random'||against!==level.id && names.includes(against),'level '+level.id+' beats must name another declared level or "random"');
    games+=total;
  }
  check(games<=MAX_GAMES,'all beats games of a plan together must be at most '+MAX_GAMES+', not '+games);
}
// The positions a browser step opens: the page reads them from the query of its address.
const openedPositions=step=>{try{return object(step) && step.action==='goto'?new URL(step.path,'http://page.invalid').searchParams.getAll('position'):[]}catch{return []}};
// A writer has few drafts, so every violation is found in one pass, also in a draft that is malformed elsewhere.
function acceptanceTwo(spec,acceptance) {
  const {found,check,gather}=collector();
  const named=items=>new Set(list(items).filter(object).map(item=>item.id));
  const ruleList=object(spec)?list(spec.rules).filter(object):[],gameId=object(spec) && object(spec.game)?spec.game.id:undefined;
  const checked=gather(()=>validateGameRules(spec));
  const rules=checked??{ruleIds:named(ruleList),invariantIds:named(object(spec)?spec.invariants:[]),unresolvedRules:ruleList.filter(rule=>rule.status==='unresolved').map(rule=>rule.id),unresolvedBlocking:[]};
  const extra=strange(acceptance,['schemaVersion','gameId','scenarios','opponent','positions']);check(!extra,'acceptance has unknown keys: '+extra);
  check(acceptance.gameId===gameId,'acceptance schema/game mismatch: gameId must be '+gameId);
  const positions=checkPositions(acceptance.positions,object(spec) && object(spec.stateModel)?spec.stateModel.initialState:undefined,check);
  if(check(Object.hasOwn(acceptance,'opponent'),'acceptance needs opponent: {path,levels,movems?}, or null when the game has no computer player'))checkOpponent(acceptance.opponent,check);
  gather(()=>ids(acceptance.scenarios,'scenarios'));
  const scenarios=list(acceptance.scenarios).filter(object),covered=new Set(),replayed=new Set();let opened=0;
  for(const s of scenarios){
    const other=strange(s,['id','description','kind','ruleIds','invariantIds','steps','from']);check(!other,'scenario '+s.id+' has unknown keys: '+other);
    checkScenario(s,rules,covered,check);
    if(s.kind==='model')for(const id of list(s.ruleIds))replayed.add(id);
    if(Object.hasOwn(s,'from')){
      if(s.kind==='browser')check(false,'browser scenario '+s.id+' may not have from: it opens a position with a goto whose path has ?position=<id>');
      else check(positions.has(s.from),'scenario '+s.id+' starts from an undeclared position: '+String(s.from).slice(0,60));
    }
    if(s.kind==='browser')for(const step of list(s.steps)){
      const names=openedPositions(step);if(!names.length)continue;
      if(check(names.length===1 && positions.has(names[0]),'browser scenario '+s.id+' opens an undeclared position: '+names.join(', ').slice(0,120)))opened++;
    }
  }
  const model=scenarios.filter(s=>s.kind==='model').length,browser=scenarios.filter(s=>s.kind==='browser').length;
  check(model>0 && browser>0,NEEDS_BOTH);
  if(positions.size && browser)check(opened>0,'at least one browser scenario must open a position: a goto whose path has ?position=<id>');
  const approved=ruleList.filter(rule=>rule.status!=='unresolved');
  // The remedy is said once; every rule is named.
  approved.filter(rule=>ENGINE_CATEGORIES.includes(rule.category) && !replayed.has(rule.id)).forEach((rule,index)=>check(false,'approved rule '+rule.id+' (category '+rule.category+') is not cited by a scenario of kind model'+(index?'':'; start one from a position when the rule applies late; if it is a rule of the page and not of the engine, its category is ui')));
  for(const rule of approved)check(ENGINE_CATEGORIES.includes(rule.category)||covered.has(rule.id),'approved rule '+rule.id+' missing acceptance coverage');
  return {found,result:{gameId,scenarioCount:scenarios.length,modelScenarioCount:model,browserScenarioCount:browser,pendingAmbiguities:rules.unresolvedBlocking,contractReady:rules.unresolvedBlocking.length===0&&rules.unresolvedRules.length===0}};
}
// The state a registered position stands for: the initial state with the position's fields in place of its own. Without
// an id it is the initial state.
export function positionState(spec,acceptance,id) {
  const initial=structuredClone(spec.stateModel.initialState);
  return id===undefined?initial:{...initial,...structuredClone(acceptance.positions.find(p=>p.id===id).state)};
}
// The first JSON path at which two states differ, with both values (bounded). `near` shows only the characters around the
// first difference of two long texts: a board kept as one text looks the same at its beginning, and in a repair request a
// text without a gap is taken for encoded data and left out.
const ABSENT=Symbol('absent'),NEAR=40;
export function firstDifference(expected,actual,path='$',near=false){
  const show=value=>value===ABSENT?'(absent)':(JSON.stringify(value)??String(value)).slice(0,120);
  if(isDeepStrictEqual(expected,actual))return null;
  const container=value=>value!==null&&typeof value==='object';
  if(container(expected)&&container(actual)&&Array.isArray(expected)===Array.isArray(actual)){
    const keys=Array.isArray(expected)?[...Array(Math.max(expected.length,actual.length)).keys()]:[...new Set([...Object.keys(expected),...Object.keys(actual)])].sort();
    for(const key of keys){
      const has=(value,k)=>Object.prototype.hasOwnProperty.call(value,k);
      const child=firstDifference(has(expected,key)?expected[key]:ABSENT,has(actual,key)?actual[key]:ABSENT,Array.isArray(expected)?path+'['+key+']':/^[A-Za-z_$][\w$]*$/.test(key)?path+'.'+key:path+'['+JSON.stringify(key)+']',near);
      if(child)return child;
    }
  }
  if(near && typeof expected==='string' && typeof actual==='string' && Math.max(expected.length,actual.length)>NEAR){
    let at=0;while(expected[at]===actual[at])at++;
    const from=Math.max(0,at-NEAR/2),part=text=>JSON.stringify(text.slice(from,from+NEAR));
    return{path:path+' character '+(at+1),expected:part(expected),actual:part(actual)};
  }
  return{path,expected:show(expected),actual:show(actual)};
}
export function runGameModelAcceptance(spec,acceptance,applyAction){
  const preflight=validateGameAcceptance(spec,acceptance);ok(typeof applyAction==='function','applyAction must be function');
  const checks=[];
  for(const scenario of acceptance.scenarios.filter(s=>s.kind==='model')){
    let state=positionState(spec,acceptance,scenario.from);
    try{
      for(let i=0;i<scenario.steps.length;i++){
        const step=scenario.steps[i],before=structuredClone(state);
        const next=applyAction(state,structuredClone(step.action));
        ok(isDeepStrictEqual(state,before),'action '+i+' mutated previous state');
        ok(json(next),'action '+i+' returned unserializable state');
        if(!isDeepStrictEqual(next,step.expectedState)){
          const difference=firstDifference(step.expectedState,next,'$',acceptance.schemaVersion===2);
          throw Object.assign(Error(`action ${i} ${(JSON.stringify(step.action)??'').slice(0,120)} disagreed with expected state at ${difference.path}: expected ${difference.expected}, actual ${difference.actual}`),{step:i,difference});
        }
        state=next;
      }
      checks.push({id:scenario.id,passed:true,steps:scenario.steps.length});
    }catch(error){checks.push({id:scenario.id,passed:false,reason:String(error.message).slice(0,600),...(error.difference?{step:error.step,difference:error.difference}:{})})}
  }
  return {gameId:preflight.gameId,passed:checks.length>0&&checks.every(c=>c.passed),modelChecks:checks,browserChecks:'NOT_RUN',readyToRelease:false,pendingAmbiguities:preflight.pendingAmbiguities};
}
const approvedPath=(path,allowedPaths)=>allowedPaths.some(p=>p===path||p.endsWith('/')&&path.startsWith(p));
export function validateProjectGame(game,allowedPaths,finalContract) {
  // Version 2 finds everything in one pass and reports it together; version 1 stops at the first violation.
  const two=object(game) && object(game.acceptance) && game.acceptance.schemaVersion===2,{found,check}=collector(),rule=two?check:ok;
  rule(object(game) && Object.keys(game).sort().join() === ['acceptance','enginePath','rules'].join(),'game registration fields');
  if(rule(modulePath(game.enginePath),'pure engine path required'))rule(approvedPath(game.enginePath,allowedPaths),'engine outside approved paths');
  let preflight;
  if(two){
    const checked=acceptanceTwo(game.rules,game.acceptance),opponent=game.acceptance.opponent;preflight=checked.result;found.push(...checked.found);
    if(object(opponent) && modulePath(opponent.path)){
      check(approvedPath(opponent.path,allowedPaths),'opponent.path is outside approved paths');
      check(opponent.path!==game.enginePath,'opponent.path must differ from enginePath: the computer player is its own file beside the engine');
    }
  }else preflight=validateGameAcceptance(game.rules,game.acceptance);
  rule(preflight.contractReady,'resolve game rules and blocking unknowns before coding');
  const scenarios=list(game.acceptance.scenarios).filter(s=>object(s) && s.kind==='browser').map(s=>({name:s.id,steps:s.steps}));
  rule(isDeepStrictEqual(structuredClone(scenarios),structuredClone(finalContract.scenarios)),'final browser contract must exactly execute registered game scenarios');
  refuse(found);
  return game;
}
