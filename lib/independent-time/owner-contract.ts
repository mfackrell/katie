/** Owner-to-control-plane contract v1. It contains no production actor/chat IDs,
 * memory, authentication tokens, credentials, or business context. */
export const RECORD_SECTIONS = ["sessions", "journal", "threads", "personalities", "evidence", "tools", "summaries", "ledger", "attention", "security", "artifacts"] as const;
export type RecordSection = typeof RECORD_SECTIONS[number];

export type TrialConfig = {
  startsAt: string; expiresAt: string; scheduledAt: string[];
  budgetMicrousd: number; sessionBudgetMicrousd: number;
  maxDurationSeconds: number; maxScheduledSessions: number; maxTrialTokens: number; maxSessionTokens: number; maxSessionToolCalls: number;
  maxArtifactBytes: number; maxContextBytes: number; maxStepSeconds: number;
};
export type TrialState = "draft" | "active" | "paused" | "stopping" | "stopped" | "terminated" | "expired";
type BaseCommand = { commandId: string };
export type OwnerCommand = BaseCommand & (
  { action: "configure_trial"; config: TrialConfig; charter: string; personality: string; selfAuthoredEvidenceRef: string } |
  { action: "activate_trial"; trialId: string; expectedRevision: string; approvedBudgetMicrousd: number; configSha256: string; authorization: "APPROVE TRIAL" } |
  { action: "schedule"; trialId: string; expectedRevision: string; scheduledAt: string[] } |
  { action: "pause" | "resume" | "emergency_stop" | "terminate"; trialId: string; expectedRevision: string; reason: string } |
  { action: "rollback_personality"; trialId: string; expectedRevision: string; versionId: string; reason: string }
);
export type Snapshot = {
  version: 1; observedAt: string;
  trial: null | { id: string; state: TrialState; revision: string; configSha256: string; config: TrialConfig;
    approvedBudgetMicrousd: number | null; postedMicrousd: number; reservedMicrousd: number;
    unresolvedMicrousd: number; budgetDebitedMicrousd?: number; invoicePendingCount?: number; remainingMicrousd: number; activeSessionId: string | null;
    activePersonalityVersionId: string | null; } & (
      { actualSpendOnly?: never } |
      { actualSpendOnly: true; unknownChargeCount: number; supplementalScheduledAt: string[] }
    );
};
export type RecordEntry = { id: string; observedAt: string; title: string; status?: string; detail?: string; content?: string; };
export type RecordsPage = { version: 1; section: RecordSection; entries: RecordEntry[]; nextCursor: string | null };
export type CommandReceipt = { version: 1; commandId: string; accepted: true; observedAt: string; trialId: string; revision: string };
type R = Record<string, unknown>;
const obj = (value: unknown): value is R => !!value && typeof value === "object" && !Array.isArray(value);
const exact = (value: R, keys: string[]) => Object.keys(value).every(k => keys.includes(k)) && keys.every(k => k in value);
const bounded = (value: unknown, max: number, min = 1): value is string => typeof value === "string" && value.length >= min && value.length <= max;
const id = (value: unknown): value is string => typeof value === "string" && /^[0-9a-zA-Z._:-]{1,128}$/.test(value);
const uuid = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
const integer = (value: unknown, min: number, max = Number.MAX_SAFE_INTEGER): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max;
const instant = (value: unknown): value is string => typeof value === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value) && Number.isFinite(Date.parse(value)) && Date.parse(value) >= Date.UTC(2020,0,1) && Date.parse(value) <= Date.UTC(2100,0,1) && new Date(value).toISOString() === (value.length===20 ? value.slice(0,-1)+".000Z" : value);
const sha256 = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
const states = ["draft", "active", "paused", "stopping", "stopped", "terminated", "expired"];
function validSchedule(value: unknown): value is string[] {
  return Array.isArray(value) && value.length <= 12 && value.every(instant) &&
    new Set(value.map(v => Date.parse(v))).size === value.length &&
    value.every((v, i) => i === 0 || Date.parse(v) > Date.parse(value[i - 1]));
}
export function validConfig(v: unknown): v is TrialConfig {
  return validConfigForStep(v,55);
}
function validConfigForStep(v: unknown, stepCeiling: 55 | 300): v is TrialConfig {
  if (!obj(v) || !exact(v, ["startsAt","expiresAt","scheduledAt","budgetMicrousd","sessionBudgetMicrousd","maxDurationSeconds","maxScheduledSessions","maxTrialTokens","maxSessionTokens","maxSessionToolCalls","maxArtifactBytes","maxContextBytes","maxStepSeconds"])) return false;
  if (!instant(v.startsAt) || !instant(v.expiresAt) || !validSchedule(v.scheduledAt) || v.scheduledAt.length < 1) return false;
  const start = Date.parse(v.startsAt), end = Date.parse(v.expiresAt);
  if (!(end > start && end - start <= 28 * 86400000)) return false;
  if (!integer(v.budgetMicrousd, 1,100000000) || !integer(v.sessionBudgetMicrousd, 1, v.budgetMicrousd) ||
      !integer(v.maxDurationSeconds, 1, 3600) || !integer(v.maxScheduledSessions,1,12) || v.scheduledAt.length > v.maxScheduledSessions ||
      !integer(v.maxTrialTokens,1,1000000000) || !integer(v.maxSessionTokens, 1,v.maxTrialTokens) || !integer(v.maxSessionToolCalls, 1,250) ||
      !integer(v.maxArtifactBytes, 1,50000000) || !integer(v.maxContextBytes,8192,262144) || !integer(v.maxStepSeconds,1,Math.min(stepCeiling,v.maxDurationSeconds))) return false;
  const durationMillis = v.maxDurationSeconds * 1000;
  const buckets = [0,0,0,0];
  for(const time of v.scheduledAt){ const week=Math.floor((Date.parse(time)-start)/(7*86400000)); if(week<0 || week>3 || ++buckets[week]>3) return false; }
  return v.scheduledAt.every((s, i, a) => Date.parse(s) >= start && Date.parse(s) + durationMillis <= end &&
    (i === 0 || Date.parse(s) >= Date.parse(a[i - 1]) + durationMillis));
}
function validExactUtf8Text(text:unknown,maxBytes:number):text is string {
  return bounded(text,maxBytes) && text.trim().length>0 && new TextEncoder().encode(text).byteLength<=maxBytes &&
    !/[\u0000-\u0008\u000b-\u001f\u007f]/.test(text) &&
    !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(text);
}
function validPersonality(text: unknown): text is string {
  if (!validExactUtf8Text(text,12000)) return false;
  // Production accepts the exact original Katie-authored Markdown v1 only.
  // The receiver independently verifies the raw bytes and evidence before
  // draft registration. Legacy structured fixtures are not owner inputs.
  const header="# Katie, sandbox personality layer, v1\n";
  return text.startsWith(header) && text.endsWith("\n") && !!text.slice(header.length).trim() &&
    new TextEncoder().encode(JSON.stringify({markdown:text})).byteLength<=11999;
}
// Offline owner setup import: no action, command identifier, credential or network
// capability is accepted. Only the exact independently approved setup is imported.
export type DraftSetup = {version: 1; config: TrialConfig; charter: string; personality: string; selfAuthoredEvidenceRef: string};
export function parseDraftSetup(raw: string): DraftSetup | null {
  if (typeof raw !== "string" || raw.length > 65536 || new TextEncoder().encode(raw).byteLength > 65536) return null;
  let v: unknown;
  try{v=JSON.parse(raw);}catch{return null;}
  if (!obj(v) || !exact(v,["version","config","charter","personality","selfAuthoredEvidenceRef"]) || v.version !== 1 || !validConfig(v.config) ||
      !validExactUtf8Text(v.charter,24000) || !validPersonality(v.personality) || !bounded(v.selfAuthoredEvidenceRef,512)) return null;
  return v as unknown as DraftSetup;
}
async function textDigest(text: string): Promise<string> {
  const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,"0")).join("");
}
export async function isApprovedDraftConfig(c: unknown): Promise<boolean> {
  if(!validConfig(c))return false;
  const canonicalConfig=JSON.stringify(Object.fromEntries(Object.keys(c).sort().map(k=>[k,c[k as keyof TrialConfig]])));
  const configHash=await textDigest(canonicalConfig);
  // The prior December 28 schedule was superseded by the owner-approved
  // December 22 schedule. Original charter/personality are still pinned below.
  return configHash==="ed67de1b3715a152cc42a5650c6d704c392038631f4bbce27a9bae2747c2673b";
}
export async function parseApprovedDraftSetup(raw: string): Promise<DraftSetup | null> {
  const setup=parseDraftSetup(raw);
  if(!setup || setup.selfAuthoredEvidenceRef!=="katie-independent-time-bootstrap:e3ec132c-c944-55a7-a0a0-a4ca8950cdaa")return null;
  const [configApproved,charterHash,personalityHash]=await Promise.all([isApprovedDraftConfig(setup.config),textDigest(setup.charter),textDigest(setup.personality)]);
  return configApproved &&
    charterHash==="c710f5454d82cdc3253689513f310a708cb106e5f654158160441b21e52e8ced" &&
    personalityHash==="18ed94f193d4fa581785dc48305fcda578f63534eed887a1be75e92881d767b3" ? setup:null;
}
// UI affordance only: the signed terminate command remains subject to the
// existing receiver's current-trial, revision, and owner authorization checks.
export function isIncorrectRescheduleDraft(trial: Snapshot["trial"]): boolean {
  return !!trial && trial.id==="f72feca1-4c08-45bf-8303-1e4b65909126" && trial.state==="draft";
}
export function canTerminateIncorrectRescheduleDraft(trial: Snapshot["trial"]): boolean {
  return !!trial && isIncorrectRescheduleDraft(trial) && trial.configSha256==="ccc054b56831e98c6233354b118ee22ddf550c86ac4aeebb1e518178cc8c7823" &&
    trial.activePersonalityVersionId==="53c189f5-0437-4246-9344-e6d79728baf4" && trial.approvedBudgetMicrousd===null && trial.activeSessionId===null &&
    trial.postedMicrousd===0 && trial.reservedMicrousd===0 && trial.unresolvedMicrousd===0 && trial.budgetDebitedMicrousd===0 && trial.invoicePendingCount===0;
}
// A complete form fill, not a command. Integer micros become exact USD text;
// source Markdown strings (including the final LF) remain unchanged.
export function draftSetupFields(setup: DraftSetup): Record<string,string> {
  const c=setup.config;
  const usd=(micros:number)=>String(Math.floor(micros/1000000))+"."+String(micros%1000000).padStart(6,"0");
  return {startsAt:c.startsAt,expiresAt:c.expiresAt,budget:usd(c.budgetMicrousd),sessionBudget:usd(c.sessionBudgetMicrousd),
    duration:String(c.maxDurationSeconds),maxSessions:String(c.maxScheduledSessions),trialTokens:String(c.maxTrialTokens),tokens:String(c.maxSessionTokens),
    calls:String(c.maxSessionToolCalls),bytes:String(c.maxArtifactBytes),contextBytes:String(c.maxContextBytes),stepSeconds:String(c.maxStepSeconds),
    schedule:c.scheduledAt.join("\n"),charter:setup.charter,personality:setup.personality,provenance:setup.selfAuthoredEvidenceRef};
}
export function parseCommand(v: unknown): OwnerCommand | null {
  if (!obj(v) || !uuid(v.commandId) || typeof v.action !== "string") return null;
  if (v.action === "configure_trial") return exact(v,["commandId","action","config","charter","personality","selfAuthoredEvidenceRef"]) &&
    validConfig(v.config) && validExactUtf8Text(v.charter,24000) && validPersonality(v.personality) &&
    bounded(v.selfAuthoredEvidenceRef,512) ? v as unknown as OwnerCommand : null;
  if (!uuid(v.trialId) || !id(v.expectedRevision)) return null;
  if (v.action === "activate_trial") return exact(v,["commandId","action","trialId","expectedRevision","approvedBudgetMicrousd","configSha256","authorization"]) &&
    sha256(v.configSha256) && integer(v.approvedBudgetMicrousd,1) && v.authorization === "APPROVE TRIAL" ? v as unknown as OwnerCommand : null;
  if (v.action === "schedule") return exact(v,["commandId","action","trialId","expectedRevision","scheduledAt"]) &&
    validSchedule(v.scheduledAt) ? v as unknown as OwnerCommand : null;
  if (v.action === "rollback_personality") return exact(v,["commandId","action","trialId","expectedRevision","versionId","reason"]) &&
    uuid(v.versionId) && bounded(v.reason,1000) ? v as unknown as OwnerCommand : null;
  if (["pause","resume","emergency_stop","terminate"].includes(v.action)) return exact(v,["commandId","action","trialId","expectedRevision","reason"]) &&
    bounded(v.reason,1000) ? v as unknown as OwnerCommand : null;
  return null;
}
export function parseSnapshot(v: unknown): Snapshot | null {
  if (!obj(v) || !exact(v,["version","observedAt","trial"]) || v.version !== 1 || !instant(v.observedAt)) return null;
  if (v.trial === null) return v as unknown as Snapshot;
  const t = v.trial;
  if (!obj(t)) return null;
  const baseKeys=["id","state","revision","configSha256","config","approvedBudgetMicrousd","postedMicrousd","reservedMicrousd","unresolvedMicrousd","remainingMicrousd","activeSessionId","activePersonalityVersionId"];
  const actualOnly=t.actualSpendOnly===true;
  if(actualOnly)baseKeys.push("actualSpendOnly","unknownChargeCount","supplementalScheduledAt");
  const debitPresent=Object.hasOwn(t,"budgetDebitedMicrousd"),countPresent=Object.hasOwn(t,"invoicePendingCount");
  if (debitPresent!==countPresent || !exact(t,debitPresent?[...baseKeys,"budgetDebitedMicrousd","invoicePendingCount"]:baseKeys) ||
      !uuid(t.id) || typeof t.state !== "string" || !states.includes(t.state) || !id(t.revision) || !sha256(t.configSha256) || !validConfigForStep(t.config,t.state === "draft" ? 55 : 300)) return null;
  if (!(t.approvedBudgetMicrousd === null || integer(t.approvedBudgetMicrousd,1,t.config.budgetMicrousd))) return null;
  if (!integer(t.postedMicrousd,0) || !integer(t.reservedMicrousd,0) || !integer(t.unresolvedMicrousd,0) || !integer(t.remainingMicrousd,0) ||
      !(t.activeSessionId === null || uuid(t.activeSessionId)) || !(t.activePersonalityVersionId === null || uuid(t.activePersonalityVersionId))) return null;
  if(actualOnly){
    const slots=t.supplementalScheduledAt;
    if(t.id!=="0c72c356-c70d-4aad-af16-48d6a1399f08"||t.state==="draft"||!debitPresent||
       !integer(t.unknownChargeCount,0)||!integer(t.invoicePendingCount,0,t.unknownChargeCount)||
       t.reservedMicrousd!==0||t.unresolvedMicrousd!==0||t.budgetDebitedMicrousd!==0||t.remainingMicrousd!==0||
       !Array.isArray(slots)||slots.length!==47||!slots.every(instant)||t.config.scheduledAt.length!==12)return null;
    // Keep the initial 12 authorized weekly slots in their original config.
    // The four completed one-offs precede 16 additional afternoon and 27 evening slots.
    // The first evening was a one-off. Recurring evenings began the next day.
    const first=Date.parse("2026-12-22T20:00:00.000Z");
    const regular=[0,2,4,7,9,11,14,16,18,21,23,25];
    const extras=[Date.parse("2026-12-22T22:00:00.000Z"),Date.parse("2026-12-23T00:35:00.000Z"),Date.parse("2026-12-23T00:45:00.000Z"),Date.parse("2026-12-23T01:00:00.000Z")];
    for(let day=1;day<28;day++){
      const afternoon=first+day*86400000;
      if(!regular.includes(day))extras.push(afternoon);
      extras.push(afternoon+5*3600000);
    }
    if(Date.parse(t.config.startsAt)!==first||Date.parse(t.config.expiresAt)!==first+28*86400000||
       t.config.maxDurationSeconds!==3600||t.config.maxStepSeconds!==300||
       t.config.scheduledAt.some((s,i)=>Date.parse(s)!==first+regular[i]*86400000)||
       slots.some((s,i)=>Date.parse(s)!==extras[i]))return null;
    return v as unknown as Snapshot;
  }
  // New authoritative debit and pending-count values are a strict pair. The
  // old snapshot can be displayed, but only a new pair represents this rail.
  if (debitPresent) {
    if (!integer(t.budgetDebitedMicrousd,0) || !integer(t.invoicePendingCount,0)) return null;
    const balance=[t.postedMicrousd,t.reservedMicrousd,t.unresolvedMicrousd,t.budgetDebitedMicrousd].reduce((remaining,amount)=>Math.max(0,remaining-amount),t.approvedBudgetMicrousd??0);
    if (t.remainingMicrousd!==balance) return null;
  }
  return v as unknown as Snapshot;
}
export function parseSection(value: unknown): RecordSection | null {
  return typeof value === "string" && RECORD_SECTIONS.some(section => section === value) ? value as RecordSection : null;
}
export const validCursor = (value: unknown): value is string => typeof value === "string" && /^[A-Za-z0-9_-]{1,160}$/.test(value);
export function parseRecords(v: unknown, section: RecordSection): RecordsPage | null {
  if (!obj(v) || !exact(v,["version","section","entries","nextCursor"]) || v.version !== 1 || v.section !== section ||
      !Array.isArray(v.entries) || v.entries.length > 50 || !(v.nextCursor === null || validCursor(v.nextCursor))) return null;
  for (const entry of v.entries) {
    if (!obj(entry) || !Object.keys(entry).every(k => ["id","observedAt","title","status","detail","content"].includes(k)) ||
        !id(entry.id) || !instant(entry.observedAt) || !bounded(entry.title,250) ||
        !(entry.status === undefined || bounded(entry.status,100)) || !(entry.detail === undefined || bounded(entry.detail,12000,0)) ||
        !(entry.content === undefined || bounded(entry.content,96000,0))) return null;
  }
  return v as unknown as RecordsPage;
}
export function parseReceipt(v: unknown, command: OwnerCommand): CommandReceipt | null {
  return obj(v) && exact(v,["version","commandId","accepted","observedAt","trialId","revision"]) &&
    v.version === 1 && v.commandId === command.commandId && v.accepted === true && instant(v.observedAt) &&
    uuid(v.trialId) && (!("trialId" in command) || v.trialId === command.trialId) && id(v.revision) ? v as unknown as CommandReceipt : null;
}
/** Exact decimal text -> microusd, no binary money arithmetic. */
export function parseUsd(text: string): number | null {
  if (!/^(?:0|[1-9][0-9]{0,7})(?:\.[0-9]{1,6})?$/.test(text)) return null;
  const [whole, fraction = ""] = text.split(".");
  const amount = Number(whole) * 1000000 + Number(fraction.padEnd(6,"0"));
  return integer(amount,1) ? amount : null;
}
