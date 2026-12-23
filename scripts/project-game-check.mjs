import {spawnSync} from 'node:child_process';
import {isDeepStrictEqual} from 'node:util';
import {sandboxArgs} from './project-sandbox.mjs';
import {runGameModelAcceptance} from './project-game-rules.mjs';
import {PROBE_LIMITS,failedCodes,gameFailures,probeGame} from './project-game-probe.mjs';
export function checkGameModel(context,workspace,dependencies){
 if(!context.game||context.gameFinal!==true)return null;
 const {rules,acceptance,enginePath}=context.game;
 if(acceptance.schemaVersion===2)return checkGameByItsInterface(context,workspace,dependencies);
 const program=`const fs=require('node:fs'),vm=require('node:vm'),ts=require('typescript');const payload=JSON.parse(fs.readFileSync(0,'utf8'));const source=fs.readFileSync(payload.enginePath,'utf8');const exports={};vm.runInNewContext(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{exports,structuredClone},{timeout:3000});if(typeof exports.transition!=='function')throw Error('Engine must export transition');const next=exports.transition(payload.state,payload.action);process.stdout.write(JSON.stringify({next,prior:payload.state}));`;
 const result=runGameModelAcceptance(rules,acceptance,(state,action)=>{
  const run=spawnSync('bwrap',[...sandboxArgs(workspace,{dependencies}),process.execPath,'-e',program],{input:JSON.stringify({enginePath,state,action}),encoding:'utf8',timeout:10000,maxBuffer:1024*1024});
  if(run.status!==0)throw Error('Game engine execution failed: '+String(run.stderr||run.error?.message).slice(-1000));
  const observed=JSON.parse(run.stdout);
  if(!isDeepStrictEqual(observed.prior,state))throw Error('Game transition mutated prior state');
  return observed.next;
 });
 // Each failing model scenario states its step, expected and actual values; bounded.
 if(!result.passed)throw Error(('Registered game model acceptance failed: '+(result.modelChecks.filter(check=>!check.passed).map(check=>'scenario '+check.id+': '+check.reason).join('; ')||'no model scenarios')).slice(0,1500));
 console.log('REGISTERED_GAME_MODEL_RECEIPT '+JSON.stringify(result));
 return result;
}
// Acceptance version 2: one sandboxed process plays the game, and the registered scenarios are replayed from what the
// engine returned there. The error names only the codes of what failed: its text stays the same as long as the same
// things fail, and the findings themselves go with it.
function checkGameByItsInterface(context,workspace,dependencies){
 const {rules,acceptance}=context.game;let model,failures,receipt;
 try{
  // The stage runner has refused a value it cannot use before it starts the first stage.
  const seen=probeGame(context,workspace,dependencies,{gameMs:Number(process.env.KATIE_VERIFIER_GAME_MS)||PROBE_LIMITS.gameMs});
  model=runGameModelAcceptance(rules,acceptance,seen.transition);failures=gameFailures(model,seen);
  receipt={...model,passed:model.passed&&failures.length===0,...seen.receipt};
 // What the candidate did wrong is in the findings. An error of the checks themselves says nothing about it.
 }catch(error){throw Object.assign(error,{inconclusive:true});}
 if(!receipt.passed)throw Object.assign(Error('Registered game checks failed: '+failedCodes(failures)+'.'),{failures,receipt});
 console.log('REGISTERED_GAME_MODEL_RECEIPT '+JSON.stringify(receipt));
 return receipt;
}
