// What a bounded request can hold of a repository: the names of its files, and the lines of a file that matter.

// Words that say nothing about a file, although a few file names contain them.
const COMMON=new Set('a an all and any are as at be by can do each every for from has have if in into is it its may must new no not of on one only or so than that the their then there this to use was when where which will with'.split(' '));
/** The parts of a name or text in lower case: "chooseAiMove" has choose, ai and move. */
function parts(text:string):string[]{
 return [...new Set(text.replace(/([a-z0-9])([A-Z])/g,'$1 $2').toLowerCase().split(/[^a-z0-9]+/)
  .map(part=>part.length>3&&part.endsWith('s')?part.slice(0,-1):part).filter(part=>part.length>1&&!COMMON.has(part)))];
}
/** How close each item is to a text: a part they share counts more, the fewer items have it. */
function closeness(items:string[],text:string):number[]{
 const wanted=new Set(parts(text)),shared=items.map(item=>parts(item).filter(part=>wanted.has(part))),uses=new Map<string,number>();
 for(const list of shared)for(const part of list)uses.set(part,(uses.get(part)??0)+1);
 return shared.map(list=>list.reduce((sum,part)=>sum+1/uses.get(part)!,0));
}
/** The same for paths: the ones that the text names come before all others, the first one named first. */
function pathCloseness(paths:string[],text:string):number[]{
 const most=parts(text).length;
 return closeness(paths,text).map((score,index)=>{const at=text.indexOf(paths[index]);return at<0?score:most+1-at/text.length;});
}
/** The paths closest to a text, the closest first. When none shares anything with it, the ones nearest to the root. */
export function closestPaths(paths:string[],text:string,count:number):string[]{
 const score=pathCloseness(paths,text),depth=(path:string)=>path.split('/').length;
 const ranked=paths.map((path,index)=>({path,score:score[index]})).sort((a,b)=>b.score-a.score||depth(a.path)-depth(b.path)),close=ranked.filter(p=>p.score>0);
 return (close.length?close:ranked).slice(0,count).map(p=>p.path);
}
/** A piece of a text that never ends or starts within one character: half an emoji is no valid JSON text for PostgreSQL. */
export const piece=(text:string,start:number,end:number)=>text.slice(start,end).replace(/^[\udc00-\udfff]|[\ud800-\udbff]$/g,'');
/** The characters a text takes inside a JSON string. */
export const size=(text:string)=>JSON.stringify(text).length-2;
const parent=(path:string)=>path.slice(0,path.lastIndexOf('/')+1)||'./';
const fileName=(path:string)=>{const name=path.slice(path.lastIndexOf('/')+1);return /\s/.test(name)?JSON.stringify(name):name;};

export type SourceManifest={files:Record<string,string>;omittedFiles:number;omittedDirectories:number};
/**
 * Every file name of a repository, by directory. When they do not all fit, the largest directories show the names closest
 * to the assignment and then their last ones, which are the newest where names carry a date, and count what they leave out.
 * Where not every directory can show up to five names, the ones farthest from the assignment are left out.
 */
export function sourceManifest(paths:string[],assignment:string,limit:number):SourceManifest{
 const score=pathCloseness(paths,assignment),directories=new Map<string,Array<{name:string;score:number;index:number}>>();
 paths.forEach((path,index)=>{
  const names=directories.get(parent(path))??[];directories.set(parent(path),names);
  names.push({name:fileName(path),score:score[index],index});
 });
 const ranked=[...directories.keys()].sort((a,b)=>Math.max(...directories.get(b)!.map(n=>n.score))-Math.max(...directories.get(a)!.map(n=>n.score))||a.split('/').length-b.split('/').length);
 const list=(most:number,shown:number):SourceManifest=>{
  const kept=new Set(ranked.slice(0,shown));let omittedFiles=0;
  const files=Object.fromEntries([...directories].filter(([directory])=>kept.has(directory)).map(([directory,names])=>{
   if(names.length<=most)return [directory,names.map(n=>n.name).join(' ')];
   const closest=new Set([...names].sort((a,b)=>b.score-a.score||b.index-a.index).slice(0,most));
   omittedFiles+=names.length-most;
   return [directory,[...names.filter(n=>closest.has(n)).map(n=>n.name),`(+${names.length-most} more)`].join(' ')];
  }));
  for(const directory of ranked.slice(shown))omittedFiles+=directories.get(directory)!.length;
  return {files,omittedFiles,omittedDirectories:ranked.length-kept.size};
 };
 const largest=(from:number,fits:(value:number)=>boolean)=>{let low=0,high=from;while(low<high){const middle=Math.ceil((low+high)/2);if(fits(middle))low=middle;else high=middle-1;}return low;};
 const fits=(most:number,shown:number)=>JSON.stringify(list(most,shown).files).length<=limit;
 // A few names of the closest directories tell more than every directory with hardly a name.
 const shown=largest(ranked.length,value=>fits(5,value));
 return list(largest(Math.max(0,...[...directories.values()].map(names=>names.length)),value=>fits(value,shown)),shown);
}

