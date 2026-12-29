import assert from 'node:assert/strict';

const part=k=>k.replace(/~/g,'~0').replace(/\//g,'~1');
/** A management decision context with every generated reference resolved: what the manager is told, value by value. */
export function restore(context){
 const paths=new Set(context.contextReferencePaths??[]),resolving=new Set();
 const target=pointer=>pointer.slice(2).split('/').reduce((v,k)=>{
  const key=k.replace(/~1/g,'/').replace(/~0/g,'~');
  assert.ok(v!=null&&Object.hasOwn(v,key),'missing reference '+pointer);return v[key];
 },context);
 function walk(value,path){
  if(paths.has(path)){
   assert.deepEqual(Object.keys(value),['$ref']);
   assert.ok(!resolving.has(path),'reference cycle');resolving.add(path);
   const result=walk(target(value.$ref),value.$ref);resolving.delete(path);return result;
  }
  if(value&&typeof value==='object'&&Object.hasOwn(value,'$ref'))return structuredClone(value);
  return value&&typeof value==='object'?(Array.isArray(value)?value.map((v,i)=>walk(v,path+'/'+i)):
   Object.fromEntries(Object.entries(value).map(([k,v])=>[k,walk(v,path+'/'+part(k))]))):value;
 }
 const result=walk(context,'#');delete result.contextReferencePaths;delete result.contextReferencePolicy;
 return result;
}
