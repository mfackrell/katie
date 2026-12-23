import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {NATIVE_PHASES,NATIVE_PROMPT_REQUEST_MAX,nativePromptRequest} from '../scripts/benchmark/shared-native-phase.mjs';
import {nativeWorkerRequestView} from '../scripts/benchmark/native-worker-request.mjs';
import {contractHash,projectMarker} from '../scripts/project-context.mjs';
import {gameFixture} from './fixtures/game-project.mjs';

// The coding tool shows its model at most 10,000 bytes of a command output, the first and the last half. The request of a
// game is several times as long, so a worker that read the file worked, and a reviewer judged, without its middle.
const child=readFileSync('scripts/benchmark/native-development-child.mjs','utf8');
/** The prompt of a round, composed by the statements of the start script itself. */
function promptOf(phase,request,rounds='5'){
 const start=child.indexOf('const prompts='),end=child.indexOf('const {reviewMessage}=',start),composed=/\broot,prompt:(.+?),reviewImages,/.exec(child)?.[1];
 assert.ok(start>0&&end>start&&composed);
 const read=(path,encoding)=>{assert.deepEqual([path,encoding],['/trusted/AGENT_REQUEST.md','utf8']);return request;};
 return vm.runInNewContext(child.slice(start,end)+composed,{phase,baseline:'a'.repeat(40),process:{env:{KATIE_NATIVE_VISUAL_REVIEW:'0',KATIE_NATIVE_ROUND_CALLS:rounds}},readFileSync:read,nativePromptRequest});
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
test('a worker is told what the coding tool does with a long output and what a model request is',()=>{
 for(const phase of NATIVE_PHASES){
  const prompt=promptOf(phase,'Short request.');
  assert.match(prompt,/batch related inspections as several commands in one reply/);
  assert.match(prompt,/A command output beyond 10,000 bytes reaches you without its middle, whatever limit the command asks for: read longer files and differences in parts\./);
  assert.match(prompt,/this round allows 5 model requests in total, and every reply that runs commands uses one, however many commands it holds\./);
  assert.doesNotMatch(prompt,/in one command|every command you run uses one/);
  assert.doesNotMatch(promptOf(phase,'Short request.',''),/REQUEST ALLOWANCE/);
 }
});