const DECLARATION=/^\s{0,4}(?:export\b|(?:async\s+)?function\b|(?:abstract\s+)?class\b|interface\b|type\s+\w|enum\b|def\s|func\s|(?:pub\s+)?fn\s|(?:const|let|var)\s+\w+[^=]*=\s*(?:async\s*)?(?:function\b|\([^)]*\)[^=]*=>|\w+\s*=>)|create\s|(?:test|describe|it)\()/i;
// What a page, a route or a test is addressed by.
const HOOK=/\b(?:id|data-[\w-]+|aria-\w+|role|name|href|action)=|\b(?:GET|POST|PUT|PATCH|DELETE)\b/;
/** The longest piece of one line that is shown. */
const LINE=600;
/** The lines that fit, taken in the given order and shown with their numbers. An ellipsis stands for what is left out. */
function linesThatFit(order:Iterable<number>,line:(number:number)=>string|undefined,total:number,limit:number):{excerpt:string;shownLines:number}{
 const kept=new Map<number,string>();let used=size('…\n');
 for(const number of order){
  const text=kept.has(number)?undefined:line(number);if(text===undefined)continue;
  // The gap before a line is counted with it.
  const numbered=`${number}: ${text}\n`,cost=size('…\n'+numbered);
  if(used+cost<=limit){kept.set(number,numbered);used+=cost;}
 }
 let excerpt='',last=0;
 for(const number of [...kept.keys()].sort((a,b)=>a-b)){excerpt+=(number>last+1?'…\n':'')+kept.get(number);last=number;}
 return {excerpt:excerpt+(kept.size&&last<total?'…\n':''),shownLines:kept.size};
}

export type SourceExcerpt={excerpt:string;shownLines:number;truncated:boolean};
/**
 * The numbered lines of a file that fit: all of them, or first the ones that contain a wanted word with what follows them,
 * then the ones that declare or address something, then the file from its top. An ellipsis stands for what is left out.
 */
export function sourceExcerpt(source:string,wanted:{assignment:string;find:string[]},limit:number):SourceExcerpt{
 const lines=source.split('\n'),complete=lines.map((line,index)=>`${index+1}: ${line}\n`).join('');
 if(size(complete)<=limit)return {excerpt:complete,shownLines:lines.length,truncated:false};
 const words=wanted.find.map(word=>word.trim()).filter(word=>word.length>1);
 const shown=(index:number)=>{
  const line=lines[index];if(line.length<=LINE)return line;
  const at=words.map(word=>line.indexOf(word)).filter(position=>position>=0).reduce((least,position)=>Math.min(least,position),Infinity);
  const start=Number.isFinite(at)?Math.max(0,Math.min(at-LINE/4,line.length-LINE)):0;
  return `${start>0?'…':''}${piece(line,start,start+LINE)}${start+LINE<line.length?'…':''}`;
 };
 const matches=words.map(word=>lines.flatMap((line,index)=>line.includes(word)?[index]:[])).filter(list=>list.length).sort((a,b)=>a.length-b.length).flatMap(list=>list.slice(0,12));
 const following=matches.flatMap(index=>Array.from({length:DECLARATION.test(lines[index])?27:5},(_,next)=>index-1+next));
 const near=closeness(lines,wanted.assignment);
 const telling=lines.map((line,index)=>({index,score:(DECLARATION.test(line)?1:0)+(HOOK.test(line)?1:0)+near[index]})).filter(line=>line.score>=1)
  .sort((a,b)=>b.score-a.score||a.index-b.index).map(line=>line.index);
 const order=[...matches,...following,...telling,...lines.keys()].map(index=>index+1);
 return {...linesThatFit(order,number=>lines[number-1]===undefined?undefined:shown(number-1),lines.length,limit),truncated:true};
}
/**
 * Where things are in a repository: every name in the directories of the given files, and the number of files in the
 * other directories down to the second level. What does not fit is left out, the smallest directories first; a directory
 * of the given files whose names do not fit is counted instead, so that nobody takes it for a missing one.
 */
