import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import ts from 'typescript';
const route=readFileSync('app/api/chat/route.ts','utf8');
const injector=readFileSync('lib/repo/content-injector.ts','utf8');
test('self inspection follow-up matches normal English and rejects unrelated images',()=>{
 const source=ts.createSourceFile('route.ts',route,ts.ScriptTarget.Latest,true);
 const declarations=[];
 function visit(node){
  if(ts.isVariableDeclaration(node)&&ts.isIdentifier(node.name)&&node.name.text==='continuitySelfInspection')declarations.push(node);
  ts.forEachChild(node,visit);
 }
 visit(source);
 assert.equal(declarations.length,1);
 const initializer=declarations[0].initializer;
 assert.ok(initializer);
 const calc=runInNewContext('(function(message,recentUserTopic,selfInspectionRequest){return ('+initializer.getText(source)+');})');
 assert.equal(calc('can you see yourself yet?','',false),true);
 assert.equal(calc('take a look','we were inspecting Katie routing code',true),true);
 assert.equal(calc('what is in the photo?','a photo',false),false);
});
test('self source file selection cannot be displaced by incidental filename hints',()=>{
 assert.match(injector,/if \(selfArchitecture\) \{/);
 assert.doesNotMatch(injector,/if \(selfArchitecture && !hints\.length\)/);
 assert.ok(injector.includes('"app/api/chat/route.ts"'));
});
