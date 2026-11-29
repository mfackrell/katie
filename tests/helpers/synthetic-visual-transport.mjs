// Transport-only unit fixture. No rendered or independently reviewed evidence.
// Actual correctness is exercised with Chromium in project-visual-acceptance.
import {VISUAL_PROFILES} from '../../scripts/project-visual-check.mjs';
export async function syntheticVisualTransport(){return VISUAL_PROFILES.map(profile=>({...profile,passed:true,issues:[],controlsInspected:1,image:Buffer.from([255,216,255,217])}));}

// Lifecycle/workflow unit tests stub the separately qualified visual boundary.
// This is fixture metadata only, never a claim of rendered or model-reviewed UI.
export function syntheticVisualReview({projectId,headSha,contractHash='b'.repeat(64)}){
 return{version:1,projectId,headSha,contractHash,manifestHash:'c'.repeat(64),passed:true,profiles:VISUAL_PROFILES.map((p,i)=>({id:p.id,screenshotSha256:String(i+1).repeat(64),reviewImageSha256:String(i+1).repeat(64),passed:true,findings:'Synthetic visual boundary fixture; no actual screenshot judgment.',comparison:null}))};
}
