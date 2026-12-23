import { createHash } from 'node:crypto';
import {validateProjectGame} from './project-game-rules.mjs';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { deflateSync, inflateSync } from 'node:zlib';
export const GAME_PROJECT_CONTEXT_VERSION = 1;
// Tools that name this version judge a contract's `firstscreen`; a plan that declares one needs such tools at its target.
export const FIRST_SCREEN_VERSION=1;
// The fixed sizes of a project marker: the characters of its encoded form, the bytes it holds, and the bytes of the JSON
// that a compressed one unpacks to. No approved plan reaches the last one: a specification has at most 40,000 characters
// without its repeated browser steps, a marker holds each of them at most twice, and a character takes at most three bytes.
export const PROJECT_MARKER_MAX_ENCODED = 42667;
export const PROJECT_MARKER_MAX_BYTES = 32000;
export const PROJECT_MARKER_MAX_JSON = 262144;
// The form of a marker follows from its JSON alone: up to this many bytes it is written as it is, a longer one compressed, and
// a reader refuses the other form. Stored issues are read for ever, so this number is part of the form and never changes, not
// even with a limit above.
export const PROJECT_MARKER_PLAIN_MAX = 32000;

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function exact(value, keys) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).sort().join() !== [...keys].sort().join()) throw Error('Invalid project metadata fields');
}
function string(value, max = 2000) {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\u0000-\u001f\u007f]/u.test(value)) throw Error('Invalid contract string');
}
export function internalPath(value) {
  string(value);
  // Decode repeatedly to reject encoded separators/schemes and traversal that
  // different URL parsers or an application router might normalize differently.
  let decoded = value;
  for (let i = 0; i < 4; i++) {
    string(decoded);
    if (!decoded.startsWith('/') || decoded.startsWith('//') || /[\\\s#]/u.test(decoded) || /(^|\/)\.\.?($|[/?])/u.test(decoded)) throw Error('Contract navigation must stay on an internal path');
    const next = decodeURIComponent(decoded);
    if (next === decoded) return value;
    decoded = next;
  }
  throw Error('Excessive path encoding');
}
export function canonicalJSON(value) {
  if (Array.isArray(value)) return '[' + value.map(canonicalJSON).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort().map(k => JSON.stringify(k) + ':' + canonicalJSON(value[k])).join(',') + '}';
  return JSON.stringify(value);
}
export function contractHash(contract) { return createHash('sha256').update(canonicalJSON(contract)).digest('hex'); }
// What a marker holds for a context: its JSON, and only where that is longer than a plain marker its canonical JSON
// compressed with zlib. The canonical form gives a context one size, whatever order its keys come in.
function markerBytes(context) {
  const json = Buffer.from(JSON.stringify(context));
  return json.length > PROJECT_MARKER_PLAIN_MAX && json.length <= PROJECT_MARKER_MAX_JSON ? deflateSync(canonicalJSON(JSON.parse(json))) : json;
}
export function projectMarkerBytes(context) { return markerBytes(context).length; }
// The value of an encoded marker, not yet validated. Compressed data begins with the byte 0x78, the letter x, and no JSON text does.
export function decodeProjectMarker(encoded) {
  if (encoded.length > PROJECT_MARKER_MAX_ENCODED) throw Error('Project marker exceeds bounds');
  const bytes = Buffer.from(encoded, 'base64url');
  if (bytes.length > PROJECT_MARKER_MAX_BYTES || bytes.toString('base64url') !== encoded) throw Error('Invalid project encoding');
  const parse = json => JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(json));
  if (bytes[0] !== 0x78) return parse(bytes);
  let unpacked;
  try { unpacked = inflateSync(bytes, { maxOutputLength: PROJECT_MARKER_MAX_JSON, info: true }); } catch { throw Error('Invalid compressed project encoding'); }
  // Inflate ignores whatever follows the end of the data. A marker has nothing there.
  if (unpacked.engine.bytesWritten !== bytes.length) throw Error('Invalid compressed project encoding');
  const json = unpacked.buffer, context = parse(json);
  // One content has one text: compressed only where the plain JSON does not fit, and then exactly the canonical JSON.
  if (json.length <= PROJECT_MARKER_PLAIN_MAX || !json.equals(Buffer.from(canonicalJSON(context)))) throw Error('Compressed project marker without need or not canonical');
  return context;
}
// Names the document itself, which every page has: no statement about the application.
const documentSelector = selector => /^(?:\*|html|body|:root)$/i.test(selector.trim());
// The elements a person must see without scrolling. Each is named by a selector as the steps name theirs; `cells` is the
// grid it holds, as [columns, rows]. No entry refers to a scenario, so a contract cut down to one scenario stays valid.
function validateFirstScreen(list) {
  if (!Array.isArray(list) || list.length < 1 || list.length > 8) throw Error('Expected 1-8 first-screen elements');
  const selectors = new Set();
  for (const entry of list) {
    exact(entry, ['selector', ...(entry?.cells !== undefined ? ['cells'] : [])]);
    string(entry.selector, 500);
    if (documentSelector(entry.selector)) throw Error('A first-screen element must name application UI');
    if (selectors.has(entry.selector)) throw Error('Duplicate first-screen selector');
    selectors.add(entry.selector);
    if (entry.cells !== undefined && (!Array.isArray(entry.cells) || entry.cells.length !== 2 || entry.cells.some(n => !Number.isInteger(n) || n < 1 || n > 40))) throw Error('First-screen cells must be [columns, rows], integers from 1 to 40');
  }
}
export function validateContract(contract) {
  exact(contract, ['path', 'scenarios', ...(contract?.firstscreen !== undefined ? ['firstscreen'] : [])]);
  internalPath(contract.path);
  if (contract.firstscreen !== undefined) validateFirstScreen(contract.firstscreen);
  if (!Array.isArray(contract.scenarios) || contract.scenarios.length < 1 || contract.scenarios.length > 20) throw Error('Expected 1-20 browser scenarios');
  let steps = 0;
  const names = new Set();
  for (const scenario of contract.scenarios) {
    exact(scenario, ['name', 'steps']); string(scenario.name, 200);
    if (names.has(scenario.name)) throw Error('Duplicate scenario name');
    names.add(scenario.name);
    if (!Array.isArray(scenario.steps) || !scenario.steps.length) throw Error('Empty browser scenario');
    let assertions = 0;
    for (const step of scenario.steps) {
      if (!step || !['goto', 'click', 'fill', 'expectVisible', 'expectText'].includes(step.action)) throw Error('Unknown browser action');
      const keys = step.action === 'goto' ? ['action', 'path'] : step.action === 'fill' || step.action === 'expectText' ? ['action', 'selector', 'value'] : ['action', 'selector'];
      exact(step, keys);
      if (step.action === 'goto') internalPath(step.path);
      else {
        string(step.selector, 500);
        // Reject trivial document-exists assertions. Assertions must name app UI.
        if (step.action.startsWith('expect') && documentSelector(step.selector)) throw Error('Assertion must target application state');
        if (keys.includes('value') && !(step.action === 'expectText' && step.value === '')) string(step.value);
        if (step.action.startsWith('expect')) assertions++;
      }
      if (++steps > 100) throw Error('Too many browser steps');
    }
    if (!assertions) throw Error('Every scenario requires an application assertion');
  }
  return contract;
}
export function validateProjectContext(value) {
  exact(value, ['version', 'projectId', 'baseSha', 'baselineSha', 'allowedPaths', 'contractHash', 'contract',...(value?.cumulativePaths!==undefined?['cumulativePaths']:[]),...(value?.benchmarkContractHash!==undefined?['benchmarkContractHash']:[]),...(value?.providerExecution!==undefined?['providerExecution']:[]),...(value?.codingModel?['codingModel','reviewModel']:[]),...(value?.game?['game','gameFinal']:[])]);
  if (value.version !== 1 || !uuid.test(value.projectId) || !/^[a-f0-9]{40}$/.test(value.baseSha) || !/^[a-f0-9]{40}$/.test(value.baselineSha) || !/^[a-f0-9]{64}$/.test(value.contractHash) || (value.benchmarkContractHash!==undefined&&!/^[a-f0-9]{64}$/.test(value.benchmarkContractHash))) throw Error('Invalid project identity');
  if(value.providerExecution!==undefined&&(value.providerExecution!==true||value.benchmarkContractHash))throw Error('Invalid provider execution project context');
  if(!Array.isArray(value.allowedPaths)||!value.allowedPaths.length||value.allowedPaths.length>12||value.allowedPaths.some(p=>typeof p!=='string'||p.length>200||!/^(?:app|apps|components|lib|public|tests|docs)\/[a-zA-Z0-9_./[\]-]+\/?$/.test(p)||p.split('/').some(s=>s==='.'||s==='..')||/\.env|\.github|node_modules/.test(p)))throw Error('Invalid approved project paths');
  if(value.cumulativePaths!==undefined){
    const {cumulativePaths,...base}=value;
    validateProjectContext({...base,allowedPaths:cumulativePaths});
    if(value.allowedPaths.some(path=>!cumulativePaths.some(prefix=>path===prefix||prefix.endsWith('/')&&path.startsWith(prefix))))throw Error('Package scope exceeds original project scope');
  }
  validateContract(value.contract);
  if (contractHash(value.contract) !== value.contractHash) throw Error('Project contract digest mismatch');
  if(value.codingModel){
    if(typeof value.reviewModel!=='string'||!/^(?:gpt-[0-9]+(?:\.[0-9]+)?-codex(?:-(?:mini|max))?)$/.test(value.codingModel)||!/^(?:gpt-[0-9]+(?:\.[0-9]+)?(?:-codex(?:-(?:mini|max))?)?)$/.test(value.reviewModel))throw Error('Invalid trusted GitHub model selection');
  }
  if(value.game){
    if(typeof value.gameFinal!=='boolean')throw Error('Explicit final game gate required');
    const full=validateContract({path:value.contract.path,scenarios:value.game.acceptance?.scenarios?.filter(s=>s.kind==='browser').map(s=>({name:s.id,steps:s.steps}))});
    validateProjectGame(value.game,value.allowedPaths,value.gameFinal?value.contract:full);
  }
  return value;
}
export function parseProjectContext(request) {
  if (typeof request !== 'string' || Buffer.byteLength(request) > 1_000_000) throw Error('Request exceeds bounds');
  const occurrences = request.match(/<!--\s*katie-project\b/g) ?? [];
  if (!occurrences.length) return null;
  const markers = [...request.matchAll(/<!-- katie-project: ([A-Za-z0-9_-]+) -->/g)];
  if (occurrences.length !== 1 || markers.length !== 1) throw Error('Malformed or duplicate project marker');
  return validateProjectContext(decodeProjectMarker(markers[0][1]));
}
export function projectMarker(context) {
  validateProjectContext(context);
  const bytes = markerBytes(context);
  if (bytes.length > PROJECT_MARKER_MAX_BYTES) throw Error('Project marker exceeds bounds');
  return `<!-- katie-project: ${bytes.toString('base64url')} -->`;
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    if (process.argv.length !== 4 || process.argv[2] !== 'prepare') throw Error('Usage: project-context.mjs prepare ORIGINAL_AGENT_REQUEST.md');
    console.log(JSON.stringify(parseProjectContext(readFileSync(process.argv[3], 'utf8'))));
  } catch (error) { console.error(error.message.slice(0, 600)); process.exitCode = 1; }
}
