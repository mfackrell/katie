// Transport-only unit fixture. No rendered or independently reviewed evidence.
// Actual correctness is exercised with Chromium in project-visual-acceptance.
import {VISUAL_PROFILES} from '../../scripts/project-visual-check.mjs';
export async function syntheticVisualTransport(){return VISUAL_PROFILES.map(profile=>({...profile,passed:true,issues:[],controlsInspected:1,image:Buffer.from([255,216,255,217])}));}
