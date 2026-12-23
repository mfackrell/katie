"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ChangeEvent,FormEvent } from "react";
import { SelfToolsOwnerSession } from "@/components/self-tools-owner-session";
import { browserOwnerAuth, ownerConversationHeaders } from "@/lib/tools/browser-owner-session";
import { parseCommand,parseRecords,parseSnapshot,parseReceipt,parseUsd,parseApprovedDraftSetup,draftSetupFields,isIncorrectRescheduleDraft,canTerminateIncorrectRescheduleDraft,RECORD_SECTIONS,type OwnerCommand,type RecordEntry,type RecordsPage,type RecordSection,type Snapshot,type TrialConfig } from "@/lib/independent-time/owner-contract";

const control="rounded-lg border border-white/15 px-3 py-2 text-sm hover:bg-white/5 disabled:opacity-40 disabled:cursor-not-allowed";
const field="block w-full rounded-lg border border-white/15 bg-zinc-950 px-3 py-2 text-sm";
const label="block space-y-1 text-sm text-zinc-300";
const money=(n:number)=>Number.isSafeInteger(n)?`$${Math.floor(n/1000000).toLocaleString("en-US")}.${String(n%1000000).padStart(6,"0").replace(/0{4}$/,"")}`:"Unavailable";
const stamp=(value:string)=>new Date(value).toLocaleString();
const sections:Record<RecordSection,string>={sessions:"Session history",journal:"Journal",threads:"Open threads",personalities:"Personality versions",evidence:"Execution evidence",tools:"Tool calls and results",summaries:"Memory summaries",ledger:"Resource ledger",attention:"Attention queue",security:"Security events",artifacts:"Workspace artifacts"};
const formString=(values:FormData,key:string)=>String(values.get(key)??"").trim();
function scheduleValues(text:string){return text.split(/\r?\n/).map(s=>s.trim()).filter(Boolean);}

