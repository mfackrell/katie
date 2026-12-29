import {existsSync,readFileSync,writeFileSync} from 'node:fs';
import {readDeveloperHandoff} from './developer-dispatch-contract.mjs';
// The trusted workflow relocates benchmark modules to native-host and verifier modules to its sibling project-tools.
const sourceContext=new URL('../project-context.mjs',import.meta.url);
const {decodeProjectMarker}=await import(existsSync(sourceContext)?sourceContext.href:new URL('../project-tools/project-context.mjs',import.meta.url).href);
// Invoked ONLY from trusted workflow checkout before candidate baseline switch.
const [,,command,source,destination]=process.argv;
if(command!=='verify'||!source||!destination)throw Error('NATIVE_HANDOFF_CLI_INVALID');
const body=readFileSync(source,'utf8');
// A handoff of any kind is read as the one kind there is: a request that carries another one never runs without it.
if(!/<!--\s*katie-native-/.test(body)){writeFileSync(destination,JSON.stringify({native:false}));process.exit(0);}
const payload=readDeveloperHandoff(body,process.env.KATIE_NATIVE_HANDOFF_HMAC_KEY);
const projectMatch=body.match(/<!-- katie-project: ([A-Za-z0-9_-]+) -->/);
if(!projectMatch)throw Error('NATIVE_PROJECT_BINDING_MISSING');
let project;try{project=decodeProjectMarker(projectMatch[1])}
catch{throw Error('NATIVE_PROJECT_BINDING_INVALID')}
if(project.projectId!==payload.projectId||project.contractHash!==payload.contractHash||project.baselineSha!==payload.baselineSha)
 throw Error('NATIVE_HANDOFF_PROJECT_MISMATCH');
writeFileSync(destination,JSON.stringify({native:true,...payload}));
