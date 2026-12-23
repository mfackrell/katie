import {existsSync,readFileSync,writeFileSync} from 'node:fs';
import {readDeveloperHandoff} from './developer-dispatch-contract.mjs';
import {readNativeHandoff} from './native-dispatch-contract.mjs';
import {readProviderExecutionHandoff} from './provider-execution-handoff.mjs';
// The trusted workflow relocates benchmark modules to native-host and verifier modules to its sibling project-tools.
const sourceContext=new URL('../project-context.mjs',import.meta.url);
const {decodeProjectMarker}=await import(existsSync(sourceContext)?sourceContext.href:new URL('../project-tools/project-context.mjs',import.meta.url).href);
// Invoked ONLY from trusted workflow checkout before candidate baseline switch.
const [,,command,source,destination]=process.argv;
if(command!=='verify'||!source||!destination)throw Error('NATIVE_HANDOFF_CLI_INVALID');
const body=readFileSync(source,'utf8');
const providerExecution=/<!--\s*katie-native-provider[:\s]/.test(body);
const ordinary=/<!--\s*katie-native-(?:developer|task4a)[:\s]/.test(body);
const tagged=providerExecution||ordinary||/<!--\s*katie-native-benchmark[:\s]/.test(body);
if(!tagged){writeFileSync(destination,JSON.stringify({native:false}));process.exit(0);}
const payload=(providerExecution?readProviderExecutionHandoff:ordinary?readDeveloperHandoff:readNativeHandoff)(body,process.env.KATIE_NATIVE_HANDOFF_HMAC_KEY);
const projectMatch=body.match(/<!-- katie-project: ([A-Za-z0-9_-]+) -->/);
if(!projectMatch)throw Error('NATIVE_PROJECT_BINDING_MISSING');
let project;try{project=decodeProjectMarker(projectMatch[1])}
catch{throw Error('NATIVE_PROJECT_BINDING_INVALID')}
if(project.projectId!==payload.projectId||project.contractHash!==payload.contractHash||
   (payload.authorityKind==='task4a-developer'&&(project.codingModel!=='gpt-5.3-codex'||project.reviewModel!=='gpt-5.3-codex'))||
   ((ordinary||providerExecution)?Boolean(project.benchmarkContractHash):project.benchmarkContractHash!==payload.benchmarkContractHash)||project.baselineSha!==payload.baselineSha)
 throw Error('NATIVE_HANDOFF_PROJECT_MISMATCH');
writeFileSync(destination,JSON.stringify({native:true,...payload}));
