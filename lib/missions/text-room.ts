// How texts share the bounded room of one model request.

/** A piece of a text that never ends or starts within one character: half an emoji is no valid JSON text for PostgreSQL. */
export const piece=(text:string,start:number,end:number)=>text.slice(start,end).replace(/^[\udc00-\udfff]|[\ud800-\udbff]$/g,'');
/** The characters a text takes inside a JSON string. */
export const size=(text:string)=>JSON.stringify(text).length-2;
/** Shares a room among texts of these sizes: a small one leaves what it does not need to the larger ones. */
export function shares(sizes:number[],room:number):number[]{
 const given=sizes.map(()=>0);let left=Math.max(0,room),open=sizes.map((value,index)=>({value,index})).sort((a,b)=>a.value-b.value);
 while(open.length){const share=Math.floor(left/open.length),[next]=open;given[next.index]=Math.min(next.value,share);left-=given[next.index];open=open.slice(1);}
 return given;
}
/** The longest beginning of a text that takes at most this room inside a JSON string. */
export function beginning(text:string,room:number):string{
 if(size(text)<=room)return text;
 let low=0,high=Math.min(text.length,Math.max(0,room));
 while(low<high){const middle=Math.ceil((low+high)/2);if(size(piece(text,0,middle))<=room)low=middle;else high=middle-1;}
 return piece(text,0,low);
}
