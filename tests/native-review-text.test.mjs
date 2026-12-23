// What the independent reviewer of a coding run is told about the pictures. A picture can be a plain screenshot, the prior
// candidate above the current one, or a sheet of labelled panels. The text has to name each for what it is: a reviewer who
// looks for the prior candidate "above" on a sheet that shows it beside the current one compares the wrong pictures.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {VISUAL_PROFILES} from '../scripts/project-visual-check.mjs';
import {visualPanelNote} from '../scripts/benchmark/shared-native-phase.mjs';

const child=readFileSync(new URL('../scripts/benchmark/native-development-child.mjs',import.meta.url),'utf8');
const line=name=>{const found=child.match(new RegExp('\\nconst '+name+'=.*;\\n'));assert.ok(found,name);return found[0];};
// The child's own statements, run with a manifest of this test.
const instruction=visual=>new Function('visual','visualPanelNote',['visualStandard','regressionStandard','panelNote','visualInstruction'].map(line).join('')+'return visualInstruction;')(visual,visualPanelNote);
const HEAD='c'.repeat(40),PRIOR='b'.repeat(40),PHONES=VISUAL_PROFILES.filter(p=>p.isMobile).map(p=>p.id),DESKTOPS=VISUAL_PROFILES.filter(p=>!p.isMobile).map(p=>p.id);
const manifest=(withPanels,previousHeadSha)=>({headSha:HEAD,...(previousHeadSha?{previousHeadSha}:{}),profiles:VISUAL_PROFILES.map(({id})=>({id,...(withPanels.includes(id)?{panels:[{label:'landscape, as opened'}]}:{})}))});
const SHEETS=ids=>'The images of '+ids.join(', ')+' are sheets of labelled panels: the page as opened in the named profile, the same page on the phone turned to landscape, and the last screen of the named scenario.';
const INSPECT=' Inspect every panel; a material visual failure in any panel fails the profile of that image.';
const PAIR='compares PRIOR candidate '+PRIOR+' above CURRENT candidate below.';

test('without panels there is no note, and the reviewer reads the text it always read',()=>{
 for(const visual of [manifest([]),manifest([],PRIOR),{...manifest([]),profiles:VISUAL_PROFILES.map(({id})=>({id,panels:[]}))}])assert.equal(visualPanelNote(visual),'');
 const first=instruction(manifest([])),later=instruction(manifest([],PRIOR));
 assert.ok(first.includes(' and desktop in light/dark modes. No prior captured candidate is available; do not invent a baseline comparison. Examine the visible application,'),first);
 assert.ok(later.includes(' and desktop in light/dark modes. Each image '+PAIR+' Inspect the actual pixels for improvements and regressions; hashes alone are not comparison evidence. A REGRESSION '),later);
 for(const text of [first,later])assert.doesNotMatch(text,/panel|sheet|undefined/i);
});

test('on a first review the note names the profiles whose picture is a sheet and promises no prior candidate',()=>{
 const all=VISUAL_PROFILES.map(p=>p.id);
 assert.equal(visualPanelNote(manifest(all)),SHEETS(all)+INSPECT);
 assert.equal(visualPanelNote(manifest(PHONES)),SHEETS(PHONES)+INSPECT,'a plain picture gets no sentence of its own');
 const text=instruction(manifest(PHONES));
 assert.ok(text.includes('No prior captured candidate is available; do not invent a baseline comparison. '+SHEETS(PHONES)+INSPECT+' Examine the visible application,'),text);
 assert.doesNotMatch(text,/labelled PRIOR|above CURRENT/);
});

test('on a later review the prior candidate is a panel of a sheet, and stands above the current one only in the other pictures',()=>{
 const note=visualPanelNote(manifest(PHONES,PRIOR));
 assert.equal(note,SHEETS(PHONES)+' The panel labelled PRIOR shows the prior candidate as opened; every other panel shows CURRENT.'+INSPECT+' Each image of '+DESKTOPS.join(', ')+' '+PAIR);
 const text=instruction(manifest(PHONES,PRIOR));
 assert.ok(text.includes(' and desktop in light/dark modes. '+note+' Inspect the actual pixels for improvements and regressions; hashes alone are not comparison evidence. A REGRESSION '),text);
 assert.equal(text.split('above CURRENT candidate below').length,2,'said once, for the pictures it is true of');
 assert.doesNotMatch(text,/Each image compares/);
 const only=visualPanelNote(manifest(VISUAL_PROFILES.map(p=>p.id),PRIOR));
 assert.doesNotMatch(only,/above CURRENT/,'nothing is said about pairs where there is none');
});

test('the standards and the form of the reply do not depend on the pictures',()=>{
 const reply=text=>text.slice(text.indexOf(' A MATERIAL VISUAL FAILURE is '));
 assert.equal(reply(instruction(manifest(PHONES))),reply(instruction(manifest([]))));
 assert.equal(reply(instruction(manifest(PHONES,PRIOR))),reply(instruction(manifest([],PRIOR))));
 assert.match(reply(instruction(manifest(PHONES))),/include exactly one line VISUAL_REVIEW=/);
});