export function sourceLayout(paths:string[],files:string[],limit:number):Record<string,string|number>{
 const near=new Set(files.map(parent)),counts=new Map<string,number>();
 for(const path of paths){const levels=path.split('/').slice(0,-1);for(let depth=1;depth<=Math.min(2,levels.length);depth++){const directory=levels.slice(0,depth).join('/')+'/';counts.set(directory,(counts.get(directory)??0)+1);}}
 const names=(directory:string)=>{const all=paths.filter(path=>parent(path)===directory).map(fileName);return all.slice(0,60).join(' ')+(all.length>60?` (+${all.length-60} more)`:'');};
 const entries:Array<[string,string|number]>=[...[...near].map((directory):[string,string]=>[directory,names(directory)]),
  ...[...counts].filter(([directory])=>!near.has(directory)).sort((a,b)=>a[0].split('/').length-b[0].split('/').length||b[1]-a[1])];
 let used=2;
 const fits=(entry:[string,string|number])=>{const cost=JSON.stringify(entry).length;if(used+cost>limit)return false;used+=cost;return true;};
 const counted=(directory:string):[string,number]=>[directory,paths.filter(path=>parent(path).startsWith(directory)).length];
 return Object.fromEntries(entries.flatMap(entry=>fits(entry)?[entry]:near.has(entry[0])?[counted(entry[0])].filter(fits):[]).sort((a,b)=>a[0]<b[0]?-1:1));
}
/** Shares a room among texts of these sizes: a small one leaves what it does not need to the larger ones. */
export function shares(sizes:number[],room:number):number[]{
 const given=sizes.map(()=>0);let left=Math.max(0,room),open=sizes.map((value,index)=>({value,index})).sort((a,b)=>a.value-b.value);
 while(open.length){const share=Math.floor(left/open.length),[next]=open;given[next.index]=Math.min(next.value,share);left-=given[next.index];open=open.slice(1);}
 return given;
}

/** The source a specification is written and reviewed against: one reading of the project's repository for each mission. */
export type RepositoryReading={repository:string;sha:string;observedAt:string;layout?:Record<string,string|number>;limitations:string[];
 files:Array<{path:string;totalLines:number;shownLines:number;truncated:boolean;excerpt?:string}>};
/** A request with as much of the reading as fits: nothing else in it is ever cut for the reading. */
export function requestWithReading(reading:RepositoryReading|undefined,limit:number,build:(reading:RepositoryReading|undefined)=>string):string{
 const complete=build(reading);
 if(!reading||complete.length<=limit)return complete;
 const shorten=(room:number)=>{
  const given=shares(reading.files.map(file=>size(file.excerpt??'')),room);
  return {...reading,files:reading.files.map((file,index)=>{
   const excerpt=file.excerpt??'';if(size(excerpt)<=given[index])return file;
   // What declares or addresses something stays longest, then the excerpt from its top.
   const lines=new Map(excerpt.split('\n').flatMap(line=>{const [,number,text]=/^(\d+): (.*)$/s.exec(line)??[];return number?[[Number(number),text] as const]:[];})),numbers=[...lines.keys()];
   const telling=numbers.filter(number=>DECLARATION.test(lines.get(number)!)||HOOK.test(lines.get(number)!));
   return {...file,truncated:true,...linesThatFit([...telling,...numbers],number=>lines.get(number),file.totalLines,given[index])};
  })};
 };
 const excerpts=reading.files.reduce((sum,file)=>sum+size(file.excerpt??''),0);
 const none={...reading,layout:{},files:[],limitations:['The excerpts and the layout had no room beside the other evidence of this request. What exists in the repository is unknown here.']};
 for(const candidate of [shorten(excerpts-(complete.length-limit)-200),shorten(0),none]){const request=build(candidate);if(request.length<=limit)return request;}
 return build(undefined);
}
