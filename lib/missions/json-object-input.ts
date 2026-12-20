/** A provider accepts the JSON-object output mode only when the request's INPUT messages mention JSON. An
 * output contract stated in `instructions` does not count, so a request whose evidence happens not to contain
 * the word is refused before inference (HTTP 400). Every request that selects `text.format` json_object is
 * built through here: the transport is restated in the input unless the input already names it. */
export const JSON_OBJECT_INPUT_NOTICE='OUTPUT TRANSPORT: Respond with one JSON object.';
type Part={type?:unknown;text?:unknown};
type Message={role?:unknown;content?:unknown};
const named=(text:unknown)=>typeof text==='string'&&/json/i.test(text);
const texts=(message:Message):unknown[]=>typeof message?.content==='string'?[message.content]
 :Array.isArray(message?.content)?(message.content as Part[]).map(part=>part?.text):[];

export function jsonObjectInput<T extends {input?:unknown;text?:unknown}>(request:T):T{
 const format=(request.text as {format?:{type?:unknown}}|undefined)?.format;
 if(format?.type!=='json_object'||!Array.isArray(request.input))return request;
 const messages=request.input as Message[];
 if(messages.some(message=>texts(message).some(named)))return request;
 let target=-1;
 for(let index=messages.length-1;index>=0&&target<0;index--){
  const message=messages[index];
  if(message?.role==='user'&&(typeof message.content==='string'
   ||Array.isArray(message.content)&&(message.content as Part[]).some(part=>part?.type==='input_text'&&typeof part.text==='string')))target=index;
 }
 if(target<0)return {...request,input:[...messages,{role:'user',content:JSON_OBJECT_INPUT_NOTICE}]};
 const message=messages[target];
 let content:unknown;
 if(typeof message.content==='string')content=message.content+'\n\n'+JSON_OBJECT_INPUT_NOTICE;
 else{
  const parts=[...(message.content as Part[])];
  let last=-1;
  for(let index=parts.length-1;index>=0&&last<0;index--)if(parts[index]?.type==='input_text'&&typeof parts[index].text==='string')last=index;
  parts[last]={...parts[last],text:String(parts[last].text)+'\n\n'+JSON_OBJECT_INPUT_NOTICE};
  content=parts;
 }
 return {...request,input:messages.map((entry,index)=>index===target?{...entry,content}:entry)};
}
