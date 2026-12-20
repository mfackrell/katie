/** Only explicit HTTP rejections prove that generation never started. Transport
 * failures, aborts, 408/5xx and incomplete model responses retain their holds.
 * A provider names a refused request in either field: `code`, or `type` with a
 * null code (an HTTP 400 `invalid_request_error`). Both are read, at the top
 * level and inside the provider's error body. */
export function rejectedBeforeInference(error:unknown){
 if(!error||typeof error!=='object')return false;
 type Body={code?:unknown;type?:unknown;error?:{code?:unknown;type?:unknown}};
 const e=error as Body&{status?:unknown;message?:unknown;error?:Body};
 const status=e.status;
 if([401,402,403,404,413,422,429].includes(Number(status)))return true;
 if(status!==400)return false;
 const named=(...values:unknown[])=>values.filter(value=>typeof value==='string').join(' ');
 const code=named(e.code,e.error?.code,e.error?.error?.code);
 const type=named(e.type,e.error?.type,e.error?.error?.type);
 const message=String(e.message??'');
 return /invalid_request|invalid_argument|unsupported|bad_request/i.test(code)||/\binvalid_request_error\b/i.test(type)
  ||/unsupported|invalid json payload|only supports .*api|credit balance|not supported/i.test(message);
}
export function boundedModelSupported(provider:string,model:string){
 if(/audio|realtime|transcrib|whisper|(?:^|[-_])tts(?:[-_]|$)|embedding|moderation|image|imagine|sora|lyria|nano-banana|computer-use|robotics/i.test(model))return false;
 // These long-running reasoning/research variants need a resumable background
 // response adapter. A synchronous 90-second call cannot safely provide that
 // capability; an observed GPT-5 Pro timeout retained an uncertain reservation.
 // This filter applies only to bounded orchestration, never ordinary chat.
 if(provider==='openai'&&/^(?:gpt-5(?:\.\d+)?-pro|o[13]-pro|o[34](?:-mini)?-deep-research)(?:-|$)/i.test(model))return false;
 // These are agent jobs served only by Interactions, not generateContent.
 return !(provider==='google'&&/^deep-research(?:-|$)/i.test(model.replace(/^models\//,'')));
}
