// What the browser stage of a whole checkout leaves when its time runs out after the scenarios have passed.
import test,{after,before} from 'node:test';
import assert from 'node:assert/strict';
import {VISUAL_PROFILES} from '../scripts/project-visual-check.mjs';
import {browserStage} from './helpers/browser-stage.mjs';

const PAGE='<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Game</title></head><body><p id="status">Your turn</p></body></html>';
const contract={path:'/game',firstscreen:[{selector:'#status'}],scenarios:[{name:'Opens',steps:[{action:'expectText',selector:'#status',value:'Your turn'}]}]};
let stage;
before(()=>{stage=browserStage(contract);});
after(()=>stage.remove());

test('captures that the time limit cut off are no result: no scenario is blamed and nothing is kept for review',{timeout:170_000},async()=>{
 for(const [name,jump,reason] of [['in-the-last',{opened:26,by:80_000},/^budget-exceeded: .* during the captures; no result was assumed$/],['before-the-third',{closed:22,by:80_000},/^browserType\.launch: Timeout/]]){
  const {report,details,evidence}=await stage.check(PAGE,name,jump);
  assert.deepEqual([report.passed,details.expired,evidence],[false,true,null],name+JSON.stringify([report,details]));
  assert.deepEqual(report.checks.map(({name,passed})=>[name,passed]),[['Opens',true],['browser runner',false]],name);
  assert.match(report.checks[1].detail,reason,name);
 }
});
test('sheets are not begun when the time that is left is needed for the report',{timeout:170_000},async()=>{
 const {report,details,evidence}=await stage.check(PAGE,'late',{closed:26,left:15_000});
 assert.deepEqual([report.passed,details.expired],[true,false],JSON.stringify([report,details]));
 assert.deepEqual(details.notes,['review-sheets-skipped: the time allowed for the sheets ran out ('+VISUAL_PROFILES.filter(({isMobile})=>isMobile).map(({id})=>id).join(', ')+')']);
 assert.deepEqual(evidence.manifest.profiles.map(profile=>profile.panels??null),VISUAL_PROFILES.map(()=>null));
});
