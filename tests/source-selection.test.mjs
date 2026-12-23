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
  const steps=manifest.files['supabase/migrations/'].split(' ').filter(name=>name.endsWith('.sql'));
  assert.deepEqual(steps.map(name=>'supabase/migrations/'+name),repository.filter(path=>path.startsWith('supabase/migrations/')).slice(200-steps.length),'the last names stay');
  if(limit===4000)assert.ok(steps.length>0&&steps.length<200);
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
test('a list that cannot hold every directory shows names of the closest ones, not directories without names',()=>{
 const paths=Array.from({length:700},(_,d)=>Array.from({length:8},(_,f)=>`packages/area-${d}/file-${f}.ts`)).flat().concat('lib/checkout/total.ts','lib/checkout/rules.ts');
 for(const limit of [32000,8000,2000]){
  const manifest=sourceManifest(paths,'The checkout total is wrong',limit),length=JSON.stringify(manifest.files).length;
  assert.ok(length<=limit&&length>limit*0.9,`${length} of ${limit}`);
  assert.equal(manifest.files['lib/checkout/'],'total.ts rules.ts');
  for(const [directory,names] of Object.entries(manifest.files))assert.ok(directory==='lib/checkout/'||names.split(' ').filter(name=>name.endsWith('.ts')).length>=5,directory+names);
  assert.equal(shown(manifest).length+manifest.omittedFiles,paths.length);assert.equal(Object.keys(manifest.files).length+manifest.omittedDirectories,701);
 }
});
test('closeness follows the parts of a name, counts a rare part more and ignores common words',()=>{
 const paths=['lib/a/index.ts','lib/pay/index.ts','lib/pay/refundPolicy.ts','lib/pay/cards.ts','app/in/of/the.ts'];
 assert.equal(closestPaths(['order.ts','order-list.ts','lib/shop/refund.ts'],'Refund an order',1)[0],'lib/shop/refund.ts');
 assert.deepEqual(closestPaths(paths,'A refund of the card in the shop',5),['lib/pay/refundPolicy.ts','lib/pay/cards.ts']);
 assert.deepEqual(closestPaths(['lib/a/index.ts','app/page.tsx','README.md'],'Nothing here matches',2),['README.md','app/page.tsx'],'without anything close the ones nearest to the root');
 assert.equal(closestPaths(paths,'pay index',1)[0],'lib/pay/index.ts');
});
test('a path that the text names comes first, whatever other names share with the text',()=>{
 const others=Array.from({length:40},(_,n)=>`docs/failure-reason-${n}.md`),paths=['lib/a/order-worker.ts','lib/b/order-store.ts','docs/provider-timeout-root-cause.md',...others];
 const text='Start at lib/b/order-store.ts and explain the root cause of the timeout of the provider and every other failure reason. Compare lib/a/order-worker.ts.';
 assert.deepEqual(closestPaths(paths,text,3),['lib/b/order-store.ts','lib/a/order-worker.ts','docs/provider-timeout-root-cause.md']);
 const many=[...Array.from({length:300},(_,n)=>`lib/b/order-reason-${n}.ts`),...paths];
 assert.match(sourceManifest(many,text,1500).files['lib/b/'],/order-store\.ts/);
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
test('a frequent word leaves room for a rare one, for what the file declares and for what the assignment speaks of',()=>{
 // Lines of one length: what is left after the last one that fits is too small for any other.
 const even=Array.from({length:400},(_,i)=>(i===210?'export function chooseMove(board) {':i===214?'  wanted rule':i===300?'  // the opponent plans ahead':i===399?'<button id="restart">':`  filler ${i}`).padEnd(60,'.')).join('\n');
 const has=(assignment,find,limit,...wanted)=>{const lines=numbered(sourceExcerpt(even,{assignment,find},limit).excerpt).map(line=>line.number);for(const number of wanted)assert.ok(lines.includes(number),`line ${number} in ${lines}`);};
 has('',['filler','wanted'],700,215);
 has('',['filler'],2500,211,400);
 has('The opponent plans ahead',[],900,301);
});
test('the limit holds to the character when every shown line has a gap beside it',()=>{
 const lines=Array.from({length:300},(_,i)=>i%2?`<a id="${i}">`:'y'.repeat(500)).join('\n');
 for(let limit=1;limit<1200;limit+=3)assert.ok(size(sourceExcerpt(lines,{assignment:'',find:[]},limit).excerpt)<=limit,String(limit));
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
 assert.deepEqual(sourceLayout(repository,['README.md'],52),{'./':'README.md','supabase/':200,'tests/':301},'the largest directories stay');
 assert.match(sourceLayout(repository,['tests/unit-001.test.mjs'],4500)['tests/'],/^unit-000\S+( \S+){59} \(\+240 more\)$/);
});
test('a directory of a read file whose names do not fit is counted, never left out',()=>{
 const layout=sourceLayout(repository,['tests/unit-001.test.mjs','app/games/board/page.tsx'],200);
 assert.equal(layout['tests/'],301);assert.equal(layout['app/games/board/'],'page.tsx styles.css');assert.ok(JSON.stringify(layout).length<=200);
});
test('a small text leaves the room it does not need to the larger ones',()=>{
 assert.deepEqual(shares([100,5000,9000,300],6000),[100,2800,2800,300]);
 assert.deepEqual(shares([10,20],1000),[10,20]);assert.deepEqual(shares([],10),[]);assert.deepEqual(shares([5,9],-3),[0,0]);
 assert.ok(shares([7,7,7],10).reduce((a,b)=>a+b,0)<=10);
});

const reading={repository:'o/r',sha:'a'.repeat(40),observedAt:'now',layout:{'lib/':2},limitations:['bounded'],files:[
 {path:'lib/a.ts',totalLines:2,shownLines:2,truncated:false,excerpt:'1: a\n2: b\n'},
 {path:'lib/b.ts',totalLines:200,shownLines:200,truncated:false,excerpt:Array.from({length:200},(_,i)=>`${i+1}: const value${i} = "${'v'.repeat(30)}";\n`).join('')}]};
const request=(plan,limit)=>requestWithReading(reading,limit,part=>JSON.stringify({plan,...(part?{reading:part}:{})}));
test('a request keeps the whole reading when it fits and is unchanged without one',()=>{
 for(const limit of [96000,JSON.stringify({plan:'p',reading}).length])assert.deepEqual(JSON.parse(request('p',limit)).reading,reading);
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
test('a shorter reading keeps the lines that declare or address something, in their place and with their numbers',()=>{
 const lines=Array.from({length:160},(_,i)=>i%20===10?`export function step${i}() {`:i%20===15?` <button data-testid="b${i}">`:` filler ${i}\u2028${'z'.repeat(40)}`);
 const file={path:'lib/long.ts',totalLines:200,shownLines:160,truncated:true,excerpt:lines.map((line,i)=>`${i+1}: ${line}\n`).join('')+'…\n'};
 const build=part=>JSON.stringify({plan:'p',...(part?{reading:part}:{})}),full=build({...reading,files:[file]}).length;
 for(const less of [2000,6000,8000]){
  const text=requestWithReading({...reading,files:[file]},full-less,build),[short]=JSON.parse(text).reading.files,left=numbered(short.excerpt);
  assert.ok(text.length<=full-less);assert.equal(short.shownLines,left.length);assert.ok(left.length<160);
  for(const {number,text} of left)assert.equal(text,lines[number-1]);
  for(let i=0;i<160;i++)if(i%20===10||i%20===15)assert.ok(left.some(line=>line.number===i+1),`line ${i+1} with ${less} less`);
  assert.equal(short.excerpt.split('…\n').length-1,left.filter((line,i)=>line.number!==(left[i-1]?.number??0)+1).length+1,'an ellipsis stands for every gap and for the end');
 }
});
