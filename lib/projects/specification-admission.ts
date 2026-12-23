import {parseJSON} from '@/lib/missions/types';
import {browserContract} from './contract';
import {firstScreenFeasibility} from '../../scripts/project-visual-check.mjs';

// What a new draft must have beyond a valid plan. A stored plan never comes here: it is read under the version it was
// approved with, so a project that is specified, built or delivered goes on unchanged.
type Loose=Record<string,unknown>;
const record=(value:unknown):Loose=>value!==null&&typeof value==='object'?value as Loose:{};
const read=(plan:unknown):unknown=>{if(typeof plan!=='string')return plan;try{return parseJSON(plan);}catch{return null;}};
const acceptanceVersion=(plan:unknown)=>record(record(record(read(plan)).game).acceptance).schemaVersion;
const screenContract=browserContract.pick({path:true,firstscreen:true}).strip();
const px=({width,height}:{width:number;height:number})=>`${width}x${height}`;

// The listed grids that no layout can fit, each with its numbers; the way out is told once. Refused here, because coding
// would end at a check that no page can pass.
function infeasibleFirstScreens(contracts:unknown[]):string[]{
 const misfits=contracts.flatMap(contract=>{const parsed=screenContract.safeParse(contract);return parsed.success?firstScreenFeasibility(parsed.data):[];});
 const found=new Map<string,string>(),told=new Set<string>();
 for(const {selector,cells,viewport,needed,available,frameFreeFits} of misfits){
  const finding=`firstscreen: ${selector} with cells [${cells}] needs ${px(needed)} px; `+(frameFreeFits
   ?`at ${px(viewport)} this route leaves ${px(available)} px below Katie's header.`
   :`an iPhone ${viewport.width>viewport.height?'in landscape':'held upright'} shows ${px(viewport)} px on any route.`);
  const remedy=frameFreeFits
   ?`Routes under /project-pilots/ are rendered without the header and sidebar (${px(viewport)}). Use such a route for the page; when the brief names another route, keep that route leading to the page and say so in the summary.`
   :'List the container in which the grid scrolls, without cells, and state the conflict with the brief in the summary; or choose another grid, when the brief names none.';
  if(found.has(finding))continue;
  found.set(finding,told.has(remedy)?'':' '+remedy);told.add(remedy);
 }
 return [...found].map(([finding,remedy])=>finding+remedy);
}

// The coder is told that the page of finalContract starts in a position, and no other one. A route that only leads to it may
// lose the query, and then no code in scope passes the scenario.
function strayPositions(plan:Loose):string[]{
 const address=(path:unknown)=>{try{return new URL(String(path),'http://page.invalid');}catch{return null;}},page=(url:URL|null)=>url?.pathname.replace(/(?<=.)\/+$/,'');
 const home=page(address(record(plan.finalContract).path)),list=(value:unknown)=>(Array.isArray(value)?value:[]).map(record);
 return list(record(record(plan.game).acceptance).scenarios).flatMap(({id,steps})=>{
  const stray=list(steps).flatMap(({action,path})=>{const url=action==='goto'?address(path):null;return url?.searchParams.has('position')&&page(url)!==home?[page(url)]:[];});
  return stray.length?[`scenario ${String(id)} opens a position at ${[...new Set(stray)].join(', ')}; only the page at finalContract.path, ${home}, starts in one: open it there`]:[];});
}

/**
 * Everything that keeps a new draft from being admitted and that a valid plan may lack: for a game the current format, and
 * for every plan a first screen that can exist. Computed from the draft as it was written, compact or complete, so that
 * its writer reads it together with the finding of the validator and before a draft is spent on either alone.
 * `follows` holds the plans the draft carries on, as objects or as text. A game that carries on a version 1 plan may keep
 * that version, because its engine and page were built for it.
 */
export function draftFindings(draft:string,{game,follows}:{game:boolean;follows:unknown[]}):string[]{
 const raw=read(draft);
 if(raw===null||typeof raw!=='object')return []; // Not readable: the validator says so.
 const {finalContract,milestones}=raw as Loose,version=acceptanceVersion(raw),listed=record(finalContract).firstscreen,findings:string[]=[];
 if(game&&(version===2||!follows.some(plan=>acceptanceVersion(plan)===1))){
  if(version!==2)findings.push('game.acceptance must have schemaVersion 2, with opponent and positions as the registration format describes');
  if(!Array.isArray(listed)||!listed.length)findings.push('finalContract.firstscreen must list what has to be visible at once without scrolling, as the registration format describes');
  findings.push(...strayPositions(raw as Loose));
 }
 return [...findings,...infeasibleFirstScreens([finalContract,...(Array.isArray(milestones)?milestones.map(m=>record(m).contract):[])])];
}
