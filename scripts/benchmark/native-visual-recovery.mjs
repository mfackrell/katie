// Trusted host only. Restore existing pixels from the authenticated failed run;
// this does not recapture, attest a review, consume a grant or replay a phase.
import {existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,lstatSync,writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {inflateRawSync} from 'node:zlib';
import {isDeepStrictEqual} from 'node:util';
// The trusted workflow relocates benchmark modules to native-host and verifier
// modules to its sibling project-tools. Repository tests use the source layout.
const sourceVisualModule=new URL('../project-visual-check.mjs',import.meta.url);
const {readVisualEvidence,visualHash,VISUAL_PROFILES}=await import(existsSync(sourceVisualModule)?sourceVisualModule.href:new URL('../project-tools/project-visual-check.mjs',import.meta.url).href);

// The manifest holds the findings of six captures, as before, and up to 16 KiB more for the records of the review sheets,
// whose labels carry the names of scenarios.
const archiveLimit=8*1024*1024,manifestLimit=(64+16)*1024,imageLimit=250000;
const sha=value=>typeof value==='string'&&/^[a-f0-9]{40}$/.test(value);
const digest=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const fail=reason=>{throw Error('NATIVE_VISUAL_RECOVERY_DENIED: '+reason);};
const same=(actual,expected,reason)=>{if(!isDeepStrictEqual(actual,expected))fail(reason);};

// Parse the bounded central directory; never extract paths supplied by the ZIP.
// The artifact can also contain unrelated browser PNGs and other candidates.
function entries(zip){
 if(!Buffer.isBuffer(zip)||zip.length<22||zip.length>archiveLimit)fail('screenshot archive exceeds bounds');
 let end=-1;
 for(let p=zip.length-22;p>=Math.max(0,zip.length-65557);p--){
  if(zip.readUInt32LE(p)===0x06054b50&&p+22+zip.readUInt16LE(p+20)===zip.length){end=p;break;}
 }
 if(end<0)fail('invalid screenshot archive');
 const count=zip.readUInt16LE(end+10),start=zip.readUInt32LE(end+16),size=zip.readUInt32LE(end+12);
 if(zip.readUInt16LE(end+4)||zip.readUInt16LE(end+6)||zip.readUInt16LE(end+8)!==count||
    count<1||count>512||start+size!==end)fail('unsupported screenshot archive');
 const result=new Map();let offset=start;
 for(let i=0;i<count;i++){
  if(offset+46>end||zip.readUInt32LE(offset)!==0x02014b50)fail('invalid screenshot directory');
  const nameLength=zip.readUInt16LE(offset+28),extra=zip.readUInt16LE(offset+30),comment=zip.readUInt16LE(offset+32);
  const next=offset+46+nameLength+extra+comment;
  if(!nameLength||nameLength>1024||next>end||zip.readUInt16LE(offset+34))fail('invalid screenshot entry');
  const name=zip.subarray(offset+46,offset+46+nameLength).toString('utf8');
  const parts=name.replace(/\/$/,'').split('/');
  if(!/^[A-Za-z0-9_./-]+$/.test(name)||parts.some(p=>!p||p==='.'||p==='..')||result.has(name))fail('unsafe or duplicate screenshot path');
  result.set(name,{name,flags:zip.readUInt16LE(offset+8),method:zip.readUInt16LE(offset+10),
   compressed:zip.readUInt32LE(offset+20),unpacked:zip.readUInt32LE(offset+24),local:zip.readUInt32LE(offset+42),
   mode:zip.readUInt32LE(offset+38)>>>16,start});
  offset=next;
 }
 if(offset!==end)fail('invalid screenshot directory size');
 return result;
}

function bytes(zip,entry,limit){
 if(!entry||entry.name.endsWith('/')||(entry.mode&0o170000)&&((entry.mode&0o170000)!==0o100000)||
    entry.flags&~0x808||![0,8].includes(entry.method)||entry.unpacked<1||entry.unpacked>limit||entry.compressed>archiveLimit||
    entry.local+30>entry.start||zip.readUInt32LE(entry.local)!==0x04034b50)fail('unsafe screenshot file');
 const at=entry.local,nameLength=zip.readUInt16LE(at+26),extra=zip.readUInt16LE(at+28),data=at+30+nameLength+extra;
 if(data>entry.start||data+entry.compressed>entry.start||zip.readUInt16LE(at+6)!==entry.flags||zip.readUInt16LE(at+8)!==entry.method||
    zip.subarray(at+30,at+30+nameLength).toString('utf8')!==entry.name)fail('screenshot local header mismatch');
 if(!(entry.flags&8)&&(zip.readUInt32LE(at+18)!==entry.compressed||zip.readUInt32LE(at+22)!==entry.unpacked))fail('screenshot size mismatch');
 let result;
 try{const compressed=zip.subarray(data,data+entry.compressed);result=entry.method===0?compressed:inflateRawSync(compressed,{maxOutputLength:limit});}
 catch{fail('invalid or oversized screenshot compression');}
 if(result.length!==entry.unpacked)fail('screenshot size mismatch');
 return result;
}

function anchored(saved,full,label){
 if(!saved||!full?.visualEvidence||!digest(full.visualEvidence.manifestHash))fail(label+' proof missing');
 if(saved.visualEvidenceDigest!==undefined){
  if(saved.visualEvidenceDigest!==visualHash(JSON.stringify(full.visualEvidence)))fail(label+' proof changed');
 }else same(saved.visualEvidence,full.visualEvidence,label+' proof changed');
}

function expectedProof({record,verification,previousReview}){
 const action=record?.lastCompleted?.adaptiveRepair?.nextAction??record?.phase;
 if(!sha(record?.completedCheckpointSha)||!digest(record.approvedScope?.contractHash)||typeof record.projectId!=='string'||
    verification?.head!==record.completedCheckpointSha)fail('saved candidate identity required');
 const saved=record.lastCompleted?.verification;
 if(saved?.head!==verification.head||saved.passed!==verification.passed)fail('saved verification mismatch');
 let proof,headSha;
 if(previousReview!==undefined){
  if(action!=='verification'||verification.pending!==true||saved.pending!==true||verification.passed!==false||
     !sha(previousReview?.reviewedHeadSha)||previousReview.reviewedHeadSha===record.completedCheckpointSha||
     previousReview.visualEvidence?.headSha!==previousReview.reviewedHeadSha)fail('prior comparison candidate mismatch');
  anchored(record.lastCompleted.review,previousReview,'prior review');
  if(record.lastCompleted.review.reviewedHeadSha!==previousReview.reviewedHeadSha)fail('saved prior review mismatch');
  proof=previousReview.visualEvidence;headSha=previousReview.reviewedHeadSha;
  if(proof.projectId!==record.projectId||proof.contractHash!==record.approvedScope.contractHash)fail('prior comparison scope mismatch');
 }else{
  if(!['review','final-review','repair'].includes(action)||verification.pending===true)fail('no pending screenshot-dependent phase');
  anchored(saved,verification,'verification');proof=verification.visualEvidence;headSha=verification.head;
  if(proof.headSha!==headSha)fail('verification candidate mismatch');
 }
 if(!Array.isArray(proof.profiles)||proof.profiles.length!==6||typeof proof.passed!=='boolean')fail('complete saved visual proof required');
 return{proof,headSha};
}

// Which pictures exist is said by the manifest's own records. Where a picture lies is not: every record has one name it may
// carry, so a name never leads out of the candidate's directory.
const captureNames=manifest=>['manifest.json',...VISUAL_PROFILES.flatMap(({id},i)=>{
 const p=manifest.profiles[i],panels=p?.panels??[];
 if(!p?.screenshot||!Array.isArray(panels)||panels.length>3)fail('invalid screenshot records');
 return[[p.screenshot,id+'.jpg'],[p.previousScreenshot,'previous-'+id+'.jpg'],[p.reviewScreenshot,'review-'+id+'.jpg'],...panels.map((panel,n)=>[panel??{},'panel-'+id+'-'+(n+1)+'.jpg'])]
  .filter(([record])=>record).map(([record,name])=>{if(record.file!==name)fail('unexpected screenshot name');return name;});
})];
function validateProof(evidence,{proof,headSha},previousReview){
 const {manifest}=evidence;
 if(evidence.manifestHash!==proof.manifestHash)fail('restored manifest changed');
 if(previousReview===undefined){
  same({headSha,manifestHash:evidence.manifestHash,passed:manifest.passed,profiles:manifest.profiles.map(p=>({id:p.id,passed:p.passed,issues:p.issues,screenshot:p.screenshot}))},proof,'saved visual verification changed');
 }else{
  if((proof.previousHeadSha??null)!==(manifest.previousHeadSha??null))fail('prior review comparison mismatch');
  for(const [i,p]of manifest.profiles.entries()){
   const reviewed=proof.profiles[i];
   if(reviewed.id!==p.id||reviewed.screenshotSha256!==p.screenshot.sha256||reviewed.reviewImageSha256!==(p.reviewScreenshot??p.screenshot).sha256||
      (reviewed.previousScreenshotSha256??null)!==(p.previousScreenshot?.sha256??null))fail('prior review image mismatch');
  }
 }
}

// Preserve the full historical artifact separately. This subset stays bounded
// by one manifest plus the pictures of one candidate (for each of six profiles the current, the prior, the review image
// and at most three panels) regardless of repairs.
export function stageNativeVisualRecovery({record,verification,previousReview,temporaryRoot}){
 const output=join(temporaryRoot,'native-recovery-visual-evidence');
 // Never leave an earlier checkpoint's subset to be uploaded on selection error.
 rmSync(output,{recursive:true,force:true});
 const expected=expectedProof({record,verification,previousReview}),{headSha,proof}=expected;
 const pattern=new RegExp('^native-visual-'+headSha+'-[A-Za-z0-9]{6}$'),selected=[];
 for(const name of readdirSync(temporaryRoot)){
  if(!pattern.test(name))continue;
  const directory=join(temporaryRoot,name),file=join(directory,'manifest.json');
  if(!lstatSync(directory).isDirectory()||lstatSync(directory).isSymbolicLink())fail('unsafe local screenshot directory');
  const stat=lstatSync(file);if(!stat.isFile()||stat.isSymbolicLink()||stat.size>manifestLimit)fail('unsafe local screenshot manifest');
  let manifest;try{manifest=JSON.parse(readFileSync(file,'utf8'));}catch{fail('invalid local screenshot manifest');}
  if(visualHash(JSON.stringify(manifest))===proof.manifestHash)selected.push({name,directory,manifest});
 }
 if(selected.length!==1)fail('missing or ambiguous local screenshot manifest');
 const source=selected[0],identity={projectId:record.projectId,headSha,contractHash:record.approvedScope.contractHash};
 try{
  validateProof(readVisualEvidence(source.directory,identity),expected,previousReview);
  const names=captureNames(source.manifest);same(readdirSync(source.directory).sort(),[...names].sort(),'unexpected local screenshot files');
  mkdirSync(output,{mode:0o700});const directory=join(output,source.name);mkdirSync(directory,{mode:0o700});
  for(const file of names)writeFileSync(join(directory,file),readFileSync(join(source.directory,file)),{flag:'wx',mode:0o600});
  const evidence=readVisualEvidence(directory,identity);validateProof(evidence,expected,previousReview);
  return{directory,evidence};
 }catch(error){rmSync(output,{recursive:true,force:true});if(error.message.startsWith('NATIVE_VISUAL_RECOVERY_DENIED'))throw error;fail('local screenshot integrity failure');}
}

/** Inputs are the authenticated diagnostics record/run and hydrated lifecycle.
 * previousReview is only for an interrupted verification of a repaired commit:
 * its restored directory remains bound to the prior head for comparison only.
 */
export async function restoreNativeVisualEvidence({github,repository,run,record,verification,previousReview,temporaryRoot}){
 const runId=String(run?.id??'');
 if(repository!=='mfackrell/katie'||!/^[1-9][0-9]*$/.test(runId)||record?.runId!==runId||
    !Number.isSafeInteger(run?.run_attempt)||run.run_attempt<1||record.runAttempt!==String(run.run_attempt)||
    run.status!=='completed'||!['failure','cancelled','timed_out'].includes(run.conclusion)||
    !['workflow_dispatch','issues'].includes(run.event)||run.path!=='.github/workflows/autonomous-development.yml'||run.head_branch!=='main'||
    run.repository?.full_name!==repository||run.head_repository?.full_name!==repository||!sha(run.head_sha))fail('authenticated same-run candidate required');
 const expected=expectedProof({record,verification,previousReview}),{proof,headSha}=expected;
 const list=await github(`/repos/${repository}/actions/runs/${runId}/artifacts?per_page=100`);
 if(!Array.isArray(list?.artifacts)||!Number.isSafeInteger(list.total_count)||list.total_count!==list.artifacts.length||list.total_count>100)fail('ambiguous screenshot artifacts');
 const subset=list.artifacts.filter(a=>a.name==='native-recovery-visual-evidence');
 // Legacy runs have only the full history artifact. Never fall back from a
 // present but expired/tampered subset, or increase the transport bounds.
 const matches=subset.length?subset:list.artifacts.filter(a=>a.name==='native-verification-screenshots');
 const artifact=matches[0];
 if(matches.length!==1||artifact.expired!==false||!Number.isSafeInteger(artifact.id)||artifact.id<1||
    !Number.isSafeInteger(artifact.size_in_bytes)||artifact.size_in_bytes<1||artifact.size_in_bytes>archiveLimit||
    String(artifact.workflow_run?.id)!==runId||artifact.workflow_run?.head_sha!==run.head_sha||
    artifact.expires_at!==undefined&&(!Number.isFinite(Date.parse(artifact.expires_at))||Date.parse(artifact.expires_at)<=Date.now()))fail('missing, expired or untrusted screenshot artifact');
 const zip=await github(`/repos/${repository}/actions/artifacts/${artifact.id}/zip`,true),files=entries(zip),selected=[];
 const pattern=new RegExp('^native-visual-'+headSha+'-[A-Za-z0-9]{6}/manifest\\.json$');
 for(const [name,entry]of files){
  if(!pattern.test(name))continue;
  let manifest;try{manifest=JSON.parse(bytes(zip,entry,manifestLimit).toString('utf8'));}catch(error){if(error.message.startsWith('NATIVE_VISUAL_RECOVERY_DENIED'))throw error;fail('invalid screenshot manifest');}
  if(visualHash(JSON.stringify(manifest))===proof.manifestHash)selected.push({name,manifest});
 }
 if(selected.length!==1)fail('missing or ambiguous exact screenshot manifest');
 const {name,manifest}=selected[0],prefix=name.slice(0,-'manifest.json'.length);
 if(manifest.version!==1||manifest.headSha!==headSha||manifest.projectId!==record.projectId||manifest.contractHash!==record.approvedScope.contractHash||
    manifest.independentReviewRequired!==true||!Array.isArray(manifest.profiles)||manifest.profiles.length!==6||typeof manifest.passed!=='boolean')fail('screenshot manifest identity mismatch');
 const names=captureNames(manifest);
 same([...files.keys()].filter(n=>n.startsWith(prefix)&&!n.endsWith('/')).map(n=>n.slice(prefix.length)).sort(),[...names].sort(),'unexpected screenshot candidate files');
 let directory;
 try{
  directory=mkdtempSync(join(temporaryRoot,'native-visual-'+headSha+'-'));
  for(const file of names)writeFileSync(join(directory,file),bytes(zip,files.get(prefix+file),file==='manifest.json'?manifestLimit:imageLimit),{flag:'wx',mode:0o600});
  const evidence=readVisualEvidence(directory,{projectId:record.projectId,headSha,contractHash:record.approvedScope.contractHash});
  validateProof(evidence,expected,previousReview);
  return{directory,evidence};
 }catch(error){if(directory)rmSync(directory,{recursive:true,force:true});if(error.message.startsWith('NATIVE_VISUAL_RECOVERY_DENIED'))throw error;fail('saved screenshot integrity failure');}
}