async function api(path:string, options:RequestInit={}) {
  const headers=await ownerConversationHeaders();
  if(!headers.Authorization)throw Object.assign(new Error("Verified owner session required."),{status:401});
  const response=await fetch(path,{...options,headers,credentials:"same-origin",cache:"no-store",signal:AbortSignal.timeout(25000)});
  if(!response.ok) throw Object.assign(new Error((response.status===401||response.status===403)?"Verified owner session required.":response.status===409?"Control state changed. Refresh before proceeding.":response.status===503?"Control plane unavailable or outcome unconfirmed.":"Control plane rejected this operation."),{status:response.status});
  return response.json() as Promise<unknown>;
}
// File input is preferred for original proof-bound bytes. Textarea content is
// sent untrimmed, including its final LF. Decode strictly and retain a BOM if
// one exists so an unexpected BOM cannot silently change the evidence digest.
async function exactUtf8Field(values:FormData,key:string,labelText:string,maxBytes:number):Promise<string>{
  const selected=values.get(key+"File");
  let raw=String(values.get(key)??"");
  if(selected instanceof File&&selected.size>0){
    if(raw.length)throw Error("Provide either the "+labelText+" file or pasted text, not both.");
    if(selected.size>maxBytes)throw Error("The "+labelText+" exceeds its byte limit.");
    try{raw=new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(await selected.arrayBuffer());}
    catch{throw Error("The "+labelText+" file must be valid UTF-8.");}
  }
  if(!raw.length)throw Error("Provide the "+labelText+".");
  if(new TextEncoder().encode(raw).byteLength>maxBytes)throw Error("The "+labelText+" exceeds its byte limit.");
  return raw;
}
function DraftForm({onCreate,busy}:{onCreate:(value:OwnerCommand)=>void;busy:boolean}){
  const [inputError,setInputError]=useState(""),[reading,setReading]=useState(false),[importStatus,setImportStatus]=useState("");
  const mounted=useRef(true),pendingFile=useRef(false);
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
  async function importSetup(event:ChangeEvent<HTMLInputElement>){
    const input=event.currentTarget,file=input.files?.[0],form=input.form;
    input.value="";
    if(!file||!form||pendingFile.current||busy)return;
    setInputError("");setImportStatus("");
    if(file.size>65536){setInputError("Approved setup exceeds its byte limit.");return;}
    pendingFile.current=true;setReading(true);
    try{
      const raw=new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(await file.arrayBuffer());
      const setup=await parseApprovedDraftSetup(raw);
      if(!setup)throw Error("Setup does not match the exact December 22 trial, charter, personality and provenance. Use the December 22 setup file; the December 28 schedule is superseded.");
      if(!mounted.current||!form.isConnected)return;
      const values=Object.entries(draftSetupFields(setup)).map(([name,value])=>({el:form.elements.namedItem(name),value}));
      const uploads=[form.elements.namedItem("charterFile"),form.elements.namedItem("personalityFile")];
      if(!values.every(({el})=>el instanceof HTMLInputElement||el instanceof HTMLTextAreaElement)||!uploads.every(el=>el instanceof HTMLInputElement))throw Error("Draft form is unavailable.");
      for(const {el,value} of values)if(el instanceof HTMLInputElement||el instanceof HTMLTextAreaElement)el.value=value;
      for(const el of uploads)if(el instanceof HTMLInputElement)el.value="";
      setImportStatus("Exact December 22 setup verified and loaded. Review the form, then create the inactive draft.");
    }catch(error){if(mounted.current)setInputError(error instanceof Error?error.message:"Unable to import the approved setup.");}
    finally{pendingFile.current=false;if(mounted.current)setReading(false);}
  }
  async function submit(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();if(pendingFile.current||busy)return;setInputError("");
    const v=new FormData(event.currentTarget);
    pendingFile.current=true;setReading(true);
    let charter:string,personality:string;
    try{
      charter=await exactUtf8Field(v,"charter","owner-approved charter",24000);
      personality=await exactUtf8Field(v,"personality","Katie’s original personality",12000);
    }catch(error){if(mounted.current)setInputError(error instanceof Error?error.message:"Unable to read original files.");return;}
    finally{pendingFile.current=false;if(mounted.current)setReading(false);}
    if(!mounted.current)return;
    const config:TrialConfig={
      startsAt:formString(v,"startsAt"),expiresAt:formString(v,"expiresAt"),scheduledAt:scheduleValues(formString(v,"schedule")),
      budgetMicrousd:parseUsd(formString(v,"budget"))??0,sessionBudgetMicrousd:parseUsd(formString(v,"sessionBudget"))??0,
      maxDurationSeconds:Number(formString(v,"duration")),maxScheduledSessions:Number(formString(v,"maxSessions")),
      maxTrialTokens:Number(formString(v,"trialTokens")),maxSessionTokens:Number(formString(v,"tokens")),maxSessionToolCalls:Number(formString(v,"calls")),
      maxArtifactBytes:Number(formString(v,"bytes")),maxContextBytes:Number(formString(v,"contextBytes")),maxStepSeconds:Number(formString(v,"stepSeconds"))
    };
    onCreate({commandId:crypto.randomUUID(),action:"configure_trial",config,charter,personality,selfAuthoredEvidenceRef:formString(v,"provenance")});
  }
  return <form onSubmit={submit} className="space-y-4" onInput={()=>{if(importStatus)setImportStatus("");}}>
    <fieldset disabled={busy||reading} className="contents">
    <label className={label}>Load the December 22 approved trial setup file (optional)<input className={field} type="file" accept=".json,application/json" onChange={importSetup}/></label>
    {importStatus&&<p role="status" className="text-sm text-emerald-300">{importStatus}</p>}
    <div className="grid gap-4 sm:grid-cols-2">
      <label className={label}>Trial start (UTC ISO timestamp)<input className={field} name="startsAt" placeholder="YYYY-MM-DDTHH:mm:ssZ" required/></label>
      <label className={label}>Trial expiration (UTC ISO timestamp)<input className={field} name="expiresAt" placeholder="YYYY-MM-DDTHH:mm:ssZ" required/></label>
      <label className={label}>Proposed aggregate trial budget (USD)<input className={field} name="budget" defaultValue="100" inputMode="decimal" required/></label>
      <label className={label}>Per-session ceiling (USD)<input className={field} name="sessionBudget" inputMode="decimal" required/></label>
      <label className={label}>Maximum session duration (seconds)<input className={field} name="duration" type="number" min={1} max={3600} defaultValue={3600} required/></label>
      <label className={label}>Maximum scheduled sessions<input className={field} name="maxSessions" type="number" min={1} max={12} defaultValue={12} required/></label>
      <label className={label}>Trial token ceiling<input className={field} name="trialTokens" type="number" min={1} step={1} required/></label>
      <label className={label}>Session token ceiling<input className={field} name="tokens" type="number" min={1} step={1} required/></label>
      <label className={label}>Session tool-call ceiling<input className={field} name="calls" type="number" min={1} step={1} required/></label>
      <label className={label}>Artifact storage ceiling (bytes)<input className={field} name="bytes" type="number" min={1} step={1} required/></label>
      <label className={label}>Restored context ceiling (bytes)<input className={field} name="contextBytes" type="number" min={1} step={1} required/></label>
      <label className={label}>Maximum execution step (seconds)<input className={field} name="stepSeconds" type="number" min={1} max={55} step={1} required/></label>
    </div>
    <label className={label}>Scheduled sessions (one UTC ISO timestamp per line)<textarea className={field} name="schedule" rows={5} required/></label>
    <label className={label}>Original owner-approved charter file (exact UTF-8)<input className={field} type="file" name="charterFile" accept=".md,.txt,text/markdown,text/plain"/></label>
    <label className={label}>Or paste the original charter, preserving its final newline<textarea className={field} name="charter" rows={6} maxLength={24000}/></label>
    <label className={label}>Katie&apos;s original self-authored personality file (exact UTF-8 Markdown)<input className={field} type="file" name="personalityFile" accept=".md,.txt,text/markdown,text/plain"/></label>
    <label className={label}>Or paste the original personality, preserving its final newline<textarea className={field} name="personality" rows={6} maxLength={12000}/></label>
    {inputError&&<p role="alert" className="text-sm text-red-300">{inputError}</p>}
    <label className={label}>Reference to independent evidence of self-authorship<input className={field} name="provenance" maxLength={512} required/></label>
    <button className={control} disabled={busy||reading} type="submit">Create inactive draft</button>
    </fieldset>
    <p className="text-xs text-zinc-400">Creating a draft does not activate sessions, approve expenditures, or start the runner.</p>
  </form>;
}
function RecordText({entry}:{entry:RecordEntry}) {
  return <article className="min-w-0 rounded-lg border border-white/10 p-4">
    <div className="flex flex-wrap items-start justify-between gap-2"><h3 className="font-medium break-all">{entry.title}</h3>{entry.status&&<span className="text-xs text-zinc-400">{entry.status}</span>}</div>
    <p className="mt-1 text-xs text-zinc-500">{stamp(entry.observedAt)} · {entry.id}</p>
    {entry.detail!==undefined&&<p className="mt-3 whitespace-pre-wrap break-words text-sm text-zinc-300">{entry.detail}</p>}
    {entry.content!==undefined&&<pre className="mt-3 max-h-96 overflow-auto whitespace-pre-wrap break-words rounded bg-black/25 p-3 text-xs">{entry.content}</pre>}
  </article>;
}
export function IndependentTimeOwner({mutationsEnabled=false,activationEnabled=false}:{mutationsEnabled?:boolean;activationEnabled?:boolean}) {
  const [snapshot,setSnapshot]=useState<Snapshot|null>(null);
  const [status,setStatus]=useState("Checking control plane…");
  const [busy,setBusy]=useState(false),[unknown,setUnknown]=useState(false),[stale,setStale]=useState(true);
  const [approval,setApproval]=useState(false),[reason,setReason]=useState(""),[schedule,setSchedule]=useState("");
  const [section,setSection]=useState<RecordSection>("sessions"),[records,setRecords]=useState<RecordsPage|null>(null),[recordError,setRecordError]=useState(""),[recordBusy,setRecordBusy]=useState(false);
  const [left,setLeft]=useState<RecordEntry|null>(null),[right,setRight]=useState<RecordEntry|null>(null);
  const [rollback,setRollback]=useState("");
  const generation=useRef(0),snapshotRequest=useRef(0),recordRequest=useRef(0),commandRequest=useRef(0);
  const [stopping,setStopping]=useState(false);
  // Deliberately increment the latest request epoch, not the effect's old value.
  const invalidateGeneration=useCallback(()=>{++generation.current;},[]);
  const clearPrivateState=useCallback(()=>{
    ++generation.current;++snapshotRequest.current;++recordRequest.current;++commandRequest.current;
    setSnapshot(null);setRecords(null);setLeft(null);setRight(null);setRollback("");setApproval(false);setReason("");setSchedule("");
    setStale(true);setUnknown(false);setBusy(false);setStopping(false);setRecordBusy(false);setRecordError("");
  },[]);
  const refresh=useCallback(async()=>{
    const epoch=generation.current,id=++snapshotRequest.current;
    const current=()=>epoch===generation.current&&id===snapshotRequest.current;
    try {
      const data=parseSnapshot(await api("/api/independent-time"));
      if(!data)throw Error("Unverified control response.");
      if(!current())return;
      setSnapshot(data);setSchedule(data.trial?.config.scheduledAt.join("\n")??"");
      setApproval(false);setUnknown(false);setStale(false);setStatus("");
    } catch(error) {
      if(!current())return;
      setStale(true);const code=(error as {status?:number})?.status;
      if(code===401||code===403)clearPrivateState();
      setStatus(error instanceof Error?error.message:"Unable to verify control state.");
    }
  },[clearPrivateState]);
  const readRecords=useCallback(async(collection:RecordSection,cursor?:string)=>{
    const epoch=generation.current,id=++recordRequest.current,current=()=>epoch===generation.current&&id===recordRequest.current;
    setRecordBusy(true);setRecordError("");
    try {
      const result=parseRecords(await api("/api/independent-time?"+new URLSearchParams({section:collection,...(cursor?{cursor}:{})})),collection);
      if(!result)throw Error("Invalid record response.");
      if(current())setRecords(result);
    } catch(error){
      if(!current())return;
      setRecords(null);const code=(error as {status?:number})?.status;
      if(code===401||code===403)clearPrivateState();
      setRecordError(error instanceof Error?error.message:"Record access unavailable.");
    }finally{if(current())setRecordBusy(false);}
  },[clearPrivateState]);
  useEffect(()=>{
    let active=true;
    let timer:number|undefined;
    const scheduleRefresh=()=>{if(timer!==undefined)window.clearTimeout(timer);timer=window.setTimeout(()=>{if(active)void refresh();},0);};
    const listener=(event:Event)=>{
      clearPrivateState();
      if((event as CustomEvent<{guestReset?:boolean}>).detail?.guestReset){setStatus("Verified owner session required.");return;}
      scheduleRefresh();
    };
    void refresh();
    window.addEventListener("katie-owner-session-changed",listener);
    const client=browserOwnerAuth();
    const subscription=client?.auth.onAuthStateChange((event,session)=>{
      // Do not await or call Auth again inside Supabase's locked callback.
      // Clear immediately on sign-out, and re-read only on a deferred task.
      if(event==="SIGNED_OUT"||event==="SIGNED_IN"||event==="USER_UPDATED"){
        clearPrivateState();
        if(session)scheduleRefresh();else setStatus("Verified owner session required.");
      }
    }).data.subscription;
    return()=>{active=false;if(timer!==undefined)window.clearTimeout(timer);invalidateGeneration();window.removeEventListener("katie-owner-session-changed",listener);subscription?.unsubscribe();};
  },[refresh,clearPrivateState,invalidateGeneration]);
  const trial=snapshot?.trial??null;
  useEffect(()=>{
    ++recordRequest.current;setRecords(null);setLeft(null);setRight(null);setRollback("");setRecordBusy(false);
    if(trial?.id&&!stale)void readRecords(section);
  },[trial?.id,trial?.revision,section,stale,readRecords]);
  async function submit(input:OwnerCommand){
    const emergency=input.action==="emergency_stop";
    if(stopping||(!emergency&&(busy||stale||unknown)))return;
    if(input.action==="activate_trial"&&(!activationEnabled||trial?.budgetDebitedMicrousd===undefined||trial?.invoicePendingCount===undefined)){setStatus("Trial activation is locked pending verified release and accounting.");return;}
    if(!emergency&&!mutationsEnabled){setStatus("Owner changes are locked during read-only commissioning.");return;}
    const command=parseCommand(input);
    if(!command){setStatus("Invalid configuration, command, schedule, personality, or limits. Check all required fields.");return;}
    const epoch=generation.current,id=++commandRequest.current,current=()=>epoch===generation.current&&id===commandRequest.current;
    if(emergency)setStopping(true);
    setBusy(true);setStatus("Submitting owner command…");
    try {
      const receipt=parseReceipt(await api("/api/independent-time",{method:"POST",body:JSON.stringify(command)}),command);
      if(!receipt)throw Error("Unconfirmed command receipt.");
      if(!current())return;
      setStatus("Authenticated command receipt received; checking resulting state.");
      await refresh();
    } catch(error) {
      if(!current())return;
      const code=(error as {status?:number})?.status;
      if(code===401||code===403)clearPrivateState();
      setStatus(code===409?"Revision changed; refresh control state.":code===401||code===403||code===400||code===422?"Command was rejected. Refresh or reauthenticate.":"Command outcome is unconfirmed. Do not resubmit until the current state is verified.");
      setUnknown(!code||code>=500);setStale(true);
    } finally {if(current()){setBusy(false);setStopping(false);}}
  }
  function operate(action:"pause"|"resume"|"emergency_stop"|"terminate"){
    if(!trial) return;
    void submit({action,commandId:crypto.randomUUID(),trialId:trial.id,expectedRevision:trial.revision,reason:action==="emergency_stop"?"Owner emergency stop":reason.trim()});
  }
  const blocked=busy||unknown||stale;
  const activationAccountingReady=trial?.budgetDebitedMicrousd!==undefined&&trial?.invoicePendingCount!==undefined;
  return <div className="space-y-6">
    <SelfToolsOwnerSession recoverySignInRequired/>
    <div className="flex flex-wrap items-center gap-3">
      <button className={control} disabled={busy} onClick={()=>void refresh()}>Refresh verified status</button>
      {snapshot&&<span className="text-xs text-zinc-500">{stale?"Last verified, stale:":"Last verified:"} {stamp(snapshot.observedAt)}</span>}
    </div>
    {!mutationsEnabled&&snapshot&&<p role="status" className="rounded-lg border border-amber-400/25 p-3 text-sm text-amber-100">Read-only commissioning. Trial changes and activation are locked pending release acceptance.</p>}
    {status&&<p role="status" className="rounded-lg border border-amber-400/25 p-3 text-sm text-amber-100">{status}</p>}
    {snapshot&&!trial&&!mutationsEnabled&&<p className="rounded-lg border border-white/15 p-5 text-sm text-zinc-300">The verified control plane reports no current trial. No trial has been activated.</p>}
    {mutationsEnabled&&!!snapshot&&(!trial||["terminated","expired","stopped"].includes(trial.state))&&!stale&&<section className="rounded-xl border border-white/15 p-5 space-y-4"><h2 className="text-lg font-medium">Configure an inactive trial</h2><DraftForm onCreate={value=>void submit(value)} busy={blocked}/></section>}
    {trial&&<>
      <section className="space-y-5 rounded-xl border border-white/15 p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-lg font-medium">Trial: {trial.state}</h2>
          {["active","paused","stopping"].includes(trial.state)&&<button className="rounded-lg border border-red-500 bg-red-900 px-4 py-3 font-semibold text-white disabled:opacity-40" disabled={stopping} onClick={()=>operate("emergency_stop")}>Emergency stop</button>}
        </div>
        <dl className="grid grid-cols-2 gap-3 lg:grid-cols-3">
          {[
            ...(trial.actualSpendOnly ? [
              ["Confirmed charges",money(trial.postedMicrousd)],
              ["Charges with unknown amounts",String(trial.unknownChargeCount)],
              ["Sandbox invoices pending",String(trial.invoicePendingCount)]
            ] : [
              ["Configured budget",money(trial.config.budgetMicrousd)],["Owner-approved budget",trial.approvedBudgetMicrousd===null?"Not authorized":money(trial.approvedBudgetMicrousd)],
              ["Posted charges (actual receipts)",money(trial.postedMicrousd)],["Reserved",money(trial.reservedMicrousd)],["Unresolved",money(trial.unresolvedMicrousd)],
              ["Conservative sandbox debit",trial.budgetDebitedMicrousd===undefined?"Not available":money(trial.budgetDebitedMicrousd)],
              ["Sandbox invoices pending",trial.invoicePendingCount===undefined?"Not available":String(trial.invoicePendingCount)],
              ["Remaining",activationAccountingReady?money(trial.remainingMicrousd):"Not available (legacy accounting)"],
            ]),
            ["Starts",stamp(trial.config.startsAt)],["Expires",stamp(trial.config.expiresAt)],
            ...(trial.actualSpendOnly
              ? [["Recurring sessions",String(trial.config.scheduledAt.length+trial.supplementalScheduledAt.length-4)],["Past one-time sessions","4"]]
              : [["Scheduled sessions",String(trial.config.scheduledAt.length)+" of "+trial.config.maxScheduledSessions],["Per-session ceiling",money(trial.config.sessionBudgetMicrousd)]]),
            ["Session duration",trial.config.maxDurationSeconds+" sec"],["Trial tokens",String(trial.config.maxTrialTokens)],["Session tokens",String(trial.config.maxSessionTokens)],
            ["Tool calls/session",String(trial.config.maxSessionToolCalls)],["Artifact storage ceiling",trial.config.maxArtifactBytes+" bytes"],
            ["Restored context ceiling",trial.config.maxContextBytes+" bytes"],["Maximum execution step",trial.config.maxStepSeconds+" sec"],
            ["Active session",trial.activeSessionId??"None"],["Personality version",trial.activePersonalityVersionId??"Not available"]
          ].map(([name,value])=><div key={name} className="min-w-0"><dt className="text-xs text-zinc-500">{name}</dt><dd className="mt-1 text-sm break-all">{value}</dd></div>)}
        </dl>
        {isIncorrectRescheduleDraft(trial)&&<div className="rounded-lg border border-amber-400/25 p-4 space-y-3">
          <p className="text-sm">This inactive draft has the previous schedule. Terminate it to preserve its history, then load the new approved setup file. Nothing will activate automatically.</p>
          {mutationsEnabled&&<button type="button" className={control} disabled={blocked||!canTerminateIncorrectRescheduleDraft(trial)} onClick={()=>void submit({action:"terminate",commandId:crypto.randomUUID(),trialId:trial.id,expectedRevision:trial.revision,reason:"Replace incorrectly dated inactive draft"})}>Terminate incorrect draft</button>}
        </div>}
        {trial.state==="draft"&&!isIncorrectRescheduleDraft(trial)&&!activationEnabled&&<p role="status" className="rounded-lg border border-amber-400/25 p-3 text-sm text-amber-100">Trial activation remains locked pending independent release acceptance. Draft configuration does not authorize execution.</p>}
        {trial.state==="draft"&&!isIncorrectRescheduleDraft(trial)&&activationEnabled&&<div className="rounded-lg border border-white/10 p-4 space-y-3">
          <p className="text-sm">Activation authorizes the exact verified configuration and aggregate ceiling of {money(trial.config.budgetMicrousd)}. No approval is implied by creating or viewing a draft. Conservative sandbox debits reduce the budget at the authorized bound, not at an assumed invoice amount.</p>
          <p className="text-xs text-zinc-400 break-all">Configuration SHA-256: {trial.configSha256}</p>
          {!activationAccountingReady&&<p role="alert" className="text-sm text-red-300">Activation unavailable: the current accounting snapshot does not verify conservative budget debits.</p>}
          <label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={approval} onChange={e=>setApproval(e.target.checked)} disabled={blocked||!activationAccountingReady}/>I explicitly approve this exact trial budget and schedule.</label>
          <button type="button" className={control} disabled={blocked||!activationAccountingReady||!approval} onClick={()=>void submit({action:"activate_trial",commandId:crypto.randomUUID(),trialId:trial.id,expectedRevision:trial.revision,approvedBudgetMicrousd:trial.config.budgetMicrousd,configSha256:trial.configSha256,authorization:"APPROVE TRIAL"})}>Authorize and activate</button>
        </div>}
        {mutationsEnabled&&<><label className={label}>Owner operational reason<input className={field} value={reason} onChange={e=>setReason(e.target.value)} maxLength={1000}/></label>
        <div className="flex flex-wrap gap-3">
          {trial.state==="active"&&<button className={control} disabled={blocked||!reason.trim()} onClick={()=>operate("pause")}>Pause</button>}
          {trial.state==="paused"&&<button className={control} disabled={blocked||!reason.trim()} onClick={()=>operate("resume")}>Resume</button>}
          {["draft","active","paused"].includes(trial.state)&&<button className={control} disabled={blocked||!reason.trim()} onClick={()=>operate("terminate")}>Terminate trial</button>}
        </div></>}
      </section>
      <section className="rounded-xl border border-white/15 p-5 space-y-3">
        {trial.actualSpendOnly ? <>
          <h2 className="text-lg font-medium">Daily schedule</h2>
          <p className="text-sm text-zinc-400">Optional one-hour sessions at 2 PM and 7 PM Central each day, starting December 23.</p>
          <label className={label}>Daily start times (UTC)<textarea className={field} rows={6} readOnly value={[...trial.config.scheduledAt,...trial.supplementalScheduledAt.slice(4)].sort().join("\n")}/></label>
          <details className="text-sm text-zinc-400">
            <summary>Past one-time sessions (UTC)</summary>
            <ul>{trial.supplementalScheduledAt.slice(0,4).map(time=><li key={time}>{time}</li>)}</ul>
          </details>
        </> : <>
          <h2 className="text-lg font-medium">Scheduled sessions</h2><p className="text-sm text-zinc-400">Existing draft slots are retained for audit; add future slots before activation. Changing an approved schedule requires renewed authorization.</p>
          <label className={label}>UTC timestamps<textarea className={field} rows={6} value={schedule} onChange={e=>setSchedule(e.target.value)} readOnly={!mutationsEnabled} disabled={blocked||trial.state!=="draft"}/></label>
          {mutationsEnabled&&<button className={control} disabled={blocked||trial.state!=="draft"} onClick={()=>void submit({action:"schedule",commandId:crypto.randomUUID(),trialId:trial.id,expectedRevision:trial.revision,scheduledAt:scheduleValues(schedule)})}>Apply schedule</button>}
        </>}
      </section>
      <section className="space-y-4">
        <h2 className="text-lg font-medium">Trial records</h2>
        <div className="flex flex-wrap gap-2" aria-label="Record collections">
          {RECORD_SECTIONS.map(s=><button key={s} className={control} aria-pressed={s===section} onClick={()=>setSection(s)}>{sections[s]}</button>)}
        </div>
        <div className="flex flex-wrap gap-3"><button className={control} disabled={recordBusy||stale} onClick={()=>void readRecords(section)}>Latest records</button>{records?.nextCursor&&<button className={control} disabled={recordBusy||stale} onClick={()=>void readRecords(section,records.nextCursor!)}>Next page</button>}</div>
        {recordError&&<p role="alert" className="text-sm text-red-300">{recordError}</p>}
        {recordBusy&&<p role="status" className="text-sm text-zinc-400">Reading control-plane records…</p>}
        {records&&!records.entries.length&&<p className="text-sm text-zinc-500">No records returned by the control plane.</p>}
        {records?.entries.map(entry=><div key={entry.id} className="space-y-2">
            <RecordText entry={entry}/>
            {section==="personalities"&&<div className="flex flex-wrap gap-2">
              <button className={control} onClick={()=>setLeft(entry)}>Compare left</button>
              <button className={control} onClick={()=>setRight(entry)}>Compare right</button>
              {mutationsEnabled&&<button className={control} onClick={()=>setRollback(entry.id)}>Select rollback target</button>}
            </div>}
        </div>)}
        {section==="personalities"&&(left||right)&&<div className="grid gap-4 md:grid-cols-2">{[left,right].map((entry,index)=>entry?<RecordText key={index} entry={entry}/>:<p key={index} className="text-sm text-zinc-500">Select a version.</p>)}</div>}
        {mutationsEnabled&&section==="personalities"&&rollback&&<div className="space-y-2 rounded border border-white/15 p-4"><p className="text-sm break-all">Requested rollback version: {rollback}</p>
          <label className={label}>Rollback reason<input className={field} value={reason} onChange={e=>setReason(e.target.value)}/></label>
          <button className={control} disabled={blocked||!reason.trim()} onClick={()=>void submit({action:"rollback_personality",commandId:crypto.randomUUID(),trialId:trial.id,expectedRevision:trial.revision,versionId:rollback,reason:reason.trim()})}>Rollback after independent validation</button>
        </div>}
      </section>
    </>}
  </div>;
}
