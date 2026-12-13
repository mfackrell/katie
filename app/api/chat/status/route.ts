import { getChatById } from "@/lib/data/persistence-store";
import { authenticateStandalonePrincipal, authorizeStandaloneCaller } from "@/lib/standalone-accounting/auth";
import { managedActor } from "@/lib/agents/store";
import { getSupabaseAdminClient } from "@/lib/data/supabase/admin";
import { agentConfigSchema } from "@/lib/agents/policy";
import { NextRequest, NextResponse } from "next/server";
import { getChatRequest } from "@/lib/chat/request-idempotency";
import { classifyPausedChatWorkflow, isPausedRoutingTimeout, verifiedLateRoutingRecoveryReady } from "@/lib/chat/paused-workflow-recovery";
import { createStandaloneLedger } from "@/lib/standalone-accounting/ledger";

export async function GET(request: NextRequest) {
  const requestId = request.nextUrl.searchParams.get("requestId")?.trim() ?? "";
  const chatId = request.nextUrl.searchParams.get("chatId")?.trim() ?? "";

  if (!requestId || !chatId) {
    return NextResponse.json(
      { error: "requestId and chatId are required." },
      { status: 400 },
    );
  }

  let authorizedOwnerId:string;
  let chat: Awaited<ReturnType<typeof getChatById>>;
  try{
    const principal=await authenticateStandalonePrincipal(request);
    chat=await getChatById(chatId);
    if(!chat)return NextResponse.json({error:"Conversation not found."},{status:404});
    authorizedOwnerId=principal.id;
    if(principal.isAnonymous || principal.id!==process.env.KATIE_OWNER_AUTH_USER_ID)
      authorizedOwnerId=await authorizeStandaloneCaller(request,chat.actorId,chatId);
  }catch{return NextResponse.json({error:"Conversation access denied."},{status:403});}
  const savedWorkflow=async(actorId:string)=>{
    const {data,error}=await getSupabaseAdminClient().rpc<{
      status:string;expired_unresolved?:boolean;error:string|null;updated_at:string;actor_id:string;chat_id:string;owner_id:string
    }|null>('standalone_workflow_summary',{p_owner:authorizedOwnerId,p_request:requestId});
    if(error)throw new Error('Saved request status unavailable.');
    // Owner/request alone is not permission to disclose another chat's state.
    if(data&&(data.chat_id!==chatId||data.actor_id!==actorId||data.owner_id!==authorizedOwnerId))
      throw new Error('Saved request context mismatch.');
    return data;
  };
  const record = await getChatRequest(requestId);
  if (!record || record.chatId !== chatId || chat?.actorId !== record.actorId) {
    // Image observation happens BEFORE chat_requests is claimed. A saved
    // RunPod job can legitimately be running for several minutes here.
    // Report the durable workflow rather than falsely saying no POST arrived.
    if (chat && !record) {
      let workflow:Awaited<ReturnType<typeof savedWorkflow>>;
      try{ workflow=await savedWorkflow(chat.actorId); }
      catch{return NextResponse.json({error:'Saved request status unavailable.'},{status:503});}
      if(workflow){
        const waitingForRunpod=workflow.status==='paused'&&
          Boolean(workflow.error?.includes('standalone_runpod_in_progress'));
        if(['pending','running'].includes(workflow.status)||waitingForRunpod)
          return NextResponse.json({requestId,chatId,status:'processing',
            waitingForRunpod,assistantMessageId:null,updatedAt:workflow.updated_at},
            {headers:{'Cache-Control':'no-store'}});
        if(workflow.status==='failed')
          return NextResponse.json({requestId,chatId,status:'failed',
            error:'The saved image-processing request failed. Review the original request in Usage.'},
            {headers:{'Cache-Control':'no-store'}});
      }
    }
    return NextResponse.json(
      { error: "Chat request not found." },
      { status: 404 },
    );
  }

  let isManagedChat = false;
  try {
    const agent = await managedActor(record.actorId);
    isManagedChat = Boolean(agent);
    if (agent) {
      const { data, error } = await getSupabaseAdminClient().from("agent_tasks").select("agent_id,actor_id,snapshot").eq("chat_id", chatId).maybeSingle<{ agent_id: string; actor_id: string; snapshot: unknown }>();
      if (error || !data || data.agent_id !== agent.id || data.actor_id !== record.actorId) throw new Error("Task association invalid");
      agentConfigSchema.parse(data.snapshot);
    }
  } catch { return NextResponse.json({ error: "Task status unavailable" }, { status: 503 }); }
  // All recovery decisions in this poll must see one owner-bound snapshot.
  // A read failure never establishes completion or authorizes a transmission.
  let saved:Awaited<ReturnType<typeof savedWorkflow>>|null=null;
  if (!isManagedChat) {
    try { saved=await savedWorkflow(record.actorId); }
    catch { return NextResponse.json({error:'Saved request status unavailable.'},{status:503,headers:{'Cache-Control':'no-store'}}); }
  }
  if (record.status==='processing' && !record.assistantMessageId && saved?.expired_unresolved) {
    return NextResponse.json({requestId,chatId,status:'paused',workflowStatus:saved.status,
      assistantMessageId:null,updatedAt:saved.updated_at,
      error:'The request stopped before a provider receipt was saved. The charge is unresolved. Check Status / Usage before continuing. Do not resend this request.'},
      {headers:{'Cache-Control':'no-store'}});
  }
  // A timed-out, already-billed routing helper may finish just after the
  // workflow pauses. Report ONLY verified owner/chat-bound, settled original
  // checkpoints as ready for exact saved-request replay; no new provider call
  // is made by this read-only status endpoint.
  if (!isManagedChat && (record.status === "failed" || record.status === "processing")) {
    if (isPausedRoutingTimeout(saved)) {
      let routingRecoveryReady=false;
      try {
        const ledger=createStandaloneLedger();
        routingRecoveryReady=await verifiedLateRoutingRecoveryReady(
          {ownerId:authorizedOwnerId,actorId:record.actorId,chatId,requestId},
          (ordinal)=>ledger.lookupAttempt(authorizedOwnerId,requestId,`control_plane_routing-rerank:${ordinal}`),
        );
      } catch { /* Missing or conflicting provider evidence is not retry authority. */ }
      return NextResponse.json({
        requestId,chatId,status:record.status,workflowStatus:"paused",
        assistantMessageId:record.assistantMessageId??null,
        routingRecoveryReady,
        error:record.errorMessage??"The original routing provider attempt is saved for recovery.",
        updatedAt:saved?.updated_at??record.updatedAt,
      }, {headers:{"Cache-Control":"no-store, no-cache, must-revalidate"}});
    }
  }
  // A chat_requests receipt can remain 'processing' after the durable
  // standalone workflow has paused on an uncertain provider outcome.
  // The workflow is authoritative for recovery; never poll it as live work.
  // This is status-only: no provider retry, spending approval or state update.
  if (record.status === "processing") {
    if (saved) {
      const recovery = classifyPausedChatWorkflow(record.status, saved);
      if (recovery) {
        return NextResponse.json({
          requestId, chatId, ...recovery,
          assistantMessageId: null,
          updatedAt: saved.updated_at,
        }, { headers: { "Cache-Control": "no-store, no-cache, must-revalidate" } });
      }
    }
  }
  // Status polling is read-only. Expose the authorized durable workflow state
  // so a client that lost its NDJSON stream can distinguish an answer saved
  // from an entire request that has finished memory/accounting settlement.
  const workflowStatus=saved?.status??null;
  return NextResponse.json(
    {
      requestId: record.requestId,
      chatId: record.chatId,
      workflowStatus,
      status: record.status,
      assistantMessageId: record.assistantMessageId ?? null,
      assistantModel: record.assistantModel ?? null,
      error: record.errorMessage ?? null,
      updatedAt: record.updatedAt,
      completedAt: record.completedAt ?? null,
    },
    {
      headers: {
        "Cache-Control": "no-store, no-cache, must-revalidate",
      },
    },
  );
}
