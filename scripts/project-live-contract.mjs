// The form of a live check (project-live-scenarios.mjs runs it): what it may do, and that it proves something.
export const LIMIT={scenarios:12,steps:60,repeat:12,selectors:20,wait:90,text:200_000,observed:300,records:80};
const KEYS={goto:['path'],click:['selector'],clickAny:['selectors'],fill:['selector','value'],expectVisible:['selector'],expectAbsent:['selector'],
 expectText:['selector','value'],expectMatch:['selector','pattern'],expectApi:['path','pattern'],expectResponse:['path','pattern'],repeat:['until','max','steps']};
const OPTIONAL={click:['within'],clickAny:['within'],fill:['within'],expectVisible:['within'],expectAbsent:['within'],expectText:['within'],
 expectMatch:['within'],expectApi:['within','count'],expectResponse:['within','count']};
/** Uses the product. */
export const INTERACTION=new Set(['click','clickAny','fill']);
/** Reads a result of that use: text or data. That an element exists proves nothing (it can be put there for the check). */
const OUTCOME=new Set(['expectText','expectMatch','expectApi','expectResponse']);
const text=(value,max,name)=>{if(typeof value!=='string'||!value.trim()||value.length>max||/[\0-\x1f\x7f]/.test(value))throw Error(name+' must be one line of 1 to '+max+' characters');};
const localPath=value=>{text(value,600,'path');if(!value.startsWith('/')||value.startsWith('//')||/[\\\s#]/.test(value)||value.split(/[/?]/).some(p=>p==='.'||p==='..'))throw Error('path must stay inside the application');};
function pattern(value){
 text(value,500,'pattern');let compiled;
 try{compiled=new RegExp(value,'i');}catch{throw Error('pattern is no regular expression: '+value.slice(0,80));}
 if(compiled.test('')||compiled.test('zq 7~ unrelated'))throw Error('pattern accepts any text and proves nothing: '+value.slice(0,80));
}
const selector=(value,asserting)=>{text(value,500,'selector');if(asserting&&/^(?:\*|html|body|:root)$/i.test(value.trim()))throw Error('an assertion names an element of the application, never the whole page');};
function validateSteps(steps,count,nested){
 if(!Array.isArray(steps)||!steps.length)throw Error('a check needs steps');
 for(const step of steps){
  if(!step||typeof step!=='object'||!Object.hasOwn(KEYS,step.action)||nested&&step.action==='repeat')throw Error('unknown action '+JSON.stringify(step?.action)?.slice(0,60));
  const allowed=['action',...KEYS[step.action],...(OPTIONAL[step.action]??[])];
  if(KEYS[step.action].some(k=>!(k in step))||Object.keys(step).some(k=>!allowed.includes(k)))throw Error(step.action+' takes '+allowed.slice(1).join(', '));
  if(++count.steps>LIMIT.steps)throw Error('at most '+LIMIT.steps+' steps in one check');
  if('within' in step&&(!Number.isInteger(step.within)||step.within<1||step.within>LIMIT.wait))throw Error('within is 1 to '+LIMIT.wait+' seconds');
  if('path' in step)localPath(step.path);
  if('selector' in step)selector(step.selector,step.action.startsWith('expect'));
  if('selectors' in step){if(!Array.isArray(step.selectors)||!step.selectors.length||step.selectors.length>LIMIT.selectors)throw Error('selectors is a list of 1 to '+LIMIT.selectors);step.selectors.forEach(s=>selector(s,false));}
  if('value' in step&&!(step.action==='expectText'&&step.value===''))text(step.value,2000,'value');
  if('pattern' in step)pattern(step.pattern);
  if('count' in step&&(!Number.isInteger(step.count)||step.count<0||step.count>1000))throw Error('count is a whole number');
  if(step.action==='repeat'){
   if(!Number.isInteger(step.max)||step.max<1||step.max>LIMIT.repeat)throw Error('repeat max is 1 to '+LIMIT.repeat);
   if(!step.until||Object.keys(step.until).sort().join()!=='pattern,selector')throw Error('repeat until takes selector, pattern');
   selector(step.until.selector,true);pattern(step.until.pattern);validateSteps(step.steps,count,true);
  }
 }
}
/** Each check uses the product and then reads a result of it. Throws the first reason why it does not. */
export function validateLiveScenarios(scenarios){
 if(!Array.isArray(scenarios)||!scenarios.length||scenarios.length>LIMIT.scenarios)throw Error('A definition of done has 1 to '+LIMIT.scenarios+' live checks');
 const names=new Set();
 for(const scenario of scenarios){
  if(!scenario||!['name,signedIn,steps','cleanup,name,signedIn,steps'].includes(Object.keys(scenario).sort().join())||typeof scenario.signedIn!=='boolean')throw Error('A live check has exactly name, signedIn, steps and, where it creates something, cleanup');
  text(scenario.name,200,'name');
  if(names.has(scenario.name))throw Error('Live check names are unique: '+scenario.name);
  names.add(scenario.name);
  try{const count={steps:0};validateSteps(scenario.steps,count,false);if('cleanup' in scenario)validateSteps(scenario.cleanup,count,false);}catch(error){throw Error(`Live check ${JSON.stringify(scenario.name)}: ${error.message}`);}
  const flat=scenario.steps.flatMap(s=>s.action==='repeat'?[...s.steps,{action:'expectMatch'}]:[s]);
  const used=flat.findIndex(s=>INTERACTION.has(s.action));
  if(used<0||!flat.slice(used+1).some(s=>OUTCOME.has(s.action)&&s.value!==''))
   throw Error(`Live check ${JSON.stringify(scenario.name)} proves nothing: it must use the product (click, clickAny, fill) and afterwards read a result (expectText, expectMatch, expectApi, expectResponse)`);
 }
 return scenarios;
}
