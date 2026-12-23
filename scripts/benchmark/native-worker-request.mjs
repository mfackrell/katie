import {createHash} from 'node:crypto';
import {existsSync} from 'node:fs';
// The trusted workflow relocates benchmark modules to native-host and verifier modules to its sibling project-tools.
const sourceContext=new URL('../project-context.mjs',import.meta.url);
const {decodeProjectMarker}=await import(existsSync(sourceContext)?sourceContext.href:new URL('../project-tools/project-context.mjs',import.meta.url).href);

const canonical=value=>Array.isArray(value)?'['+value.map(canonical).join(',')+']'
 :value&&typeof value==='object'?'{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+canonical(value[key])).join(',')+'}':JSON.stringify(value);
const sha=text=>createHash('sha256').update(text).digest('hex');

// What acceptance version 2 asks of the coder beyond the registered steps: the checks of scripts/project-game-probe.mjs in
// plain words, with the processor time they give (PROBE_LIMITS there).
function interfaceNote({opponent},path){
 const level=({id,beats:[against,wins,games]})=>`${id} wins at least ${wins} of ${games} games against ${against==='random'?'random play':against}`,beats=(opponent?.levels??[]).filter(({beats})=>beats).map(level);
 return ' GAME INTERFACE (acceptance version 2): the file at enginePath imports nothing and also exports legalActions(state) and status(state). transition returns the state unchanged for an action that is not legal. legalActions returns every action that is legal now for the side that acts, each once and as JSON, and an empty list exactly when the game is over; it never lists an action of the page such as a reset. For an action with free text it lists a few fixed examples, each wherever it is legal. status returns {over, toMove, winner}: toMove is null exactly when over; winner is null unless over, and is then a value toMove takes, or null for a draw. The engine holds the play only: no computer player, no page mode, no level. Math.random and every clock (Date, performance, Intl.DateTimeFormat, Temporal) fail in it: chance comes only from a seed in the state, and an outcome such as a throw is never a field of an action, an entry of legalActions or a side in toMove. No function changes its arguments, and a state is plain JSON without undefined fields. The verifier checks all of this in random games from the first state and from every position. A model scenario with from starts in that position: the initial state with the fields of the position replaced. Opened at '+path+'?position=<id>, the page starts in that position whatever the browser has stored; read the id from the page\'s searchParams or from window.location.search after mount.'+
  (opponent?' COMPUTER PLAYER: '+opponent.path+' exports chooseAction(state, level). It returns one of legalActions(state) at once, not a Promise, and answers for whichever side acts. Import only the engine. The clock is not available, so bound a search by depth; Math.random is allowed and the verifier seeds it. Levels: '+opponent.levels.map(({id,sound})=>id+(sound?' (sound)':'')).join(', ')+'. A sound level takes an action that wins at once whenever there is one, and takes no action that loses at once, or after which another side can win at once, while another action avoids that.'+
   (beats.length?' Declared strength: '+beats.join('; ')+'; all games together have 180 s of processor time.':'')+
   (opponent.movems?' A move may take '+opponent.movems+' ms; move time is processor time on the verifier: leave a margin.':''):'');
}

