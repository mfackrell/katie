// Only on this branch: writes the coding request of a small sample project whose page is plainly right.
import {writeFileSync} from 'node:fs';
import {contractHash,projectMarker} from '../project-context.mjs';
const [baseSha,output]=process.argv.slice(2);
const state="[data-testid='state']",contract={path:'/project-pilots/check-sample',scenarios:[{name:'The button moves the state',steps:[
 {action:'expectText',selector:state,value:'Waiting'},{action:'click',selector:"[data-testid='move']"},{action:'expectText',selector:state,value:'Moved'},
 {action:'expectVisible',selector:"[data-testid='title']"}]}]};
const context={version:1,projectId:'11111111-2222-4333-8444-555555555555',baseSha,baselineSha:baseSha,allowedPaths:['app/project-pilots/check-sample/page.tsx'],contractHash:contractHash(contract),contract};
writeFileSync(output,'Sample\n\n'+projectMarker(context)+'\n');
