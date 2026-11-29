import {contractHash} from '../../scripts/project-context.mjs';

// The immutable benchmark shell already supports isolated project pilots.
// This fresh synthetic route changes neither shared chrome nor an existing game.
export const nativeBenchmarkRoute='/project-pilots/native-qualification';
export const nativeBenchmarkDirectory='app/project-pilots/native-qualification/';
export const nativeBenchmarkContract=()=>({path:nativeBenchmarkRoute,scenarios:[{name:'recovered state',steps:[{action:'expectText',selector:'#state',value:'Recovered'}]}]});
export function nativeBenchmarkContext(projectId,baselineSha,{recovery=false}={}){
 const contract=nativeBenchmarkContract();
 return {version:1,projectId,baselineSha,baseSha:baselineSha,
  allowedPaths:[nativeBenchmarkDirectory,...(recovery?['tests/native-recovery-synthetic.test.mjs']:[])],
  contractHash:contractHash(contract),contract};
}
