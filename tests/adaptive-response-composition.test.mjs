import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';

const shared = fs.readFileSync('lib/memory/assemble-context.ts', 'utf8');
const policy = fs.readFileSync('lib/chat/adaptive-response-composition.ts', 'utf8');
const markdown = fs.readFileSync('components/assistant-markdown.tsx', 'utf8');
const panel = fs.readFileSync('components/chat-panel.tsx', 'utf8');
const route = fs.readFileSync('app/api/chat/route.ts', 'utf8');

test('actor context carries one provider-independent presentation policy', () => {
  const source = ts.createSourceFile('assemble-context.ts', shared, ts.ScriptTarget.Latest, true);
  const helper = source.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'actorInstructions');
  assert.ok(helper, 'the routing snapshot and answering context share actor instructions');
  let managedTask;
  const sandbox = {
    currentAgentTask: () => managedTask,
    getUniversalDeliverableInstruction: () => 'universal-deliverable',
    getDeliverableStandardInstruction: () => 'deliverable-standard',
    getAdaptiveResponseCompositionInstruction: () => 'presentation-policy',
    MEMORY_ARCHITECTURE_GUIDE: 'memory-guide',
  };
  const instructions = runInNewContext(ts.transpileModule(`${helper.getText(source)}\nactorInstructions;`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText, sandbox);
  const actor = { purpose: 'actor-purpose' };
  assert.deepEqual(Array.from(instructions(actor)), ['actor-purpose', 'deliverable-standard', 'presentation-policy', 'memory-guide']);
  managedTask = { snapshot: { instructions: 'managed-instructions' } };
  assert.deepEqual(Array.from(instructions(actor)), ['managed-instructions', 'deliverable-standard', 'presentation-policy', 'memory-guide']);
  const modular = { ...actor, operatingInstructionMode: 'modular', operatingInstructionModules: [{ content: 'actor-module' }] };
  assert.deepEqual(Array.from(instructions(modular)), ['universal-deliverable', 'presentation-policy', 'memory-guide', 'actor-module', 'managed-instructions']);
  managedTask = undefined;
  assert.deepEqual(Array.from(instructions(modular)), ['universal-deliverable', 'presentation-policy', 'memory-guide', 'actor-purpose', 'actor-module']);
  assert.match(shared, /actorInstructions\(state\.actor\)/);
  assert.match(shared, /actorInstructions\(actor\)/);
});

test('policy selects natural formatting without templates or fake status', () => {
  assert.match(policy, /greetings, banter/);
  assert.match(policy, /Markdown table/);
  assert.match(policy, /fenced code blocks/);
  assert.match(policy, /verified/);
  assert.match(policy, /actor identity/);
  assert.match(policy, /context-appropriate emoji/);
  assert.match(policy, /do not make every message emoji-free by default/);
  assert.match(policy, /Never add an emoji merely to fill a quota/);
});

test('existing GitHub-flavored Markdown rendering and stream remain intact', () => {
  assert.match(panel, /AssistantMarkdown/);
  assert.match(markdown, /ReactMarkdown/);
  assert.match(markdown, /remarkPlugins=\{\[remarkGfm, remarkMath, remarkCurrencyProse\]\}/);
  assert.match(panel, /decoder\.decode\(value, \{ stream: true \}\)/);
  assert.match(route, /new ReadableStream<Uint8Array>/);
});
