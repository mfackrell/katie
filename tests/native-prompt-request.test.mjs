import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {NATIVE_PHASES,NATIVE_PROMPT_REQUEST_MAX,nativePromptRequest,nativePromptFindings} from '../scripts/benchmark/shared-native-phase.mjs';
import {NATIVE_WORKER,NATIVE_COMMAND_OUTPUT_BYTES} from '../scripts/benchmark/shared-native-policy.mjs';
import {nativeWorkerRequestView} from '../scripts/benchmark/native-worker-request.mjs';
import {contractHash,projectMarker} from '../scripts/project-context.mjs';
import {gameFixture} from './fixtures/game-project.mjs';

// The coding tool shows its model at most 10,000 bytes of a command output unless it is configured otherwise
// (NATIVE_WORKER), the first and the last half. The request of a
// game is several times as long, so a worker that read the file worked, and a reviewer judged, without its middle.
const child=readFileSync('scripts/benchmark/native-development-child.mjs','utf8');
/** The prompt of a round, composed by the statements of the start script itself. */
function promptOf(phase,request,rounds='5',worker=null){
 const start=child.indexOf('const prompts='),end=child.indexOf('const {reviewMessage',start),composed=/\broot,prompt:(.+?),reviewImages,/.exec(child)?.[1];
 assert.ok(start>0&&end>start&&composed);
 assert.match(child,/const request=readFileSync\('\/trusted\/AGENT_REQUEST\.md','utf8'\);/);
 return vm.runInNewContext(child.slice(start,end)+composed,{phase,baseline:'a'.repeat(40),process:{env:{KATIE_NATIVE_VISUAL_REVIEW:'0',KATIE_NATIVE_ROUND_CALLS:rounds}},request,findings:'',nativePromptRequest,nativePromptFindings,worker,NATIVE_COMMAND_OUTPUT_BYTES});
}
const {game,contract,allowedPaths}=gameFixture();
const context={version:1,projectId:'11111111-1111-4111-8111-111111111111',baseSha:'a'.repeat(40),baselineSha:'a'.repeat(40),allowedPaths,contractHash:contractHash(contract),contract,game,gameFinal:true};
const raw='Development request\n\n'+projectMarker(context)+'\n<!-- katie-native-developer:'+Buffer.from('{}').toString('base64url')+'.'+'s'.repeat(43)+' -->\nBuild the counter: “Zähler”, 王, 😀.\n'+'The complete approved text. '.repeat(700);

test('every worker and reviewer gets the complete request in its prompt, after the rules of the platform',()=>{
 const view=nativeWorkerRequestView(raw,context).text;assert.ok(Buffer.byteLength(view)>20000);
 for(const phase of NATIVE_PHASES){
  const prompt=promptOf(phase,view),rules=promptOf(phase,raw);
  assert.equal(prompt,rules+'\n\nTHE IMMUTABLE OWNER REQUEST. Everything after this line is the complete content of /trusted/AGENT_REQUEST.md, so do not read that file.\n\n'+view,phase);
  assert.match(rules,/Read the immutable owner request at \/trusted\/AGENT_REQUEST\.md/);
 }
});
test('a request that still holds its encoded marker, or is too long for a prompt, is read from its file as before',()=>{
 assert.equal(nativePromptRequest(raw),'');
 assert.equal(NATIVE_PROMPT_REQUEST_MAX,100000);
 assert.ok(nativePromptRequest('x'.repeat(NATIVE_PROMPT_REQUEST_MAX)).endsWith('\n\n'+'x'.repeat(NATIVE_PROMPT_REQUEST_MAX)));
 assert.equal(nativePromptRequest('x'.repeat(NATIVE_PROMPT_REQUEST_MAX+1)),'');
});
test('a request that a summary of the conversation would cut is read from its file by a worker',()=>{
 // The SDK keeps 20,000 tokens (four bytes each) of what the worker was told: the prompt of any phase, and the further turns.
 const largest='x'.repeat(NATIVE_WORKER.promptRequestBytes);
 for(const phase of ['implementation','repair'])assert.ok(Buffer.byteLength(promptOf(phase,largest,'500',NATIVE_WORKER))+3000<=80000,phase);
 assert.ok(nativePromptRequest(largest,NATIVE_WORKER).endsWith(largest));
 assert.equal(nativePromptRequest(largest+'x',NATIVE_WORKER),'');assert.equal(nativePromptRequest('ä'.repeat(NATIVE_WORKER.promptRequestBytes/2+1),NATIVE_WORKER),'','bytes count, not letters');
 assert.ok(nativePromptRequest(largest+'x').endsWith(largest+'x'),'every other run keeps its limit');
});
test('a worker is told what the coding tool does with a long output and what a model request is',()=>{
 for(const phase of NATIVE_PHASES){
  const prompt=promptOf(phase,'Short request.');
  assert.match(prompt,/batch related inspections as several commands in one reply/);
  assert.match(prompt,/A command output beyond 10,000 bytes reaches you without its middle, whatever limit the command asks for: read longer files and differences in parts\./);
  assert.match(prompt,/this round allows 5 model requests in total, and every reply that runs commands uses one, however many commands it holds\./);
  assert.doesNotMatch(prompt,/in one command|every command you run uses one/);
  assert.doesNotMatch(promptOf(phase,'Short request.',''),/REQUEST ALLOWANCE/);
  assert.doesNotMatch(prompt,/YOUR TURN/);
 }
});
test('the worker of a delivery plan is told its own limits and when its turn ends',()=>{
 assert.equal(NATIVE_COMMAND_OUTPUT_BYTES,4*NATIVE_WORKER.commandOutputTokens);
 for(const phase of NATIVE_PHASES){
  const prompt=promptOf(phase,'Short request.','5',NATIVE_WORKER);
  assert.ok(prompt.includes('A command output beyond '+NATIVE_COMMAND_OUTPUT_BYTES.toLocaleString('en-US')+' bytes reaches you without its middle'),phase);
  assert.match(prompt,/YOUR TURN: a reply that runs no command ends your turn, and nobody reads it before the work is judged\./);
  assert.match(prompt,/Never end a turn with a plan, a question, an offer or a report of something you did not do/);
  assert.ok(prompt.includes('One reply holds at most '+NATIVE_WORKER.replyTokens.toLocaleString('en-US')+' tokens, your reasoning included'),phase);
  // The rules of the turn come first, the allowance of the round and the task after them.
  assert.ok(prompt.indexOf('YOUR TURN')<prompt.indexOf('REQUEST ALLOWANCE'));
 }
});
