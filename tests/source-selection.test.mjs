import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';

const source=stripTypeScriptTypes(readFileSync('lib/missions/source-selection.ts','utf8'),{mode:'strip'});
const {closestPaths,piece,sourceManifest,sourceExcerpt,sourceLayout,shares,size,requestWithReading}=await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'));
const plain=value=>JSON.parse(JSON.stringify(value));

// The shape that hid a whole product from its reviewers: hundreds of tests and migrations before and after the code.
const repository=[
 ...Array.from({length:300},(_,i)=>`tests/unit-${String(i).padStart(3,'0')}.test.mjs`),
 ...Array.from({length:200},(_,i)=>`supabase/migrations/2026${String(i).padStart(4,'0')}_step.sql`),
 'README.md','app/layout.tsx','app/games/board/page.tsx','app/games/board/styles.css','app/api/chat/turn/route.ts',
 'lib/games/board/opponent.ts','lib/games/board/engine.ts','lib/router/intent.ts','lib/zeta/last module.ts','tests/games/board-engine.test.ts',
].sort();
const shown=manifest=>Object.entries(manifest.files).flatMap(([directory,names])=>names.replace(/ ?\(\+\d+ more\)$/,'').match(/"[^"]*"|\S+/g)?.map(name=>(directory==='./'?'':directory)+(name.startsWith('"')?JSON.parse(name):name))??[]);

test('every file name is shown when the names fit, whatever its place in the alphabet',()=>{
 const manifest=sourceManifest(repository,'Improve the board game',32000);
 assert.deepEqual(shown(manifest).sort(),repository);
 assert.equal(manifest.omittedFiles,0);assert.equal(manifest.omittedDirectories,0);
 assert.equal(manifest.files['./'],'README.md');
 assert.equal(manifest.files['lib/zeta/'],'"last module.ts"','a name with a space stays one name');
});
test('names that do not fit are left out of the largest directories first and counted',()=>{
 for(const limit of [8000,4000,2000,1000]){
  const manifest=sourceManifest(repository,'Improve the board opponent; see unit-007',limit),names=shown(manifest);
  assert.ok(JSON.stringify(manifest.files).length<=limit,String(limit));
  assert.equal(names.length+manifest.omittedFiles,repository.length,'nothing disappears without being counted');
  assert.equal(manifest.omittedDirectories,0);
  for(const path of ['app/games/board/page.tsx','lib/games/board/opponent.ts','lib/router/intent.ts','lib/zeta/last module.ts'])assert.ok(names.includes(path),path+' at '+limit);
  assert.ok(names.includes('tests/unit-007.test.mjs'),'the name the assignment speaks of stays');
  assert.ok(names.includes('tests/unit-299.test.mjs')||!names.includes('tests/unit-298.test.mjs'),'the last names stay before earlier ones');
  assert.match(manifest.files['tests/'],/\(\+\d+ more\)$/);
 }
});
test('when not even the directories fit, the ones closest to the assignment are kept',()=>{
 const paths=Array.from({length:400},(_,i)=>`area-${i}/part/file.ts`).concat('lib/checkout/total.ts');
 const manifest=sourceManifest(paths,'The checkout total is wrong',600);
 assert.ok(JSON.stringify(manifest.files).length<=600);
 assert.ok('lib/checkout/' in manifest.files);
 assert.equal(shown(manifest).length+manifest.omittedFiles,paths.length);
 assert.equal(Object.keys(manifest.files).length+manifest.omittedDirectories,401);
});
test('closeness follows the parts of a name, counts a rare part more and ignores common words',()=>{
 const paths=['lib/a/index.ts','lib/pay/index.ts','lib/pay/refundPolicy.ts','lib/pay/cards.ts','app/in/of/the.ts'];
 assert.deepEqual(closestPaths(paths,'A refund of the card in the shop',5),['lib/pay/refundPolicy.ts','lib/pay/cards.ts']);
 assert.deepEqual(closestPaths(paths,'Nothing here matches',5),[]);
 assert.equal(closestPaths(paths,'pay index',1)[0],'lib/pay/index.ts');
});

const code=Array.from({length:400},(_,i)=>i===210?'export function chooseMove(board) {':i===214?'  return "the wanted \\"rule\\"";':i===399?'<button id="restart" aria-label="Restart">':`  const filler${i} = "${'x'.repeat(40)}";`).join('\n');
const numbered=excerpt=>excerpt.split('\n').filter(line=>/^\d+: /.test(line)).map(line=>({number:Number(line.slice(0,line.indexOf(':'))),text:line.slice(line.indexOf(': ')+2)}));
test('a file that fits is shown completely with its line numbers',()=>{
 const result=sourceExcerpt('a\nb "c"\n',{assignment:'',find:[]},100);
 assert.deepEqual(plain(result),{excerpt:'1: a\n2: b "c"\n3: \n',shownLines:3,truncated:false});
});
test('a longer file is shown around the wanted words, its declarations and its hooks within the limit',()=>{
 for(const limit of [900,2500,6000]){
  const result=sourceExcerpt(code,{assignment:'How a move is chosen',find:['wanted']},limit),lines=numbered(result.excerpt),original=code.split('\n');
  assert.equal(result.truncated,true);assert.ok(size(result.excerpt)<=limit,`${size(result.excerpt)} of ${limit}`);
  assert.equal(result.shownLines,lines.length);
  for(const line of lines)assert.equal(line.text,original[line.number-1],'numbers are the numbers of the file');
  assert.deepEqual(lines.map(l=>l.number),[...lines.map(l=>l.number)].sort((a,b)=>a-b));
  for(const number of [211,215,400])assert.ok(lines.some(l=>l.number===number),`line ${number} within ${limit}`);
  assert.match(result.excerpt,/\n…\n/);
 }
});
test('what follows a wanted declaration is shown with it',()=>{
 const lines=numbered(sourceExcerpt(code,{assignment:'',find:['chooseMove']},4000).excerpt).map(l=>l.number);
 for(let number=211;number<=236;number++)assert.ok(lines.includes(number),String(number));
});
test('one very long line shows the part around the wanted word',()=>{
 const line='start '+'y'.repeat(5000)+' needle '+'z'.repeat(5000);
 const {excerpt}=sourceExcerpt(line+'\nnext\n'+'w'.repeat(9000),{assignment:'',find:['needle']},1500);
 assert.match(excerpt,/^1: ….* needle .*…$/m);assert.ok(size(excerpt)<=1500);
 assert.doesNotMatch(excerpt,/start/);
});
test('a cut never splits a character, so that the reading can always be saved',()=>{
 const line='😀'.repeat(900);
 for(const lead of ['','x']){
  const {excerpt}=sourceExcerpt(lead+line+'\n'+'w'.repeat(9000)+'\n'+'a needle '+line,{assignment:'',find:['needle']},4000);
  assert.ok(excerpt.isWellFormed());assert.match(excerpt,/😀…/);
 }
 for(const [text,start,end] of [['😀😀',1,4],['😀😀',0,3],['a😀',0,2],['ab',0,9]])assert.ok(piece(text,start,end).isWellFormed(),text);
 assert.equal(piece('a😀b',0,4),'a😀b');assert.equal(piece('a😀b',0,2),'a');
});
test('the layout names what lies beside the files that were read and counts the rest',()=>{
 const layout=sourceLayout(repository,['app/games/board/page.tsx','README.md'],2500);
 assert.equal(layout['app/games/board/'],'page.tsx styles.css');assert.equal(layout['./'],'README.md');
 assert.equal(layout['tests/'],301);assert.equal(layout['lib/games/'],2);assert.equal('lib/games/board/' in layout,false,'only two levels are counted');
 const small=sourceLayout(repository,['app/games/board/page.tsx'],120);
 assert.ok(JSON.stringify(small).length<=120);assert.equal(small['app/games/board/'],'page.tsx styles.css');
});
test('a small text leaves the room it does not need to the larger ones',()=>{
 assert.deepEqual(shares([100,5000,9000,300],6000),[100,2800,2800,300]);
 assert.deepEqual(shares([10,20],1000),[10,20]);assert.deepEqual(shares([],10),[]);
 assert.ok(shares([7,7,7],10).reduce((a,b)=>a+b,0)<=10);
});

const reading={repository:'o/r',sha:'a'.repeat(40),observedAt:'now',layout:{'lib/':2},limitations:['bounded'],files:[
 {path:'lib/a.ts',totalLines:2,shownLines:2,truncated:false,excerpt:'1: a\n2: b\n'},
 {path:'lib/b.ts',totalLines:200,shownLines:200,truncated:false,excerpt:Array.from({length:200},(_,i)=>`${i+1}: const value${i} = "${'v'.repeat(30)}";\n`).join('')}]};
const request=(plan,limit)=>requestWithReading(reading,limit,part=>JSON.stringify({plan,...(part?{reading:part}:{})}));
test('a request keeps the whole reading when it fits and is unchanged without one',()=>{
 assert.deepEqual(JSON.parse(request('p',96000)).reading,reading);
 assert.equal(requestWithReading(undefined,1,part=>String(part)),'undefined','a request that never had a reading is built once and as it always was');
});
test('a request with less room gets a shorter reading, and its other evidence is never cut',()=>{
 const plan='p'.repeat(5000);let before=Infinity;
 for(const limit of [12000,9000,7000,6000]){
  const text=request(plan,limit),value=JSON.parse(text);
  assert.ok(text.length<=limit,`${text.length} of ${limit}`);assert.equal(value.plan,plan);
  assert.equal(value.reading.files[0].excerpt,reading.files[0].excerpt,'the small file stays complete');
  const long=value.reading.files[1];
  assert.equal(long.truncated,true);assert.ok(long.shownLines<before);before=long.shownLines;
  assert.equal(long.excerpt.split('\n').filter(line=>/^\d+: /.test(line)).length,long.shownLines);
  assert.ok(reading.files[1].excerpt.startsWith(long.excerpt.replace(/…\n$/,'')),'whole lines from the top');
 }
 const names=JSON.parse(request(plan,5520));assert.equal(names.plan,plan);
 assert.deepEqual(names.reading.files.map(file=>[file.path,file.shownLines,file.truncated]),[['lib/a.ts',0,true],['lib/b.ts',0,true]],'the names stay longest');
 const wide={...reading,layout:Object.fromEntries(Array.from({length:90},(_,i)=>[`area-${i}/`,i]))};
 const bare=JSON.parse(requestWithReading(wide,5600,part=>JSON.stringify({plan,...(part?{reading:part}:{})}))).reading;
 assert.deepEqual([bare.sha,bare.files,bare.layout],[reading.sha,[],{}]);assert.match(bare.limitations.join(),/had no room/,'a request says that it could not show the source');
 assert.deepEqual(JSON.parse(request(plan,5100)),{plan},'without any room the request stands without the reading');
 assert.equal(JSON.parse(request(plan,100)).plan,plan,'a request that never fitted is not changed here');
});
