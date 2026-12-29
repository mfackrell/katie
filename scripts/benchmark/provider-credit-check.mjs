// Asks whether the account of the coding runs can pay again: the smallest request that generates something, because a free
// token count succeeds without credit. Only a confirmed refusal for want of credit, or no answer, keeps the work paused; any
// other answer is for the coding run itself to meet. Prints the provider's code only, never the key or an answer.
import {appendFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {providerCreditExhausted} from './native-run-policy.mjs';
export async function providerCredit({apiKey,fetchImpl=fetch}){
 let response,body;
 try{
  response=await fetchImpl('https://api.openai.com/v1/responses',{method:'POST',redirect:'error',signal:AbortSignal.timeout(60000),
   headers:{authorization:'Bearer '+apiKey,'content-type':'application/json'},
   body:JSON.stringify({model:'gpt-5.3-codex',input:'Reply with OK.',reasoning:{effort:'low'},max_output_tokens:16,store:false})});
  body=await response.json();
 }catch{return {available:false,code:'no_answer'};}
 const error=body?.error,code=[error?.code,error?.type].find(providerCreditExhausted);
 if(code)return {available:false,code};
 return response.status>=500||body?.status==='failed'?{available:false,code:'no_answer'}:{available:true,code:null};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 if(!process.env.OPENAI_API_KEY)throw Error('OPENAI_API_KEY is missing');
 const {available,code}=await providerCredit({apiKey:process.env.OPENAI_API_KEY});
 console.log(available?'The provider accepts requests.':'The provider does not accept requests: '+code);
 appendFileSync(process.env.GITHUB_OUTPUT,'available='+available+'\n');
}