// This is a view for the isolated worker, never a replacement for the signed
// request used by admission, scope verification or durable checkpoints. The
// caller supplies the project context already validated by the trusted host.
export function nativeWorkerRequestView(request,context){
 if(typeof request!=='string'||!context?.contract||!Array.isArray(context.contract.scenarios))throw Error('NATIVE_WORKER_REQUEST_CONTEXT_REQUIRED');
 const markers=[...request.matchAll(/<!-- katie-project: ([A-Za-z0-9_-]+) -->/g)];
 if(markers.length!==1)throw Error('NATIVE_WORKER_REQUEST_PROJECT_MARKER');
 let marked=null;try{marked=decodeProjectMarker(markers[0][1]);}catch{/* a marker that cannot be read is not the validated context */}
 if(canonical(marked)!==canonical(context))throw Error('NATIVE_WORKER_REQUEST_CONTEXT_CHANGED');
 const native=[...request.matchAll(/<!-- katie-native-developer:[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+ -->/g)];
 if(native.length!==1||/<!--\s*katie-native-(?:provider|task4a|benchmark)[:\s]/.test(request))throw Error('NATIVE_WORKER_REQUEST_ORDINARY_ONLY');
 const inputBody=request.replace(native[0][0],'').replace(markers[0][0],'');
 const reserved=value=>value&&typeof value==='object'&&(
  value.$nativeRequestRef==='projectContext.contract'||
  typeof value.stepsRef==='string'&&/^projectContext\.contract\.scenarios\[\d+\]\.steps$/.test(value.stepsRef)||
  Object.values(value).some(reserved));
 const parsedLines=inputBody.split('\n').flatMap(line=>{try{return [JSON.parse(line)];}catch{return [];}});
 if(reserved(context)||parsedLines.some(reserved)){
  // The request as it is, with the marker's JSON written out: that is the same text unless the marker is compressed.
  const text=request.replace(markers[0][0],'<!-- katie-project: '+Buffer.from(JSON.stringify(marked)).toString('base64url')+' -->');
  return {text,metrics:{version:'ordinary-worker-request-view-v1',sourceSha256:sha(request),viewSha256:sha(text),sourceCharacters:request.length,viewCharacters:text.length,sourceBytes:Buffer.byteLength(request),viewBytes:Buffer.byteLength(text),contractReferences:0,browserStepReferences:0,fallback:'reserved_reference_collision'}};
 }
 const contract=canonical(context.contract);
 let contractReferences=0,browserStepReferences=0;
 const project=value=>{
  if(!value||typeof value!=='object')return value;
  if(canonical(value)===contract){contractReferences++;return {$nativeRequestRef:'projectContext.contract'};}
  if(Array.isArray(value))return value.map(project);
  const result={...value};
  if(value.kind==='browser'&&Array.isArray(value.steps)){
   const index=context.contract.scenarios.findIndex(scenario=>scenario.name===value.id&&canonical(scenario.steps)===canonical(value.steps));
   if(index>=0&&!Object.hasOwn(value,'stepsRef')){
    delete result.steps;result.stepsRef=`projectContext.contract.scenarios[${index}].steps`;browserStepReferences++;
   }
  }
  return Object.fromEntries(Object.entries(result).map(([key,item])=>[key,project(item)]));
 };
 // Only complete JSON lines can contain duplicate contract objects. Prose,
 // unknown fields, different contracts and every nonmatching step stay intact.
 const body=inputBody.split('\n').map(line=>{
  let value;try{value=JSON.parse(line);}catch{return line;}
  const encoded=project(value);
  return canonical(value)===canonical(encoded)?line:JSON.stringify(encoded);
 }).join('\n');
 const {contract:anchor,...metadata}=context;
 const readable={...project(metadata),contract:anchor};
 const note='AUTHORITATIVE WORKER WRITE SCOPE (validated allowedPaths): '+JSON.stringify(context.allowedPaths)+'. Only these exact files, or descendants of entries ending in /, may be created, edited or deleted. Parent package paths, cumulativePaths, historical plans and existing sibling files are context only; they do not enlarge this assignment. Read them for compatibility but leave unauthorized files unchanged. WORKER REQUEST VIEW: The signed source is retained unchanged by the trusted host. All prose and unique project data below are preserved. Resolve each {$nativeRequestRef:"projectContext.contract"} and stepsRef to the complete projectContext.contract at the end of this request. References replace only canonically identical content; they do not remove requirements or grant authority. Exact allowedPaths, cumulativePaths, baseline and contract identifiers are preserved in projectContext.\n\n';
 // Surface the actual engine API before long prose and browser scenarios.
 // Do not infer an action vocabulary or replace any registered steps.
 const model=context.game?.rules?.stateModel,played=context.game?.acceptance.schemaVersion===2;
 const gameNote=model&&context.gameFinal===true?
  ' REGISTERED GAME MODEL: '+JSON.stringify({enginePath:context.game.enginePath,initialState:model.initialState,
   actions:[...new Set(context.game.acceptance.scenarios.filter(s=>s.kind==='model').flatMap(s=>s.steps.map(t=>t.action.type)))]})+
  '. The verifier imports transition(state, action) at enginePath. It supplies the exact registered state, independently of UI initialization. Every model step must return exactly expectedState, including all fields, string values and terminal turns. No extra enumerable fields. Check each action and prior-state immutability against every model scenario in projectContext.game.acceptance. Keep timers and AI scheduling out of the transition. Inspect the global CSS reset. The visual verifier requires controls at least 44 by 44 CSS pixels on mobile and 24 by 24 on desktop. Provide visible borders or fills for empty controls and legible marks, avoid clipping in both orientations and check both color schemes.'+
  (played?interfaceNote(context.game.acceptance,context.contract.path):' For an offline model check in the writable phases, parse the last JSON line of this file, iterate the model scenarios from a fresh structuredClone of rules.stateModel.initialState, and compare each transition and unchanged prior state with node:assert/strict.')+
  ' Use installed tools only. The independent verifier still runs every check.': '';
 // Cheap deterministic checks the worker can run itself; only stated when the project registers a model.
 // The worker's sandbox is not the trusted verifier: it can report errors in files the worker may not
 // change. Those never excuse leaving its own files unrepaired, and they are never a reason to stop.
 const localChecks=gameNote?' LOCAL CHECKS BEFORE YOU STOP: run both in your own sandbox. (1) Typecheck: run `npx tsc --noEmit` and fix every error it reports in a file of your write scope. An import that cannot be resolved is an error in your file: import only what is installed. Errors it reports in files outside your write scope are not yours: never edit those files, and never stop or refuse because of them. '+(played
  ?'(2) Registered game check: run `node scripts/project-game-probe.mjs --local /trusted/AGENT_REQUEST.md` in the repository root. It makes the verifier\'s own checks of the engine and of the computer player and names every finding; it can take some minutes.'
  :'(2) Registered model check: for every registered model scenario in the project context, start from initialState and apply each step with transition(state, action) imported from enginePath, comparing the result with the step expectedState (deep equality, all fields); run this as a throwaway script from the system temporary directory, never inside the write scope.')+' Fix what fails in your files and run both checks again. Do not finish while a check still reports a failure in a file of your write scope. A problem outside your write scope never justifies leaving your own files unrepaired: complete everything inside your write scope, then name the outside problem in your final message.':'';
 // The key alone does not say what it asks, in a game or in any other project.
 const firstScreenNote=context.contract.firstscreen?' FIRST SCREEN: every element in projectContext.contract.firstscreen must be entirely visible at once, without scrolling, when the page opens and while it is used, on a phone held upright, on a phone held sideways (844 by 390 CSS pixels) and on a desktop. cells is the grid inside the element; each cell needs at least 44 by 44 CSS pixels on a phone.':'';
 const visualNote=' During independent visual review, aim for one concrete sentence (about 160 characters) per passing profile finding and passing comparison. Preserve every material observation, uncertainty and actionable defect.';
 const added=firstScreenNote+gameNote+localChecks+(gameNote?visualNote:'');
 const text=(added?note.trimEnd()+added+'\n\n':note)+body+'\n\nPROJECT CONTEXT (validated source data):\n'+JSON.stringify({projectContext:readable})+'\n';
 return {text,metrics:{version:'ordinary-worker-request-view-v1',sourceSha256:sha(request),viewSha256:sha(text),sourceCharacters:request.length,viewCharacters:text.length,sourceBytes:Buffer.byteLength(request),viewBytes:Buffer.byteLength(text),contractReferences,browserStepReferences}};
}
