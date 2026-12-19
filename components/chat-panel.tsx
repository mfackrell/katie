"use client";

import Image from "next/image";
import { RoutingPreferenceControls, useRoutingPreferences } from "@/components/routing-preferences";
import { createPortal } from "react-dom";
import { StructuredResponseView } from "@/components/structured-response-view";
import { chatFailureContent } from "@/lib/chat/request-failure";
import { recoverLateRoutingResponse } from "@/lib/chat/late-routing-recovery";
import EmojiPicker, { EmojiStyle, Theme } from "emoji-picker-react";
import { AssistantMarkdown } from "@/components/assistant-markdown";
import { ProjectUpdateMessage } from "@/components/project-update";
import { ChatComposerInput } from "@/components/chat-composer-input";
import { DeleteConfirmationDialog } from "@/components/delete-confirmation-dialog";
import { SAVED_DOCUMENT_EXPORT_PROMPT } from "@/lib/documents/intent";
import {
  ClipboardEvent,
  FormEvent,
  KeyboardEvent,
  MouseEvent as ReactMouseEvent,
  useEffect,
  useLayoutEffect,
  useMemo,
  memo,
  useCallback,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { cleanPendingAttachments,readPendingAttachments,savePendingAttachments } from "@/lib/ui/pending-attachments";
import { composerImage, prepareComposerImages, assertImageUploadReferences, type ComposerImage } from "@/lib/ui/composer-images";
import { countCurrentAttachments } from "@/lib/uploads/attachment-manifest";
import { useSavedState } from "@/components/saved-workspace-state";
import type { FileReference } from "@/lib/providers/types";
import { acknowledgeVideoUploads, uploadFilesDirect } from "@/lib/uploads/direct-upload-client";
import { expandZipSelection, isSupportedComposerFile, isZipFile } from "@/lib/uploads/expand-zip-selection";
import { supportedExtensionsForError } from "@/lib/uploads/file-type-helpers";
import type { Message } from "@/lib/types/chat";
import { parseStructuredResponse, type StructuredResponse } from "@/lib/chat/structured-response";
import { canSubmitChatRequest } from "@/lib/chat/request-guards";
import {
  applyReasoningEvent,
  createReasoningUiState,
  type ReasoningStreamEvent,
  type ReasoningUiState
} from "@/lib/chat/reasoning-stream";
import { ReasoningExplainerPanel } from "@/components/reasoning-explainer-panel";
import { upsertSavedAssistant } from "@/lib/chat/saved-answer-publication";
import { RememberFaceControl } from "@/components/remember-face-control";
import { MessageReactions } from "@/components/message-reactions";
import { LifecycleOwnerApproval } from "@/components/lifecycle-owner-approval";
import { Task4aContinuationOwnerApproval } from "@/components/task4a-continuation-owner-approval";
import { Task4aSavedSpecificationRecovery } from "@/components/task4a-saved-specification-recovery";
import { Task4aNativeRecoveryApproval } from "@/components/task4a-native-recovery-approval";
import { Task4aFailedDispatchRecoveryApproval } from "@/components/task4a-failed-dispatch-recovery-approval";
import { Task4aPostpaidContinuationApproval } from "@/components/task4a-postpaid-continuation-approval";
import { Task4aBlockedDispatchOwnerApproval } from "@/components/task4a-blocked-dispatch-owner-approval";
import { Task4aSuccessorOwnerApproval } from "@/components/task4a-successor-owner-approval";
import { DirectorRecoveryControl, type DirectorRecoveryOffer } from "@/components/director-recovery-control";
import { ProjectApprovalCard, type ProjectApproval } from "@/components/project-approval-card";
import { ProjectOrganizationApproval } from "@/components/project-organization-approval";
import type { OrganizationApproval } from "@/lib/projects/organization-approval";
import { StandaloneUsage } from "@/components/standalone-usage";
import {DeveloperResourceCard,type RecoveryProposal} from "@/components/developer-resource-card";
import { SelfToolsOwnerSession } from "@/components/self-tools-owner-session";
import { ReviewModeControl } from "@/components/review-mode-control";
import { MemoryCalibration } from "@/components/memory-calibration";
import { ownerSessionBearer } from "@/lib/tools/browser-owner-session";

type ProviderName = "openai" | "google" | "grok" | "anthropic";

type ModelRegistryOption = {
  model_id?: unknown;
  modelId?: unknown;
  id?: unknown;
};

type AvailableModelsPayload = Partial<Record<ProviderName, Array<string | ModelRegistryOption>>>;
type AvailableModels = Partial<Record<ProviderName, string[]>>;

type SelectedOverride = {
  providerName: ProviderName;
  modelId: string;
} | null;

interface ChatPanelProps {
  actorId: string;
  chatId: string;
  managedAgentId?: string;
  activeActorName: string;
  activeChatTitle: string;
  activeRepoId: string;
  repoInjectionEnabled: boolean;
  statusRailOpen?: boolean;
  onOpenSettings?: (section?: "activity") => void;
  workspaceNavigation?: boolean;
  conversationWork?: ReactNode;
  conversationActions?: ReactNode;
  spendingApprovalHostedExternally?: boolean;
  spendingApprovalEnabled?: boolean;
}

type CollaborationParticipantUi = {
  provider: string;
  modelId: string;
};

type CollaborationUiEvent = {
  type:
    | "collaboration_started"
    | "research_evidence_collected"
    | "research_evidence_reused"
    | "research_evidence_collection_failed"
    | "delegation_requested"
    | "helper_selected"
    | "helper_completed"
    | "helper_failed"
    | "helper_retrying"
    | "lead_ready"
    | "lead_failed"
    | "lead_replaced"
    | "collaboration_resumed"
    | "reconciliation_started"
    | "reconciliation_completed"
    | "final_synthesis_started"
    | "collaboration_completed"
    | "limit_reached";
  capability?: string;
  delegationIndex?: number;
  depth?: number;
  requester?: CollaborationParticipantUi;
  helper?: CollaborationParticipantUi;
  taskPreview?: string;
  detail?: string;
  durationMs?: number;
};

type CollaborationActivityItem = {
  id: string;
  type: CollaborationUiEvent["type"];
  message: string;
  tone: "active" | "success" | "warning" | "info";
};

type CollaborationUiMetadata = {
  used: boolean;
  delegationCount: number;
  maxDepthReached: number;
  contributors?: Array<{ provider: string; modelId: string }>;
  durationMs?: number;
};

type ChatMetadataChunk = {
  type: "metadata";
  imageObservation?: string;
  modelId: string;
  provider: string;
  explainer?: SelectionExplainer;
  resetText?: boolean;
  review?: { mode: "always"; status: string; detail?: string };
  collaborationEvent?: CollaborationUiEvent;
  collaboration?: CollaborationUiMetadata;
  providerFailover?: {
    kind?: "error" | "refusal";
    from: { provider: string; modelId: string };
    to: { provider: string; modelId: string };
    reason: string;
  };
  degradedContext?: {
    kind: string;
    repository?: string | null;
    reason: string;
  } | null;
  replayed?: boolean;
  requestId?: string;
};

function reviewStatusMessage(review: NonNullable<ChatMetadataChunk["review"]>): string {
  if (review.status === "in_progress") {
    return review.detail?.trim() || "Katie is independently reviewing the answer…";
  }
  return "Independent review finished. Preparing the response…";
}

const IMAGE_OBSERVATION_STAGES = new Set([
  'Analyzing image with Qwen…', 'Qwen image analysis queued…', 'Qwen image analysis complete',
  'Using saved Qwen observation', 'Analyzing image with Dolphin Venice…',
  'Dolphin Venice image analysis complete', 'Dolphin Venice unavailable; preserving existing image escalation',
  'Using saved Dolphin Venice observation', 'Escalating image analysis for additional detail…',
]);
function appendImageObservationStage(current: string[], stage: string): string[] {
  if (!IMAGE_OBSERVATION_STAGES.has(stage) || current.at(-1) === stage) return current;
  return [...current, stage].slice(-6);
}

function describeProviderFailover(failover: NonNullable<ChatMetadataChunk["providerFailover"]>): string {
  if (failover.kind === "refusal") {
    return `${failover.from.modelId} declined this request. Katie switched to ${failover.to.modelId}.`;
  }
  return `${failover.from.modelId} failed (${failover.reason}). Katie switched to ${failover.to.modelId}.`;
}

function participantLabel(participant?: CollaborationParticipantUi): string {
  return participant?.modelId?.trim() || "another model";
}

function formatDuration(durationMs?: number): string {
  if (typeof durationMs !== "number" || durationMs < 0) {
    return "";
  }
  if (durationMs < 1_000) {
    return ` in ${durationMs} ms`;
  }
  return ` in ${(durationMs / 1_000).toFixed(1)}s`;
}

function userSafeCollaborationDetail(detail?: string): string {
  const normalized = detail?.trim() ?? "";
  if (!normalized) {
    return "";
  }
  if (/empty control response|empty response/i.test(normalized)) {
    return "returned no usable response";
  }
  if (/timed out|timeout/i.test(normalized)) {
    return "timed out";
  }
  if (/no eligible helper|no additional eligible helper/i.test(normalized)) {
    return "no eligible replacement model was available";
  }
  if (/reserved.*final synthesis|time budget/i.test(normalized)) {
    return "Katie is reserving the remaining time for the final answer";
  }
  return "the provider could not complete the delegated task";
}

function collaborationStatusMessage(event: CollaborationUiEvent): string {
  const requester = participantLabel(event.requester);
  const helper = participantLabel(event.helper);
  const capability = event.capability ? ` for ${event.capability}` : "";

  switch (event.type) {
    case "collaboration_started":
      return `${requester} is leading this answer and evaluating where another model can help…`;
    case "research_evidence_collected":
      return `${helper} gathered live source evidence${formatDuration(event.durationMs)}. Katie is sharing it with the other models…`;
    case "research_evidence_reused":
      return "Katie already has current live-source evidence and is reusing it instead of fetching the same pages again.";
    case "research_evidence_collection_failed":
      return "Katie could not complete live source retrieval. The final answer will identify what remains unverified.";
    case "delegation_requested":
      return `${requester} requested another model${capability}…`;
    case "helper_selected":
      return `Katie selected ${helper}${capability}. Waiting for its findings…`;
    case "helper_retrying":
      return `The previous helper failed. Katie is retrying the same task with ${helper}${capability}…`;
    case "helper_completed":
      return `${helper} returned ${event.capability ?? "its"} findings${formatDuration(event.durationMs)}. Katie is evaluating them…`;
    case "helper_failed": {
      const detail = userSafeCollaborationDetail(event.detail);
      return event.helper
        ? `${helper} could not complete the delegated task${detail ? `: ${detail}` : "."}`
        : `Katie could not find a usable helper${capability}${detail ? `: ${detail}` : "."}`;
    }
    case "lead_ready":
      return `${requester} has enough evidence and is preparing the final answer…`;
    case "lead_failed":
      return `${requester} could not complete its pass. Katie is preserving completed work for the final answer…`;
    case "lead_replaced":
      return `${requester} is taking over final synthesis with the completed collaborator evidence intact…`;
    case "collaboration_resumed":
      return "Katie is continuing with the completed research and reviews intact…";
    case "reconciliation_started":
      return "Katie is checking conflicting recommendations against your goals and the evidence…";
    case "reconciliation_completed":
      return "Katie has compared the recommendations and is preparing the final answer…";
    case "final_synthesis_started":
      return `${requester} is synthesizing the collaborators’ findings into one answer…`;
    case "limit_reached": {
      const detail = userSafeCollaborationDetail(event.detail);
      return detail
        ? `${detail}. Katie is moving to final synthesis.`
        : "Katie reached the collaboration budget and is moving to final synthesis.";
    }
    case "collaboration_completed":
      return `Multi-model collaboration complete${formatDuration(event.durationMs)}.`;
    default:
      return "Katie is collaborating across models…";
  }
}

function collaborationActivityTone(
  event: CollaborationUiEvent,
): CollaborationActivityItem["tone"] {
  if (
    event.type === "helper_completed" ||
    event.type === "research_evidence_collected" ||
    event.type === "research_evidence_reused" ||
    event.type === "collaboration_completed"
  ) {
    return "success";
  }
  if (
    event.type === "helper_failed" ||
    event.type === "research_evidence_collection_failed" ||
    event.type === "lead_failed" ||
    event.type === "limit_reached"
  ) {
    return "warning";
  }
  if (
    event.type === "delegation_requested" ||
    event.type === "helper_selected" ||
    event.type === "helper_retrying" ||
    event.type === "lead_replaced" ||
    event.type === "final_synthesis_started"
  ) {
    return "active";
  }
  return "info";
}

type SelectionExplainer = {
  selected_model?: string;
  selected_provider?: string;
  intent?: { label?: string; confidence?: number | null };
  summary?: string;
  preference_profile_applied?: string;
  top_factors?: Array<{ label: string; detail?: string; delta?: number | null }>;
  top_candidates?: Array<{ model?: string; provider?: string; score?: number | null; why_not_selected?: string }> | null;
  selected_source?: "llm-primary" | "deterministic-fallback";
  top_candidate_score?: number | null;
  hard_rule_applied?: string | null;
  fallback_used?: boolean;
  fallback_reason?: string | null;
  override?: { applied?: boolean; reason?: string | null } | null;
};

const MODEL_EXPLAINER_HIDDEN_STORAGE_KEY = "ui:modelExplainerHidden";
const LIVE_REASONING_VISIBLE_STORAGE_KEY = "ui:liveReasoningExplainerVisible";
const MAX_DIRECT_IMAGE_BYTES = 1_750_000;
const MAX_IMAGE_DIMENSION = 1600;
const MIN_IMAGE_DIMENSION = 640;
const IMAGE_JPEG_QUALITY = 0.82;
const MAX_CHAT_REQUEST_BYTES = 3_800_000;
const REQUEST_SIZE_SAFETY_BYTES = 150_000;
const PENDING_CHAT_REQUEST_STORAGE_PREFIX = "chat:pending-request:";
const MOBILE_RECOVERY_POLL_INTERVAL_MS = 1_500;
const MOBILE_RECOVERY_WINDOW_MS = 4 * 60 * 1_000;
const QWEN_RECOVERY_WINDOW_MS = 40 * 60 * 1_000;
const QWEN_RECOVERY_POLL_INTERVAL_MS = 10_000;

type PendingChatRequest = {
  chatId: string;
  content: string;
  startedAt: string;
  requestId?: string;
  waitingForRunpod?: boolean;
};

function pendingChatRequestStorageKey(chatId: string): string {
  return `${PENDING_CHAT_REQUEST_STORAGE_PREFIX}${chatId}`;
}

function readPendingChatRequest(chatId: string): PendingChatRequest | null {
  if (typeof window === "undefined") {
    return null;
  }

  try {
    const raw = window.localStorage.getItem(pendingChatRequestStorageKey(chatId));
    if (!raw) {
      return null;
    }

    const parsed = JSON.parse(raw) as Partial<PendingChatRequest>;
    if (
      parsed.chatId !== chatId ||
      typeof parsed.content !== "string" ||
      typeof parsed.startedAt !== "string"
    ) {
      return null;
    }

    return {
      chatId,
      content: parsed.content,
      startedAt: parsed.startedAt,
      ...(typeof parsed.requestId === "string" ? { requestId: parsed.requestId } : {}),
      ...(parsed.waitingForRunpod === true ? { waitingForRunpod: true } : {}),
    };
  } catch {
    return null;
  }
}

function writePendingChatRequest(pending: PendingChatRequest): void {
  if (typeof window === "undefined") {
    return;
  }

  window.localStorage.setItem(
    pendingChatRequestStorageKey(pending.chatId),
    JSON.stringify(pending),
  );
}

function clearPendingChatRequest(chatId: string): void {
  if (typeof window === "undefined") {
    return;
  }

  window.localStorage.removeItem(pendingChatRequestStorageKey(chatId));
}

/**
 * The existing request must be confirmed completed and saved before its
 * browser-side duplicate-send lock is released. Never infer completion from
 * age, a displayed provisional answer, or a missing receipt.
 */
async function isSavedChatRequestComplete(
  chatId: string,
  requestId: string,
  bearer?: string | null,
): Promise<boolean> {
  try {
    const response = await fetch(
      `/api/chat/status?requestId=${encodeURIComponent(requestId)}&chatId=${encodeURIComponent(chatId)}`,
      { cache: "no-store", ...(bearer ? { headers: { Authorization: `Bearer ${bearer}` } } : {}) },
    );
    if (!response.ok) return false;
    const payload = await response.json() as {
      requestId?: string; chatId?: string; status?: string;
      workflowStatus?: string | null; assistantMessageId?: string | null;
    };
    return payload.requestId === requestId &&
      payload.chatId === chatId &&
      payload.status === "completed" &&
      payload.workflowStatus === "completed" &&
      Boolean(payload.assistantMessageId);
  } catch {
    return false;
  }
}

/**
 * A definitively failed chat + workflow is terminal too. Clear the stale
 * browser lock only after verifying the exact request/chat identities.
 * Never treat a running, paused, missing or uncertain workflow as failed.
 */
async function isSavedChatRequestTerminalFailure(
  chatId: string,
  requestId: string,
  bearer?: string | null,
): Promise<boolean> {
  try {
    const response = await fetch(
      `/api/chat/status?requestId=${encodeURIComponent(requestId)}&chatId=${encodeURIComponent(chatId)}`,
      { cache: "no-store", ...(bearer ? { headers: { Authorization: `Bearer ${bearer}` } } : {}) },
    );
    if (!response.ok) return false;
    const payload = await response.json() as {
      requestId?: string; chatId?: string; status?: string; workflowStatus?: string | null;
    };
    return payload.requestId === requestId &&
      payload.chatId === chatId &&
      payload.status === "failed" &&
      payload.workflowStatus === "failed";
  } catch {
    return false;
  }
}

/**
 * A failed chat request can retain a paused original helper receipt. That
 * original must remain recoverable, but must not hold the composer hostage
 * when the owner explicitly sends a DIFFERENT message. A new request ID and
 * new content are required; never auto-replay the paused original.
 */
async function isDistinctNewMessageAfterPausedRoutingFailure(
  chatId: string,
  requestId: string,
  oldContent: string,
  newContent: string,
  bearer?: string | null,
): Promise<boolean> {
  if (!newContent.trim() || newContent.trim() === oldContent.trim()) return false;
  try {
    const response = await fetch(
      `/api/chat/status?requestId=${encodeURIComponent(requestId)}&chatId=${encodeURIComponent(chatId)}`,
      { cache: "no-store", ...(bearer ? { headers: { Authorization: `Bearer ${bearer}` } } : {}) },
    );
    if (!response.ok) return false;
    const payload = await response.json() as {
      requestId?: string; chatId?: string; status?: string; workflowStatus?: string | null;
      routingRecoveryReady?: boolean; error?: string | null; assistantMessageId?: string | null;
    };
    return payload.requestId === requestId && payload.chatId === chatId &&
      payload.status === "failed" && payload.workflowStatus === "paused" &&
      payload.routingRecoveryReady === false &&
      !payload.assistantMessageId &&
      typeof payload.error === "string" &&
      payload.error.includes("saved request paused after a provider timeout");
  } catch {
    return false;
  }
}

function waitForRecoveryPoll(ms = MOBILE_RECOVERY_POLL_INTERVAL_MS): Promise<void> {
  return new Promise((resolve) => {
    window.setTimeout(resolve, ms);
  });
}

class TerminalChatError extends Error {
  constructor(message: string, readonly messageId?: string) { super(message); }
}
/** A durable spending pause is not a lost request or a failed assistant reply.
 * Stop mobile polling, keep the original workflow and show Usage controls.
 */
class PausedChatError extends Error {
  constructor(message: string) { super(message); this.name = "PausedChatError"; }
}

async function pollForPersistedAssistant(
  chatId: string,
  pending: PendingChatRequest,
  maxWaitMs = MOBILE_RECOVERY_WINDOW_MS,
  onPersisted?: (messages: Message[]) => void,
  bearer?: string | null,
): Promise<Message[] | null> {
  // Legacy pending entries without an ID still use the original timestamp.
  const startedAtMs = Date.parse(pending.startedAt);
  let deadline = Date.now() + (pending.waitingForRunpod ? QWEN_RECOVERY_WINDOW_MS : maxWaitMs);
  const qwenDeadline = Date.now() + QWEN_RECOVERY_WINDOW_MS;
  let previewedAssistantMessageId: string | null = null;

  while (Date.now() <= deadline) {
    if (typeof document !== "undefined" && document.visibilityState === "hidden") {
      return null;
    }

    try {
      let requiredAssistantMessageId: string | null = null;
      let confirmedRequestCompleted = false;
      let workflowStatus: string | null | undefined;

      if (pending.requestId) {
        const statusResponse = await fetch(
          `/api/chat/status?requestId=${encodeURIComponent(pending.requestId)}&chatId=${encodeURIComponent(chatId)}`,
          { cache: "no-store", ...(bearer ? { headers: { Authorization: `Bearer ${bearer}` } } : {}) },
        );

        // A missing receipt can be a delayed server admission. HTTP 404 is not
        // a terminal workflow result and must never invite a duplicate POST.
        if (statusResponse.ok) {
          const statusPayload = (await statusResponse.json()) as {
            status?: "processing" | "completed" | "failed" | "paused";
            waitingForRunpod?: boolean;
            assistantMessageId?: string | null;
            workflowStatus?: string | null;
            error?: string | null;
          };

          if (statusPayload.status === "paused" || statusPayload.workflowStatus === "paused") {
            throw new PausedChatError(
              statusPayload.error ?? "Saved request paused for accounting review. Open Status / Usage to continue or cancel; do not resend this request.",
            );
          }

          if (statusPayload.status === "failed" &&
              !["pending", "running"].includes(statusPayload.workflowStatus ?? "")) {
            throw new TerminalChatError(
              statusPayload.error ?? "Katie's server-side request failed.",
              statusPayload.assistantMessageId ?? undefined,
            );
          }

          if (statusPayload.status === "processing" && statusPayload.waitingForRunpod) {
            deadline = Math.max(deadline, qwenDeadline);
          }

          if (statusPayload.status === "processing" || statusPayload.status === "completed") {
            requiredAssistantMessageId = statusPayload.assistantMessageId ?? null;
            confirmedRequestCompleted = statusPayload.status === "completed";
            workflowStatus = statusPayload.workflowStatus;
          }

          if (!requiredAssistantMessageId) {
            // Processing or unknown: do not infer a reply from an unrelated
            // conversation message. The original request ID remains pending.
            if (Date.now() >= deadline) break;
            await waitForRecoveryPoll(statusPayload.waitingForRunpod ? QWEN_RECOVERY_POLL_INTERVAL_MS : MOBILE_RECOVERY_POLL_INTERVAL_MS);
            continue;
          }
        }
      }

      const response = await fetch(
        `/api/messages?chatId=${encodeURIComponent(chatId)}`,
        { cache: "no-store", ...(bearer ? { headers: { Authorization: `Bearer ${bearer}` } } : {}) },
      );

      if (response.ok) {
        const payload = (await response.json()) as { messages?: Message[] };
        const serverMessages = payload.messages ?? [];

        if (requiredAssistantMessageId && serverMessages.some(
          candidate => candidate.role === "assistant" &&
            candidate.id === requiredAssistantMessageId,
        )) {
          // A saved answer may be shown before the account/memory workflow
          // settles, but the durable pending receipt must remain until then.
          if (onPersisted && previewedAssistantMessageId !== requiredAssistantMessageId) {
            previewedAssistantMessageId = requiredAssistantMessageId;
            onPersisted(serverMessages);
          }
          if (confirmedRequestCompleted &&
              (workflowStatus === "completed" || workflowStatus === undefined)) {
            return serverMessages;
          }
        }

        // Old clients without a request ID retain their legacy fallback.
        // New requests can ONLY recover the exact saved assistant message ID.
        if (pending.requestId) {
          if (Date.now() >= deadline) break;
          await waitForRecoveryPoll();
          continue;
        }

        let matchingUserIndex = -1;

        for (let index = serverMessages.length - 1; index >= 0; index -= 1) {
          const candidate = serverMessages[index];
          const candidateCreatedAt = Date.parse(candidate.createdAt);
          if (
            candidate.role === "user" &&
            candidate.content === pending.content &&
            Number.isFinite(candidateCreatedAt) &&
            (!Number.isFinite(startedAtMs) || candidateCreatedAt >= startedAtMs - 120_000)
          ) {
            matchingUserIndex = index;
            break;
          }
        }

        if (matchingUserIndex >= 0) {
          const recoveredAssistant = serverMessages
            .slice(matchingUserIndex + 1)
            .find((candidate) => candidate.role === "assistant");

          if (recoveredAssistant) {
            return serverMessages;
          }
        }
      }
    } catch (error) {
      if (error instanceof TerminalChatError || error instanceof PausedChatError) throw error;
      // Mobile connectivity may still be settling after the app resumes.
    }

    if (Date.now() >= deadline) {
      break;
    }
    await waitForRecoveryPoll();
  }

  return null;
}

function readBlobAsDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error ?? new Error("Failed to read image."));
    reader.onload = () => {
      if (typeof reader.result === "string") {
        resolve(reader.result);
        return;
      }
      reject(new Error("Image reader returned an unexpected result."));
    };
    reader.readAsDataURL(blob);
  });
}

async function normalizeImageForChat(file: File): Promise<string> {
  const directTypes = new Set(["image/jpeg", "image/png", "image/webp"]);
  if (directTypes.has(file.type.toLowerCase()) && file.size <= MAX_DIRECT_IMAGE_BYTES) {
    return readBlobAsDataUrl(file);
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const element = new window.Image();
      element.onload = () => resolve(element);
      element.onerror = () => reject(new Error(`Unable to decode image type ${file.type || "unknown"}.`));
      element.src = objectUrl;
    });

    const width = image.naturalWidth || image.width;
    const height = image.naturalHeight || image.height;
    if (!width || !height) {
      throw new Error("Image has invalid dimensions.");
    }

    const scale = Math.min(1, MAX_IMAGE_DIMENSION / Math.max(width, height));
    const targetWidth = Math.max(1, Math.round(width * scale));
    const targetHeight = Math.max(1, Math.round(height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = targetWidth;
    canvas.height = targetHeight;

    const context = canvas.getContext("2d");
    if (!context) {
      throw new Error("Image conversion is unavailable in this browser.");
    }

    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, targetWidth, targetHeight);
    context.drawImage(image, 0, 0, targetWidth, targetHeight);

    const jpegBlob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (blob) => {
          if (blob) {
            resolve(blob);
            return;
          }
          reject(new Error("Image conversion failed."));
        },
        "image/jpeg",
        IMAGE_JPEG_QUALITY,
      );
    });

    return readBlobAsDataUrl(jpegBlob);
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}


async function compressImageDataUrlToBudget(dataUrl: string, targetBytes: number): Promise<string> {
  if (dataUrl.length <= targetBytes) {
    return dataUrl;
  }

  const image = await new Promise<HTMLImageElement>((resolve, reject) => {
    const element = new window.Image();
    element.onload = () => resolve(element);
    element.onerror = () => reject(new Error("Unable to decode an image while reducing request size."));
    element.src = dataUrl;
  });

  const originalWidth = image.naturalWidth || image.width;
  const originalHeight = image.naturalHeight || image.height;
  if (!originalWidth || !originalHeight) {
    throw new Error("Image has invalid dimensions.");
  }

  let maxDimension = Math.min(MAX_IMAGE_DIMENSION, Math.max(originalWidth, originalHeight));
  let quality = IMAGE_JPEG_QUALITY;
  let best = dataUrl;

  for (let attempt = 0; attempt < 8; attempt += 1) {
    const scale = Math.min(1, maxDimension / Math.max(originalWidth, originalHeight));
    const targetWidth = Math.max(1, Math.round(originalWidth * scale));
    const targetHeight = Math.max(1, Math.round(originalHeight * scale));
    const canvas = document.createElement("canvas");
    canvas.width = targetWidth;
    canvas.height = targetHeight;

    const context = canvas.getContext("2d");
    if (!context) {
      throw new Error("Image conversion is unavailable in this browser.");
    }

    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, targetWidth, targetHeight);
    context.drawImage(image, 0, 0, targetWidth, targetHeight);

    const jpegBlob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (blob) => {
          if (blob) {
            resolve(blob);
            return;
          }
          reject(new Error("Image compression failed."));
        },
        "image/jpeg",
        quality,
      );
    });

    best = await readBlobAsDataUrl(jpegBlob);
    if (best.length <= targetBytes) {
      return best;
    }

    if (quality > 0.58) {
      quality = Math.max(0.58, quality - 0.08);
    } else {
      maxDimension = Math.max(MIN_IMAGE_DIMENSION, Math.floor(maxDimension * 0.8));
    }
  }

  return best;
}

async function fitImagesToAggregateBudget(images: string[], targetBytes: number): Promise<string[]> {
  if (!images.length) {
    return images;
  }

  let next = [...images];
  if (next.reduce((total, image) => total + image.length, 0) <= targetBytes) {
    return next;
  }

  for (let round = 0; round < 4; round += 1) {
    const totalBytes = next.reduce((total, image) => total + image.length, 0);
    if (totalBytes <= targetBytes) {
      return next;
    }

    const ratio = Math.max(0.35, Math.min(0.92, targetBytes / totalBytes));
    const perImageTargets = next.map((image) =>
      Math.max(120_000, Math.floor(image.length * ratio * 0.92)),
    );

    next = await Promise.all(
      next.map((image, index) => compressImageDataUrlToBudget(image, perImageTargets[index])),
    );
  }

  return next;
}

function serializedByteSize(value: string): number {
  return new Blob([value]).size;
}

function hasExplainerData(explainer: SelectionExplainer | null): explainer is SelectionExplainer {
  if (!explainer) {
    return false;
  }

  return Boolean(
    explainer.selected_model ||
      explainer.selected_provider ||
      explainer.intent?.label ||
      (explainer.top_factors && explainer.top_factors.length > 0) ||
      (explainer.top_candidates && explainer.top_candidates.length > 0) ||
      typeof explainer.top_candidate_score === "number" ||
      explainer.hard_rule_applied ||
      explainer.selected_source ||
      explainer.fallback_used ||
      (explainer.override?.applied && explainer.override.reason),
  );
}

function formatSignedDelta(delta?: number | null): string {
  if (typeof delta !== "number" || Number.isNaN(delta)) {
    return "—";
  }
  return delta > 0 ? `+${delta.toFixed(2)}` : delta.toFixed(2);
}

function formatIntentLabel(label?: string): string {
  if (!label) {
    return "unknown";
  }
  return label.replaceAll("-", " ");
}

function normalizeModelOption(option: string | ModelRegistryOption): string | null {
  if (typeof option === "string") {
    const value = option.trim();
    return value.length > 0 ? value : null;
  }

  if (!option || typeof option !== "object") {
    return null;
  }

  const candidate =
    typeof option.model_id === "string"
      ? option.model_id
      : typeof option.modelId === "string"
        ? option.modelId
        : typeof option.id === "string"
          ? option.id
          : "";
  const value = candidate.trim();
  return value.length > 0 ? value : null;
}

function normalizeAvailableModels(payload: unknown): AvailableModels {
  if (!payload || typeof payload !== "object") {
    return {};
  }

  const normalized: AvailableModels = {};
  for (const providerName of Object.keys(payload) as ProviderName[]) {
    const rawOptions = (payload as AvailableModelsPayload)[providerName];
    if (!Array.isArray(rawOptions)) {
      normalized[providerName] = [];
      continue;
    }

    const options = rawOptions
      .map((option) => normalizeModelOption(option))
      .filter((option): option is string => Boolean(option));

    normalized[providerName] = Array.from(new Set(options));
  }

  return normalized;
}

const MemoizedAssistantMarkdown = memo(AssistantMarkdown);
const MemoizedMessageReactions = memo(MessageReactions);

export function ChatPanel({
  managedAgentId,
  actorId,
  chatId,
  activeActorName,
  activeChatTitle,
  activeRepoId,
  repoInjectionEnabled,
  statusRailOpen = false,
  onOpenSettings,
  workspaceNavigation = false,
  conversationWork,
  conversationActions,
  spendingApprovalHostedExternally = false,
  spendingApprovalEnabled = false,
}: ChatPanelProps) {
  const [statusMount, setStatusMount] = useState<HTMLElement | null>(null);
  useEffect(() => { setStatusMount(statusRailOpen ? document.getElementById("katie-live-status") : null); }, [statusRailOpen, chatId]);
  const [modelControlsMount,setModelControlsMount] = useState<HTMLElement|null>(null);
  const [showMemoryCalibration,setShowMemoryCalibration] = useState(false);
  useEffect(() => setShowMemoryCalibration(false), [chatId,actorId]);
  useEffect(() => { setModelControlsMount(statusRailOpen ? document.getElementById("katie-model-controls") : null); }, [statusRailOpen,chatId]);
  const [messages, setMessages] = useState<Message[]>([]);
  const [deletingMessageId, setDeletingMessageId] = useState<string | null>(null);
  const [deleteCandidate, setDeleteCandidate] = useState<string | null>(null);
  const [deleteFailure, setDeleteFailure] = useState<string | null>(null);
  useEffect(() => { setDeleteCandidate(null); setDeleteFailure(null); }, [chatId]);
  const [projectApproval, setProjectApproval] = useState<{chatId:string;approval:ProjectApproval}|null>(null);
  const [organizationApproval, setOrganizationApproval] = useState<{chatId:string;offer:OrganizationApproval}|null>(null);
  const [gameTrialRefresh, setGameTrialRefresh] = useState(0);
  const [directorRecovery, setDirectorRecovery] = useState<{chatId:string;offer:DirectorRecoveryOffer}|null>(null);
  const [gameTrial, setGameTrial] = useState<{chatId:string;mode:'start'|'stop'}|null>(null);
  const [projectApprovalPending, setProjectApprovalPending] = useState(false);
  const [resourceRecovery, setResourceRecovery] = useState<{chatId:string;proposal:RecoveryProposal}|null>(null);
  const [projectApprovalError, setProjectApprovalError] = useState<string|null>(null);
  const [messagesByChatId, setMessagesByChatId] = useState<Record<string, Message[]>>({});
  const [isHydratingMessages, setIsHydratingMessages] = useState(false);
  const [visibleHistoryCount, setVisibleHistoryCount] = useState(10);
  const [hasOlderHistory, setHasOlderHistory] = useState(false);
  const [loadingOlderHistory, setLoadingOlderHistory] = useState(false);
  const [olderHistoryError, setOlderHistoryError] = useState("");
  const historyRequestInFlight = useRef(false);
  const pendingHistoryScrollAnchor = useRef<{ height: number; top: number } | null>(null);
  const [input, setInput] = useState("");
  const composerValueRef = useRef("");
  const [composerResetVersion, resetComposerInput] = useState(0);
  const [replyTo, setReplyTo] = useState<(Pick<Message, "id" | "role" | "content"> & { imageIndex?: number }) | null>(null);
  useEffect(() => setReplyTo(null), [chatId]);
  const draft=useSavedState(`chat:${chatId}`);
  const saveDraft=draft.save;
  const [draftReady,setDraftReady]=useState(false);
  useEffect(()=>{const compose=(event:Event)=>{const value=(event as CustomEvent<{chatId:string;text:string}>).detail;if(value.chatId===chatId){setInput(value.text);resetComposerInput(version=>version+1);requestAnimationFrame(()=>textareaRef.current?.focus());}};window.addEventListener("katie:compose-correction",compose);return()=>window.removeEventListener("katie:compose-correction",compose);},[chatId]);
  const draftInitialized=useRef(false);
  useEffect(()=>{
    if(draftInitialized.current||!draft.state)return;
    draftInitialized.current=true;
    let local="";try{local=window.sessionStorage.getItem(`katie.draft.v1.${chatId}`)??"";}catch{}
    setInput(local||draft.state.value.draft||"");setDraftReady(true);
  },[chatId,draft.state]);
  useEffect(()=>{
    if(!draft.error||draftInitialized.current)return;
    draftInitialized.current=true;
    try{setInput(window.sessionStorage.getItem(`katie.draft.v1.${chatId}`)??"");}catch{}
    setDraftReady(true);
  },[chatId,draft.error]);
  useEffect(()=>{if(!draftReady)return;try{window.sessionStorage.setItem(`katie.draft.v1.${chatId}`,input);}catch{}},[input,chatId,draftReady]);
  useEffect(()=>{
    if(!draftReady||!draft.state||draft.state.value.draft===input||draft.error)return;
    const timer=window.setTimeout(()=>{void saveDraft({draft:input});},700);
    return()=>window.clearTimeout(timer);
  },[input,draftReady,draft.state,saveDraft,draft.error]);
  const [loading, setLoading] = useState(false);
  const [answerDisplayed, setAnswerDisplayed] = useState(false);
  const accountingResumeInFlight = useRef(false);
  const [accountingResumeFailure, setAccountingResumeFailure] = useState("");
  useEffect(() => {
    const resume = async (event: Event) => {
      const detail=(event as CustomEvent<{actorId:string;chatId:string;requestId:string;attemptId:string;resolve?:()=>void;reject?:(failure:Error)=>void}>).detail;
      if(detail?.actorId!==actorId||detail.chatId!==chatId)return;
      if(accountingResumeInFlight.current){detail.reject?.(Error("Saved work is already resuming."));return;}
      accountingResumeInFlight.current=true;setLoading(true);setAccountingResumeFailure("");
      const resumeController=new AbortController();
      abortControllerRef.current=resumeController;
      setStatusMessage("Resuming the saved approved attempt…");
      try {
        const bearer=await ownerSessionBearer();
        // Login-free guest sessions are verified by the server cookie.
        const response=await fetch("/api/chat",{method:"POST",signal:resumeController.signal,headers:{"Content-Type":"application/json",...(bearer?{Authorization:`Bearer ${bearer}`}:{}),"x-request-id":detail.requestId},body:JSON.stringify({actorId,chatId,standaloneResume:true})});
        const text=await response.text();
        if(!response.ok){let message="Saved request could not resume.";try{message=JSON.parse(text).error??message;}catch{}throw Error(message);}
        const chunks=text.split("\n").filter(Boolean).map(line=>{try{return JSON.parse(line);}catch{return null;}});
        for (const chunk of chunks) if (chunk?.type === 'metadata' && typeof chunk.imageObservation === 'string' && IMAGE_OBSERVATION_STAGES.has(chunk.imageObservation)) {
          setStatusMessage(chunk.imageObservation);
          setImageObservationStages(current => appendImageObservationStage(current, chunk.imageObservation));
        }
        const failure=chunks.find(chunk=>chunk?.type==="accounting_pause"||chunk?.type==="reasoning_error"||chunk?.type==="error");
        if(failure)throw Error(failure.message??failure.error??failure.code??"Saved work failed.");
        if(response.status===202){
          const state=chunks[0];
          throw Error(state?.error??state?.message??`Saved request is ${state?.status??"paused or already running"}. Review Usage for its current state.`);
        }
        const messagesResponse=await fetch(`/api/messages?chatId=${encodeURIComponent(chatId)}`,{cache:"no-store"});
        const body=await messagesResponse.json() as {messages?:Message[]};
        if(!messagesResponse.ok||!body.messages)throw Error("Saved work returned, but its messages could not be loaded. Refresh the conversation before resuming again.");
        setMessages(body.messages);setMessagesByChatId(current=>({...current,[chatId]:body.messages!}));
        setStatusMessage("Saved work completed.");detail.resolve?.();
      }catch(error){
        const failure=error instanceof Error?error:Error("Saved request could not resume.");
        setStatusMessage(failure.message);setAccountingResumeFailure(failure.message);detail.reject?.(failure);
      }
      finally{if(abortControllerRef.current===resumeController)abortControllerRef.current=null;accountingResumeInFlight.current=false;setLoading(false);window.dispatchEvent(new Event("standalone-accounting-updated"));}
    };
    const listener=(event:Event)=>{void resume(event);};
    window.addEventListener("standalone-accounting-resume",listener);
    return()=>window.removeEventListener("standalone-accounting-resume",listener);
  },[actorId,chatId]);

  const routingPreferences = useRoutingPreferences(actorId, chatId);
  const [meta, setMeta] = useState<{ provider: string; model: string } | null>(
    null,
  );
  const [availableModels, setAvailableModels] = useState<AvailableModels>({});
  const [selectedOverride, setSelectedOverride] =
    useState<SelectedOverride>(null);
  const [manualMode,setManualMode] = useState(false);
  const [manualProvider,setManualProvider] = useState<ProviderName>("openai");
  const [streamingModel, setStreamingModel] = useState<string | null>(null);
  const [streamingAnswer, setStreamingAnswer] = useState("");
  const [selectedImages, setSelectedImages] = useState<ComposerImage[]>([]);
  const composerChatRef = useRef(chatId); composerChatRef.current = chatId;
  const [attachmentChatId, setAttachmentChatId] = useState<string | null>(null);
  const [attachmentError, setAttachmentError] = useState("");
  const [selectedVideos, setSelectedVideos] = useState<File[]>([]);
  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  const [uploadingFiles, setUploadingFiles] = useState(false);
  const [fileReferences, setFileReferences] = useState<FileReference[]>([]);
  const [attachmentsReady,setAttachmentsReady]=useState(false);
  const [attachmentSaveError,setAttachmentSaveError]=useState(false);
  useEffect(()=>{
    let active=true;setAttachmentsReady(false);setAttachmentChatId(null);setUploadingFiles(false);setSelectedImages([]);setSelectedVideos([]);setSelectedFiles([]);setFileReferences([]);setAttachmentError("");
    readPendingAttachments(chatId,()=>{if(active)setAttachmentSaveError(true);}).then(value=>{
      if(!active)return;
      if(value){setSelectedImages(current=>[...value.images,...current]);setSelectedVideos(current=>[...value.videos,...current]);setSelectedFiles(current=>[...value.files,...current]);setFileReferences(current=>[...value.references,...current]);}
      setAttachmentChatId(chatId);setAttachmentsReady(true);
    }).catch(()=>{if(active){setAttachmentChatId(chatId);setAttachmentsReady(true);setAttachmentSaveError(true);}});
    return()=>{active=false;};
  },[chatId]);
  useEffect(()=>{
    if(!attachmentsReady||attachmentChatId!==chatId)return;
    let active=true;
    void savePendingAttachments(chatId,{images:selectedImages,videos:selectedVideos,files:selectedFiles,references:fileReferences}).then(()=>{if(active)setAttachmentSaveError(false);}).catch(()=>{if(active)setAttachmentSaveError(true);});
    return()=>{active=false;};
  },[chatId,attachmentChatId,attachmentsReady,selectedImages,selectedVideos,selectedFiles,fileReferences]);
  const [statusMessage, setStatusMessage] = useState("");
  const [imageObservationStages, setImageObservationStages] = useState<string[]>([]);
  const [failoverNotice, setFailoverNotice] = useState("");
  const [collaborationActivity, setCollaborationActivity] = useState<CollaborationActivityItem[]>([]);
  const [collaborationActive, setCollaborationActive] = useState(false);
  const [collaborationSummary, setCollaborationSummary] = useState<CollaborationUiMetadata | null>(null);
  const [copiedMessageId, setCopiedMessageId] = useState<string | null>(null);
  const onMessageReaction = useCallback(() => {
    window.dispatchEvent(new CustomEvent("katie:reaction-reply-queued", {detail:{chatId}}));
  }, [chatId]);
  const [emojiPickerOpen, setEmojiPickerOpen] = useState(false);
  useEffect(() => { if (statusRailOpen) setEmojiPickerOpen(false); }, [statusRailOpen]);
  useEffect(() => {
    const close = () => setEmojiPickerOpen(false);
    window.addEventListener("katie:open-navigation", close);
    window.addEventListener("katie:open-model-controls", close);
    return () => {
      window.removeEventListener("katie:open-navigation", close);
      window.removeEventListener("katie:open-model-controls", close);
    };
  }, []);
  const [showModelControls, setShowModelControls] = useState(true);
  const [selectionExplainer, setSelectionExplainer] = useState<SelectionExplainer | null>(null);
  const [isRoutingSelectionInFlight, setIsRoutingSelectionInFlight] = useState(false);
  const [modelExplainerHidden, setModelExplainerHidden] = useState(false);
  const [showLiveReasoningExplainer, setShowLiveReasoningExplainer] = useState(true);
  const [reasoningState, setReasoningState] = useState<ReasoningUiState>(createReasoningUiState);
  const [processingActivity, setProcessingActivity] = useState<Array<{stage:string;message:string}>>([]);
  const [reasoningPopupVisible, setReasoningPopupVisible] = useState(false);
  const [reasoningPopupDismissed, setReasoningPopupDismissed] = useState(false);
  const [explainerOpen, setExplainerOpen] = useState(false);
  const messagesContainerRef = useRef<HTMLElement>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const emojiPickerRef = useRef<HTMLDivElement>(null);
  const emojiPopoverRef = useRef<HTMLDivElement>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const recoveryPollingRef = useRef(false);
  const buildVersionRef = useRef<string | null>(null);
  const copiedFeedbackTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const reasoningPopupTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const explainerContainerRef = useRef<HTMLDivElement>(null);

  const hasValidChatSelection = useMemo(
    () => canSubmitChatRequest(actorId, chatId),
    [actorId, chatId],
  );

  const hasComposerAttachments = selectedImages.length + selectedVideos.length + selectedFiles.length + fileReferences.length > 0;
  const composerAttachmentsReady = attachmentsReady && attachmentChatId===chatId;
  // Submit uses the immediate composer ref, never the debounced saved-draft echo.
  const canSendForText = (text: string) =>
    !managedAgentId && draftReady && (attachmentsReady || text.trim().length > 0) &&
    (!hasComposerAttachments || composerAttachmentsReady) && hasValidChatSelection &&
    (text.trim().length > 0 || hasComposerAttachments) && !loading && !uploadingFiles;

  const scrollToTop = () => {
    messagesContainerRef.current?.scrollTo({ top: 0, behavior: "smooth" });
  };

  const scrollToBottom = () => {
    const container = messagesContainerRef.current;
    if (container) {
      container.scrollTo({ top: container.scrollHeight, behavior: "smooth" });
      return;
    }

    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  };

  const recordCollaborationEvent = (event: CollaborationUiEvent) => {
    const message = collaborationStatusMessage(event);
    setStatusMessage(message);
    setCollaborationActivity((current) => [
      ...current,
      {
        id: crypto.randomUUID(),
        type: event.type,
        message,
        tone: collaborationActivityTone(event),
      },
    ].slice(-14));

    if (event.type === "collaboration_started" || event.type === "collaboration_resumed") {
      setCollaborationActive(true);
    }
    if (event.type === "collaboration_completed") {
      setCollaborationActive(false);
    }

    if (
      (event.type === "helper_selected" || event.type === "helper_retrying") &&
      event.helper?.modelId
    ) {
      setStreamingModel(event.helper.modelId);
    } else if (
      (event.type === "collaboration_started" ||
        event.type === "lead_ready" ||
        event.type === "lead_failed" ||
        event.type === "lead_replaced" ||
        event.type === "collaboration_resumed" ||
        event.type === "reconciliation_started" ||
        event.type === "reconciliation_completed" ||
        event.type === "final_synthesis_started" ||
        event.type === "helper_failed" ||
        event.type === "limit_reached") &&
      event.requester?.modelId
    ) {
      setStreamingModel(event.requester.modelId);
    }
  };

  useEffect(() => {
    async function fetchModels() {
      const response = await fetch("/api/models");
      const data = (await response.json()) as unknown;

      if (!response.ok) {
        return;
      }

      setAvailableModels(normalizeAvailableModels(data));
    }

    void fetchModels();
  }, []);

  // Follow the conversation only when it grows at the end and the reader was
  // already at the bottom (or just sent a message). Background refreshes and
  // older-history pages replace the message list without moving the reader.
  const readerNearBottomRef = useRef(true);
  const lastMessageId = messages.at(-1)?.id;
  const lastMessageRole = messages.at(-1)?.role;
  useEffect(() => {
    if (loading || lastMessageRole === "user" || readerNearBottomRef.current) scrollToBottom();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lastMessageId, loading]);

  useEffect(() => {
    let cancelled = false;

    async function checkBuildVersion() {
      if (
        typeof window === "undefined" ||
        typeof document === "undefined" ||
        document.visibilityState === "hidden"
      ) {
        return;
      }

      try {
        const response = await fetch("/api/version", { cache: "no-store" });
        if (!response.ok) {
          return;
        }

        const payload = (await response.json()) as { version?: string };
        const version = typeof payload.version === "string" ? payload.version : "";
        if (!version || cancelled) {
          return;
        }

        if (!buildVersionRef.current) {
          buildVersionRef.current = version;
          return;
        }

        if (buildVersionRef.current === version) {
          return;
        }

        // Do not reload while a request is actively being sent/recovered.
        // The next foreground event will check again after that work settles.
        if (
          abortControllerRef.current ||
          recoveryPollingRef.current ||
          readPendingChatRequest(chatId)
        ) {
          return;
        }

        window.location.reload();
      } catch {
        // Version detection is best-effort and must never interrupt chat use.
      }
    }

    function handleVisibilityChange() {
      if (document.visibilityState === "visible") {
        void checkBuildVersion();
      }
    }

    function handlePageShow() {
      void checkBuildVersion();
    }

    void checkBuildVersion();
    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("pageshow", handlePageShow);

    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("pageshow", handlePageShow);
    };
  }, [chatId]);

  // The initial bounded history window opens at the newest message, not a stale
  // absolute scroll offset from an older (potentially 1,500-message) DOM.
  useEffect(() => {
    if (isHydratingMessages) return;
    const frame = requestAnimationFrame(() => {
      const container = messagesContainerRef.current;
      if (container) container.scrollTop = container.scrollHeight;
    });
    return () => cancelAnimationFrame(frame);
  }, [chatId, isHydratingMessages]);

  // Prepending a history page must not push the messages the user is reading
  // downward or trigger the ordinary follow-to-bottom behavior.
  useLayoutEffect(() => {
    const anchor = pendingHistoryScrollAnchor.current;
    if (!anchor) return;
    pendingHistoryScrollAnchor.current = null;
    const container = messagesContainerRef.current;
    if (container) container.scrollTop = anchor.top + container.scrollHeight - anchor.height;
  }, [messages, visibleHistoryCount]);

  const loadOlderHistory = useCallback(async () => {
    if (historyRequestInFlight.current || !hasOlderHistory || isHydratingMessages) return;
    const visible = messages.slice(-visibleHistoryCount);
    const oldest = visible[0];
    const container = messagesContainerRef.current;
    if (!oldest?.createdAt || !oldest.id || !container) return;
    historyRequestInFlight.current = true;
    setLoadingOlderHistory(true);
    setOlderHistoryError("");
    try {
      const params = new URLSearchParams({
        chatId, limit: "20", beforeCreatedAt: oldest.createdAt, beforeId: oldest.id,
      });
      const response = await fetch(`/api/messages?${params.toString()}`, { cache: "no-store" });
      const page = await response.json() as { messages?: Message[]; hasMore?: boolean; error?: string };
      if (!response.ok || !Array.isArray(page.messages)) throw new Error(page.error ?? "History unavailable.");
      if (composerChatRef.current !== chatId) return;
      if (page.messages.length === 0) { setHasOlderHistory(false); return; }
      pendingHistoryScrollAnchor.current = { height: container.scrollHeight, top: container.scrollTop };
      setMessages(current => {
        const byId = new Map(current.map(row => [row.id, row]));
        for (const row of page.messages!) byId.set(row.id, row);
        return [...byId.values()].sort((a,b) => {
          const dateOrder = (a.createdAt ?? "").localeCompare(b.createdAt ?? "");
          return dateOrder || a.id.localeCompare(b.id);
        });
      });
      setVisibleHistoryCount(current => current + page.messages!.length);
      setHasOlderHistory(Boolean(page.hasMore));
    } catch (error) {
      if (composerChatRef.current === chatId) setOlderHistoryError(error instanceof Error ? error.message : "History unavailable.");
    } finally {
      historyRequestInFlight.current = false;
      if (composerChatRef.current === chatId) setLoadingOlderHistory(false);
    }
  }, [chatId, messages, visibleHistoryCount, hasOlderHistory, isHydratingMessages]);


  // Follow growing central response only when the reader is already near the bottom.
  useEffect(() => {
    if (!loading || !streamingAnswer) return;
    const container = messagesContainerRef.current;
    if (!container) return;
    const distanceFromBottom = container.scrollHeight - container.clientHeight - container.scrollTop;
    if (distanceFromBottom < 260) container.scrollTop = container.scrollHeight;
  }, [loading, streamingAnswer]);

  const messagesByChatIdRef = useRef<Record<string, Message[]>>({});

  useEffect(() => {
    messagesByChatIdRef.current = messagesByChatId;
  }, [messagesByChatId]);

  useEffect(() => {
    let cancelled = false;

    async function fetchMessages() {
      abortControllerRef.current?.abort();
      setVisibleHistoryCount(10);
      setHasOlderHistory(false);
      setLoadingOlderHistory(false);
      setOlderHistoryError("");
      historyRequestInFlight.current = false;
      pendingHistoryScrollAnchor.current = null;
      setMeta(null);
      setSelectionExplainer(null);
      setIsRoutingSelectionInFlight(false);
      setExplainerOpen(false);
      setStatusMessage("");
      setFailoverNotice("");
      setStreamingModel(null);
    setStreamingAnswer("");
      setCollaborationActivity([]);setImageObservationStages([]);
      setCollaborationActive(false);
      setCollaborationSummary(null);
      setReasoningState(createReasoningUiState());
      setProcessingActivity([]);
      setAnswerDisplayed(false);
      setReasoningPopupVisible(false);
      setCopiedMessageId(null);

      if (!chatId) {
        setMessages([]);
        setIsHydratingMessages(false);
        return;
      }

      const cachedMessages = messagesByChatIdRef.current[chatId];
      if (cachedMessages !== undefined) {
        setMessages(cachedMessages);
        setIsHydratingMessages(false);
      } else {
        setIsHydratingMessages(true);
      }

      try {
        const response = await fetch(`/api/messages?chatId=${encodeURIComponent(chatId)}&limit=10`, {
          cache: "no-store",
        });
        const payload = (await response.json()) as { messages?: Message[]; hasMore?: boolean; error?: string };

        if (!response.ok) {
          throw new Error(payload.error ?? "Failed to load messages.");
        }

        if (!cancelled) {
          const nextMessages = payload.messages ?? [];
          setHasOlderHistory(Boolean(payload.hasMore));
          setMessages(nextMessages);
          setMessagesByChatId((current) => ({ ...current, [chatId]: nextMessages }));
          setIsHydratingMessages(false);
        }
      } catch (error: unknown) {
        if (!cancelled) {
          setStatusMessage(error instanceof Error ? error.message : "Failed to load messages.");
          setIsHydratingMessages(false);
        }
      }
    }

    void fetchMessages();

    return () => {
      cancelled = true;
    };
  }, [chatId]);

  const projectProgressSignature = useMemo(() => messages.filter(m=>m.role==='assistant'&&m.content.includes('<!-- katie-project-status:')).map(m=>m.id+':'+m.content.match(/<!-- katie-project-status:[a-f0-9-]+:([^ ]+) -->/)?.[1]).join('|'),[messages]);
  useEffect(()=>{
    if(!chatId||!actorId||loading)return;
    let cancelled=false,inFlight=false,done=false;
    setProjectApproval(null);
    setOrganizationApproval(null);
    setGameTrial(null);
    setResourceRecovery(null);
    setProjectApprovalError(null);
    const refresh=async()=>{
      if(cancelled||inFlight||done||document.visibilityState==='hidden')return;
      inFlight=true;
      try {
        const bearer=await ownerSessionBearer();
        if(!bearer&&!cancelled){setDirectorRecovery(null);setOrganizationApproval(null);}
        const r=await fetch('/api/projects?chatId='+encodeURIComponent(chatId)+'&actorId='+encodeURIComponent(actorId),{cache:'no-store',...(bearer?{headers:{Authorization:`Bearer ${bearer}`}}:{})});
        if(!r.ok)return;
        const p=await r.json() as {active:boolean;status:string|null;executivePending?:boolean;approval:ProjectApproval|null;organizationApproval?:OrganizationApproval|null;trialState?:'active'|'available'|null;directorRecovery?:DirectorRecoveryOffer|null;resourceRecovery:RecoveryProposal|null;messages:Message[]};
        if(cancelled)return;
        setProjectApproval(p.approval?{chatId,approval:p.approval}:null);
        setOrganizationApproval(p.organizationApproval?{chatId,offer:p.organizationApproval}:null);
        setGameTrial(p.trialState==='available'?{chatId,mode:'start'}:p.trialState==='active'&&p.status!=='completed'&&p.status!=='stopped'?{chatId,mode:'stop'}:null);
        setDirectorRecovery(p.directorRecovery?{chatId,offer:p.directorRecovery}:null);
        setResourceRecovery(p.resourceRecovery?{chatId,proposal:p.resourceRecovery}:null);
        // Executive missions can deliver after the immediate chat reply, even
        // without a software project (or after its completion). Stop only when
        // its terminal reply is included in this persisted message snapshot.
        done=(!p.status||['completed','stopped'].includes(p.status))&&!p.executivePending;
        if(!Array.isArray(p.messages))return;
        setMessages(current=>current.length===p.messages.length&&current.every((m,i)=>m.id===p.messages[i].id&&m.content===p.messages[i].content)?current:p.messages);
        setMessagesByChatId(current=>({...current,[chatId]:p.messages}));
      } catch { /* Persisted progress remains available; retry on the next tick. */ }
      finally {inFlight=false;}
    };
    const timer=window.setInterval(()=>{void refresh();},15000);
    const resume=()=>{done=false;void refresh();};
    window.addEventListener('focus',resume);
    document.addEventListener('visibilitychange',resume);
    void refresh();
    return()=>{cancelled=true;window.clearInterval(timer);window.removeEventListener('focus',resume);document.removeEventListener('visibilitychange',resume);};
  },[actorId,chatId,loading,projectProgressSignature,gameTrialRefresh]);

  async function approveProject(hash:string) {
    if(!chatId||!actorId||projectApprovalPending||loading)return;
    setProjectApprovalPending(true);
    setProjectApprovalError(null);
    try {
      const ownerOnly=projectApproval?.approval.providerControlled;
      const bearer=ownerOnly?await ownerSessionBearer():null;
      if(ownerOnly&&!bearer)throw Error('Sign in as Katie owner to approve the trial scope.');
      const response=await fetch('/api/projects',{
        method:'POST',headers:{'Content-Type':'application/json',...(bearer?{Authorization:`Bearer ${bearer}`}:{})},
        body:JSON.stringify({actorId,chatId,approvalHash:hash}),
      });
      const result=await response.json() as {error?:string;status?:string;messages?:Message[]};
      if(!response.ok)throw Error(result.error??'Could not approve project.');
      setProjectApproval(null);
      if(Array.isArray(result.messages)){
        setMessages(result.messages);
        setMessagesByChatId(current=>({...current,[chatId]:result.messages!}));
      }
      setStatusMessage('Project approved. Katie can now begin approved coding milestones.');
    }catch(error){
      setProjectApprovalError(error instanceof Error?error.message:'Approval failed. Refresh the project scope.');
    }finally {setProjectApprovalPending(false);}
  }

  async function controlGameTrial(){
    if(!gameTrial||gameTrial.chatId!==chatId||!actorId||!chatId||projectApprovalPending||loading)return;
    const trialAction=gameTrial.mode;
    setProjectApprovalPending(true);setProjectApprovalError(null);
    try{
      const bearer=await ownerSessionBearer();
      if(!bearer)throw Error('Sign in as Katie owner to control the trial.');
      const response=await fetch('/api/projects/organization',{
        method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${bearer}`},
        body:JSON.stringify({actorId,chatId,trialAction})
      });
      const result=await response.json() as {projectId?:string;error?:string;messages?:Message[]};
      if(!response.ok||!result.projectId)throw Error(result.error??'Trial control failed.');
      if(Array.isArray(result.messages)){
        setMessages(result.messages);
        setMessagesByChatId(current=>({...current,[chatId]:result.messages!}));
      }
      setGameTrial(trialAction==='start'?{chatId,mode:'stop'}:null);
      setGameTrialRefresh(value=>value+1);
      setStatusMessage(trialAction==='start'?'Trial started. Katie will prepare the game scope for review.':'Trial stopped.');
    }catch(error){
      setProjectApprovalError(error instanceof Error?error.message:'Trial control failed.');
    }finally{setProjectApprovalPending(false);}
  }

  async function approveRecovery(hash:string,ceiling:number,hours:48|72){
    if(!chatId||!actorId||projectApprovalPending||loading)return;
    setProjectApprovalPending(true);setProjectApprovalError(null);
    try{
      const bearer=await ownerSessionBearer();
      if(!bearer)throw Error('Sign in as Katie owner to approve project resources.');
      const response=await fetch('/api/projects',{method:'PATCH',
       headers:{'Content-Type':'application/json',Authorization:`Bearer ${bearer}`},
       body:JSON.stringify({actorId,chatId,scopeHash:hash,authorizedCeiling:ceiling,renewalHours:hours})});
      const result=await response.json() as {error?:string};
      if(!response.ok)throw Error(result.error??'Resource approval failed');
      setResourceRecovery(null);
      setStatusMessage('Resource authorization saved. Katie will attempt recovery from the existing checkpoint.');
    }catch(e){setProjectApprovalError(e instanceof Error?e.message:'Resource approval failed');}
    finally{setProjectApprovalPending(false);}
  }

  function requestProjectChanges() {
    setInput("Change this project's scope: ");
    resetComposerInput(version=>version+1);
    requestAnimationFrame(()=>textareaRef.current?.focus());
  }

  // The RunPod/Grok work is durable and finishes after the chat stream closes.
  // Re-fetch only while a video placeholder exists, including after mobile
  // backgrounding. No persistent browser connection is required.
  const [videoProgress, setVideoProgress] = useState<Record<string, {
    stage: string; submittedAt: string; elapsedSeconds: number;
    videoCount: number; completedCount: number; failedCount: number;
  }>>({});
  const pendingVideoMessageIds = useMemo(() =>
    messages.filter(message => message.role === "assistant" &&
      message.content.startsWith("[Katie video analysis pending:"))
      .map(message => message.id).sort().join("|"), [messages]);

  useEffect(() => {
    if (!chatId || !pendingVideoMessageIds || loading) return;
    let cancelled = false;
    let inFlight = false;
    async function refreshCompletedVideos() {
      if (cancelled || inFlight ||
          (typeof document !== "undefined" && document.visibilityState === "hidden")) return;
      inFlight = true;
      try {
        const response = await fetch("/api/messages?chatId=" + encodeURIComponent(chatId), {
          cache: "no-store",
        });
        if (!response.ok) return;
        const payload = await response.json() as {
          messages?: Message[];
          videoProgress?: Record<string, { stage: string; submittedAt: string;
            elapsedSeconds: number; videoCount: number; completedCount: number; failedCount: number }>;
        };
        if (!cancelled) setVideoProgress(payload.videoProgress ?? {});
        if (cancelled || !Array.isArray(payload.messages)) return;
        const nextMessages = payload.messages;
        setMessages(current => {
          const unchanged = current.length === nextMessages.length &&
            current.every((message, index) =>
              message.id === nextMessages[index].id &&
              message.content === nextMessages[index].content);
          return unchanged ? current : nextMessages;
        });
        setMessagesByChatId(current => ({ ...current, [chatId]: nextMessages }));
      } catch (error) {
        console.warn("[Video Delivery] chat refresh will retry", error);
      } finally {
        inFlight = false;
      }
    }
    const interval = window.setInterval(() => { void refreshCompletedVideos(); }, 7_000);
    const onResume = () => { void refreshCompletedVideos(); };
    window.addEventListener("focus", onResume);
    document.addEventListener("visibilitychange", onResume);
    void refreshCompletedVideos();
    return () => {
      cancelled = true;
      window.clearInterval(interval);
      window.removeEventListener("focus", onResume);
      document.removeEventListener("visibilitychange", onResume);
    };
  }, [chatId, pendingVideoMessageIds, loading]);

  useEffect(() => {
    let cancelled = false;

    async function recoverAfterResume() {
      if (
        typeof window === "undefined" ||
        typeof document === "undefined" ||
        document.visibilityState === "hidden" ||
        abortControllerRef.current ||
        recoveryPollingRef.current
      ) {
        return;
      }

      const pending = readPendingChatRequest(chatId);
      if (!pending) {
        return;
      }

      // Age alone cannot prove a saved request failed. Reconcile the original
      // request ID on every foreground resume; never discard the receipt.
      recoveryPollingRef.current = true;
      setLoading(true);
      setStatusMessage("Reconnecting to Katie and checking for the completed response…");

      try {
        let savedAnswerPreviewed = false;
        const recoveryBearer = await ownerSessionBearer();
        const recoveredMessages = await pollForPersistedAssistant(
          chatId,
          pending,
          MOBILE_RECOVERY_WINDOW_MS,
          (saved) => {
            if (cancelled) return;
            savedAnswerPreviewed = true;
            setMessages(saved);
            setMessagesByChatId(cache => ({ ...cache, [chatId]: saved }));
            setStatusMessage("Saved answer restored. Finalizing the original request accounting…");
          },
          recoveryBearer,
        );

        if (cancelled || !recoveredMessages) {
          if (!cancelled) setStatusMessage(savedAnswerPreviewed
            ? "Saved answer restored. The original request is still settling; status will be checked when this conversation resumes."
            : "Katie's saved request is not yet verified complete. Reconnect this conversation to check the original request; do not resend.");
          return;
        }

        clearPendingChatRequest(chatId);
        setMessages(recoveredMessages);
        setMessagesByChatId((current) => ({
          ...current,
          [chatId]: recoveredMessages,
        }));

        const recoveredAssistant = [...recoveredMessages]
          .reverse()
          .find((message) => message.role === "assistant");
        if (recoveredAssistant?.model) {
          setMeta({ provider: "recovered", model: recoveredAssistant.model });
        }

        setStatusMessage(
          "Katie finished while this screen was away. The saved response has been restored.",
        );
      } catch (error) {
        if (error instanceof PausedChatError) {
          clearPendingChatRequest(chatId);
          if (!cancelled) {
            setStatusMessage(error.message);
            setAccountingResumeFailure(error.message);
            window.dispatchEvent(new Event("standalone-accounting-updated"));
          }
        } else if (error instanceof TerminalChatError) {
          clearPendingChatRequest(chatId);
          if (!cancelled) {setInput(pending.content);resetComposerInput(version=>version+1);}
          if (!cancelled) {
            const failure: Message = { id: error.messageId ?? pending.requestId ?? crypto.randomUUID(), chatId,
              role: "assistant", content: chatFailureContent(error.message), createdAt: new Date().toISOString() };
            setMessages(current => {
              const next = [...current.filter(entry => entry.id !== failure.id), failure];
              setMessagesByChatId(cache => ({ ...cache, [chatId]: next }));
              return next;
            });
            setStatusMessage(failure.content);
          }
        } else {
          console.error("[ChatPanel] recovery failed", error);
        }
      } finally {
        recoveryPollingRef.current = false;
        if (!cancelled) {
          setLoading(false);
          setStreamingModel(null);
          setStreamingAnswer("");
          setIsRoutingSelectionInFlight(false);
        }
      }
    }

    function handleVisibilityChange() {
      if (document.visibilityState === "visible") {
        void recoverAfterResume();
      }
    }

    function handlePageShow() {
      void recoverAfterResume();
    }

    // After the original HTTP stream has closed, automatically watch the same
    // saved Qwen request. No approval or second RunPod submission is involved.
    function handleQwenAwaiting() {
      window.setTimeout(() => { if(!cancelled) void recoverAfterResume(); }, 0);
    }

    void recoverAfterResume();
    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("pageshow", handlePageShow);
    window.addEventListener("katie:runpod-awaiting", handleQwenAwaiting);

    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("pageshow", handlePageShow);
      window.removeEventListener("katie:runpod-awaiting", handleQwenAwaiting);
    };
  }, [chatId]);

  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }
    const saved = window.localStorage.getItem(LIVE_REASONING_VISIBLE_STORAGE_KEY);
    if (saved === "false") {
      setShowLiveReasoningExplainer(false);
    }
  }, []);

  function handleLiveReasoningVisibility(nextVisible: boolean) {
    setShowLiveReasoningExplainer(nextVisible);
    if (typeof window !== "undefined") {
      window.localStorage.setItem(LIVE_REASONING_VISIBLE_STORAGE_KEY, nextVisible ? "true" : "false");
    }
  }

  useEffect(
    () => () => {
      abortControllerRef.current?.abort();
      if (copiedFeedbackTimeoutRef.current) {
        clearTimeout(copiedFeedbackTimeoutRef.current);
      }
      if (reasoningPopupTimeoutRef.current) {
        clearTimeout(reasoningPopupTimeoutRef.current);
      }
    },
    [],
  );

  useEffect(() => {
    if (reasoningPopupTimeoutRef.current) {
      clearTimeout(reasoningPopupTimeoutRef.current);
      reasoningPopupTimeoutRef.current = null;
    }

    if (!showLiveReasoningExplainer) {
      setReasoningPopupVisible(false);
      setReasoningPopupDismissed(false);
      return;
    }

    if (loading) {
      if (!reasoningPopupDismissed) {
        setReasoningPopupVisible(true);
      }
      return;
    }

    if (!reasoningPopupVisible) {
      return;
    }

    const closeDelay = reasoningState.error
      ? 3000
      : collaborationActivity.length > 0
        ? 5000
        : 1500;
    reasoningPopupTimeoutRef.current = setTimeout(() => {
      setReasoningPopupVisible(false);
    }, closeDelay);

    return () => {
      if (reasoningPopupTimeoutRef.current) {
        clearTimeout(reasoningPopupTimeoutRef.current);
        reasoningPopupTimeoutRef.current = null;
      }
    };
  }, [
    collaborationActivity.length,
    loading,
    reasoningPopupDismissed,
    reasoningPopupVisible,
    reasoningState.error,
    showLiveReasoningExplainer,
  ]);

  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }

    const storedValue = window.localStorage.getItem(MODEL_EXPLAINER_HIDDEN_STORAGE_KEY);
    setModelExplainerHidden(storedValue === "true");
  }, []);

  useEffect(() => {
    function handlePointerDown(event: MouseEvent) {
      if (!explainerContainerRef.current) {
        return;
      }

      const target = event.target;
      if (target instanceof Node && !explainerContainerRef.current.contains(target)) {
        setExplainerOpen(false);
      }
    }

    function handleEscape(event: globalThis.KeyboardEvent) {
      if (event.key === "Escape") {
        setExplainerOpen(false);
      }
    }

    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleEscape);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleEscape);
    };
  }, []);

  async function uploadFiles(files: File[], handoffRequestId?: string): Promise<FileReference[]> {
    if (files.length === 0) {
      return [];
    }

    setUploadingFiles(true);
    setStatusMessage(
      `Uploading ${files.length} file${files.length > 1 ? "s" : ""}...`,
    );

    try {
      return await uploadFilesDirect(files, message=>{if(composerChatRef.current===chatId)setStatusMessage(message);}, undefined, undefined,
        handoffRequestId ? { handoffRequestId } : {});
    } finally {
      if(composerChatRef.current===chatId)setUploadingFiles(false);
    }
  }

  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | undefined;
    let stop: ReturnType<typeof setTimeout> | undefined;
    const onQueued=(event:Event)=>{
      if((event as CustomEvent<{chatId:string}>).detail?.chatId!==chatId)return;
      const refresh=async()=>{
        try{
          const response=await fetch(`/api/messages?chatId=${encodeURIComponent(chatId)}`,{cache:"no-store"});
          if(!response.ok)return;
          const payload=await response.json() as {messages?:Message[]};
          if(!Array.isArray(payload.messages))return;
          setMessages(payload.messages);
          setMessagesByChatId(current=>({...current,[chatId]:payload.messages!}));
        }catch {/* Next cron or focus will recover. */}
      };
      if(timer)clearInterval(timer);
      if(stop)clearTimeout(stop);
      void refresh();
      timer=setInterval(()=>void refresh(),3000);
      stop=setTimeout(()=>{if(timer)clearInterval(timer);timer=undefined;},180000);
    };
    window.addEventListener("katie:reaction-reply-queued",onQueued);
    return ()=>{window.removeEventListener("katie:reaction-reply-queued",onQueued);if(timer)clearInterval(timer);if(stop)clearTimeout(stop)};
  },[chatId]);

  async function onSubmit(event: FormEvent, reactionContent?: string) {
    event.preventDefault();
    if (managedAgentId) {
      setStatusMessage("Continue managed tasks from Agents management to preserve the saved configuration.");
      return;
    }
    if (!hasValidChatSelection) {
      setStatusMessage(
        "Open a conversation before sending a message.",
      );
      return;
    }
    // A transport interruption cannot authorize a new request ID for the
    // same unresolved chat. Keep the original saved receipt recoverable.
    const previousPending = readPendingChatRequest(chatId);
    if (previousPending) {
      setStatusMessage("Checking whether the previous request has finished…");
      const bearer = await ownerSessionBearer().catch(() => null);
      const finished = Boolean(previousPending.requestId) &&
        await isSavedChatRequestComplete(chatId, previousPending.requestId!, bearer);
      const terminalFailure = !finished && Boolean(previousPending.requestId) &&
        await isSavedChatRequestTerminalFailure(chatId, previousPending.requestId!, bearer);
      const distinctNewMessage = !finished && !terminalFailure && Boolean(previousPending.requestId) &&
        await isDistinctNewMessageAfterPausedRoutingFailure(
          chatId, previousPending.requestId!, previousPending.content,
          composerValueRef.current, bearer,
        );
      if ((!finished && !terminalFailure && !distinctNewMessage) ||
          readPendingChatRequest(chatId)?.requestId !== previousPending.requestId) {
        setStatusMessage("The previous request is not yet verified complete. Katie will keep checking its original status; no duplicate request was sent.");
        return;
      }
      // Definitively failed requests are finished. The user's next explicit
      // Send is a new request, never an automatic retry of the old one.
      clearPendingChatRequest(chatId);
    }
    const latestComposerText = composerValueRef.current.trim();
    if (loading || (!reactionContent && hasComposerAttachments && !composerAttachmentsReady) || (!reactionContent && !canSendForText(latestComposerText))) {
      return;
    }

    setAccountingResumeFailure("");
    const replySnapshot = reactionContent ? null : replyTo;
    const documentSourceMessageId = replySnapshot?.role === "assistant" &&
      latestComposerText === SAVED_DOCUMENT_EXPORT_PROMPT ? replySnapshot.id : undefined;
    const imageSource = replySnapshot?.role === "assistant" && replySnapshot.imageIndex !== undefined
      ? { messageId: replySnapshot.id, assetIndex: replySnapshot.imageIndex } : undefined;
    const content = reactionContent ?? ((documentSourceMessageId || imageSource) ? latestComposerText : replySnapshot
      ? `[Reply to ${replySnapshot.role} message ${replySnapshot.id}]\nOriginal message:\n${replySnapshot.content}\n[End original message]\n\nMy reply:\n${latestComposerText}`
      : latestComposerText);
    const composerImages = reactionContent ? [] : [...selectedImages];
    let preparedImages: ReturnType<typeof prepareComposerImages>;
    try { preparedImages=prepareComposerImages(composerImages);setAttachmentError(""); }
    catch(error){setAttachmentError(error instanceof Error?error.message:"The selected images cannot be sent. Attach them again.");return;}
    let imagesToSend = composerImages.map(image=>image.preview);
    const imageFilesToUpload = preparedImages.files;
    const videosToUpload = reactionContent ? [] : [...selectedVideos];
    const filesToUpload = reactionContent ? [] : [...selectedFiles];
    const priorReferences = reactionContent ? [] : [...fileReferences];
    const hasImages = imagesToSend.length > 0;

    if (!reactionContent) {
      setReplyTo(null);
      composerValueRef.current = "";
      setInput("");
      resetComposerInput(value => value + 1);
      setSelectedImages([]);
      setSelectedVideos([]);
      setSelectedFiles([]);
      setFileReferences([]);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
    setLoading(true);
    setStreamingModel(null);
    setStreamingAnswer("");
    setSelectionExplainer(null);
    setIsRoutingSelectionInFlight(true);
    setExplainerOpen(true);
    setCollaborationActivity([]);setImageObservationStages([]);
    setCollaborationActive(false);
    setCollaborationSummary(null);
    setStatusMessage("Routing request and selecting the lead model…");
    setFailoverNotice("");
    setReasoningState(createReasoningUiState());
    setProcessingActivity([]);
    setAnswerDisplayed(false);
    if (showLiveReasoningExplainer) {
      setReasoningPopupDismissed(false);
      setReasoningPopupVisible(true);
    }

    const optimisticUserMessage: Message = {
      id: crypto.randomUUID(),
      chatId,
      role: "user",
      content,
      assets: imagesToSend.map((url) => ({ type: "image", url })),
      createdAt: new Date().toISOString(),
    };

    setMessages((current) => {
      const nextMessages = [...current, optimisticUserMessage];
      setMessagesByChatId((cache) => ({ ...cache, [chatId]: nextMessages }));
      return nextMessages;
    });

    let requestStage = "preparing attachments";
    let answerCommitted = false;
    let recoveredAndSettled = false;
    let displayedAssistantId: string | null = null;
    let lastStreamProgressAt = Date.now();
    let recoveryWatchdogClosed = false;
    let recoveryWatchdogBusy = false;
    let recoveryWatchdogTimer: number | null = null;
    let uploadedReferencesForRetry: FileReference[] | null = null;
    let ownerBearerForRecovery: string | null = null;
    const clientRequestId = crypto.randomUUID();

    try {
      // Register an actor/chat-scoped server-side obligation BEFORE transferring
      // video bytes. A mobile disconnect no longer strands a completed upload.
      // Mixed messages retain their established chat path until their full
      // attachment manifest can be persisted and replayed identically.
      const durableVideo = videosToUpload.length > 0 &&
        filesToUpload.length === 0 && imageFilesToUpload.length === 0 &&
        priorReferences.length === 0 && imagesToSend.length === 0;
      if (durableVideo) {
        requestStage = "registering durable video request";
        setStatusMessage("Saving video request so Katie can finish if this device disconnects…");
        const registered = await fetch("/api/video-handoffs", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            requestId: clientRequestId, actorId, chatId,
            message: content || "[video]",
            files: videosToUpload.map(file => ({
              name: file.name, type: file.type, size: file.size,
            })),
            overrideProvider: selectedOverride?.providerName,
            overrideModel: selectedOverride?.modelId,
            activeRepoId: activeRepoId || undefined, repoInjectionEnabled,
          }),
        });
        if (!registered.ok) {
          const failure = await registered.json().catch(() => ({})) as {error?: string};
          throw new Error(failure.error || "Cannot save the video recovery record.");
        }
      }
      const uploadedReferences =
        filesToUpload.length + videosToUpload.length + imageFilesToUpload.length > 0
          ? await uploadFiles([...filesToUpload, ...videosToUpload, ...imageFilesToUpload],
              durableVideo ? clientRequestId : undefined)
          : [];
      assertImageUploadReferences(imageFilesToUpload, uploadedReferences.slice(filesToUpload.length + videosToUpload.length));
      const refsToSend = [...priorReferences, ...preparedImages.references, ...uploadedReferences];
      const imageReferences=refsToSend.filter(reference=>reference.attachmentKind==="image"||reference.mimeType.startsWith("image/"));
      if(imageReferences.length!==composerImages.length||new Set(imageReferences.map(reference=>reference.fileId)).size!==composerImages.length)throw Error("Every selected image must have one matching uploaded source. Your images remain selected; attach them again.");
      uploadedReferencesForRetry = refsToSend;
      // Images now travel through private direct storage, just like other files.
      imagesToSend = [];
      console.log("[ChatPanel] sending file references", {
        count: refsToSend.length,
        fileReferences: refsToSend.map((reference) => ({
          fileName: reference.fileName,
          attachmentKind: reference.attachmentKind,
          extractedTextLength: reference.extractedText?.length ?? 0,
          extractedChunksLength: reference.extractedChunks?.length ?? 0,
        })),
      });

      const requestContent =
        content || (hasImages ? "[image]" : videosToUpload.length > 0 ? "[video]" : "[file]");

      const buildChatRequestBody = (requestImages: string[]) =>
        JSON.stringify({
          actorId,
          chatId,
          message: requestContent,
          documentSourceMessageId,
          ...(imageSource ? { imageSource } : {}),
          images: requestImages,
          fileReferences: refsToSend,
          attachmentManifest: countCurrentAttachments([...priorReferences,...filesToUpload.map(file=>({mimeType:file.type})),...videosToUpload.map(file=>({mimeType:file.type}))],composerImages.map(image=>image.preview)),
          ...(routingPreferences.value && !selectedOverride ? { routing_mode: routingPreferences.value.effective } : {}),
          overrideProvider: selectedOverride?.providerName,
          overrideModel: selectedOverride?.modelId,
          activeRepoId: activeRepoId || undefined,
          repoInjectionEnabled,
        });

      let requestBody = buildChatRequestBody(imagesToSend);
      let requestBytes = serializedByteSize(requestBody);

      if (requestBytes > MAX_CHAT_REQUEST_BYTES && imagesToSend.length > 0) {
        requestStage = "optimizing images for request size";
        setStatusMessage("Optimizing images for upload…");

        const bodyWithoutImages = buildChatRequestBody([]);
        const nonImageBytes = serializedByteSize(bodyWithoutImages);
        const imageBudget = MAX_CHAT_REQUEST_BYTES - nonImageBytes - REQUEST_SIZE_SAFETY_BYTES;

        if (imageBudget <= 0) {
          throw new Error("The non-image attachments in this message are too large to send.");
        }

        imagesToSend = await fitImagesToAggregateBudget(imagesToSend, imageBudget);
        requestBody = buildChatRequestBody(imagesToSend);
        requestBytes = serializedByteSize(requestBody);
      }

      console.info("[ChatPanel] chat request size", {
        requestBytes,
        maxRequestBytes: MAX_CHAT_REQUEST_BYTES,
        imageCount: imagesToSend.length,
        imageBytes: imagesToSend.reduce((total, image) => total + image.length, 0),
      });

      if (requestBytes > MAX_CHAT_REQUEST_BYTES) {
        throw new Error(
          `This message is still too large to send after image compression (${Math.ceil(requestBytes / 1_000_000)} MB). Remove an attachment and try again.`,
        );
      }

      const abortController = new AbortController();
      abortControllerRef.current = abortController;
      writePendingChatRequest({
        chatId,
        content: requestContent,
        startedAt: optimisticUserMessage.createdAt,
        requestId: clientRequestId,
      });

      requestStage = "sending chat request";
      const ownerBearer = await ownerSessionBearer();
      ownerBearerForRecovery = ownerBearer;
      // The browser may lose an NDJSON stream while the server continues to
      // generate and durably persist an answer. Recovery checks the SAME
      // request ID when an answer is displayed or stream progress
      // stalls. The workflow ledger must be complete before closing the
      // original stream; memory/accounting are never skipped.
      lastStreamProgressAt = Date.now();
      // One probe owns completion for both stalled and already displayed
      // answers. A second component effect used to abort a settled stream
      // without telling its reader, turning success into a transport error.
      recoveryWatchdogTimer = window.setInterval(() => {
        if (recoveryWatchdogClosed || recoveryWatchdogBusy ||
            abortControllerRef.current !== abortController ||
            composerChatRef.current !== chatId ||
            abortController.signal.aborted ||
            (!answerCommitted && Date.now() - lastStreamProgressAt < 12_000)) return;
        recoveryWatchdogBusy = true;
        void (async () => {
          try {
            const headers = new Headers();
            if (ownerBearer) headers.set("Authorization", `Bearer ${ownerBearer}`);
            const statusResponse = await fetch(
              `/api/chat/status?chatId=${encodeURIComponent(chatId)}&requestId=${encodeURIComponent(clientRequestId)}`,
              {headers,cache:"no-store"},
            );
            if (!statusResponse.ok) return;
            const savedStatus = await statusResponse.json() as {
              requestId?: string; chatId?: string; status?: string;
              assistantMessageId?: string | null; workflowStatus?: string | null;
            };
            if (savedStatus.requestId !== clientRequestId || savedStatus.chatId !== chatId ||
                !savedStatus.assistantMessageId ||
                (savedStatus.status !== "processing" && savedStatus.status !== "completed")) return;
            const stillCurrent = () => !recoveryWatchdogClosed && !abortController.signal.aborted &&
              abortControllerRef.current === abortController && composerChatRef.current === chatId &&
              readPendingChatRequest(chatId)?.requestId === clientRequestId;
            if (!stillCurrent()) return;
            if (!answerCommitted) {
              const messagesResponse = await fetch(`/api/messages?chatId=${encodeURIComponent(chatId)}`,
                {headers,cache:"no-store"});
              if (!messagesResponse.ok) return;
              const saved = await messagesResponse.json() as {messages?: Message[]};
              if (!saved.messages?.some(row =>
                  row.role === "assistant" && row.id === savedStatus.assistantMessageId)) return;
              // Stream content or a new send can arrive during the history read.
              if (!stillCurrent() || answerCommitted) return;
              displayedAssistantId = savedStatus.assistantMessageId;
              answerCommitted = true;
              setMessages(saved.messages);
              setMessagesByChatId(cache => ({...cache,[chatId]:saved.messages!}));
              setStreamingAnswer("");
              setAnswerDisplayed(true);
              setStatusMessage("Saved reply restored; finishing request accounting.");
            }
            if (displayedAssistantId !== savedStatus.assistantMessageId) return;
            // Only a confirmed terminal workflow lets us close the abandoned
            // transport. A saved chat response alone is NOT settled accounting.
            if (savedStatus.status === "completed" && savedStatus.workflowStatus === "completed") {
              recoveredAndSettled = true;
              abortController.abort();
            } else if (savedStatus.workflowStatus === "paused" ||
                       savedStatus.workflowStatus === "failed") {
              setStatusMessage("Reply saved; the remaining workflow needs attention in Usage.");
            }
          } catch {
            // A transient status or messages-read failure cannot authorize a
            // duplicate provider request or cancel an accepted workflow.
          } finally {
            recoveryWatchdogBusy = false;
          }
        })();
      }, 4_000);

      const response = await fetch("/api/chat", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-request-id": clientRequestId,
          ...(ownerBearer ? { Authorization: `Bearer ${ownerBearer}` } : {}),
        },
        signal: abortController.signal,
        body: requestBody,
      });

      let effectiveResponse = response;
      // The helper may finish after Katie's routing deadline. A 402 is not
      // permission to send the user's text or another model request again.
      // Only resume the immutable original workflow after the server verifies
      // that all previously billed routing checkpoints are settled.
      if (response.status === 402) {
        const failure = await response.clone().json().catch(() => null) as {code?:string;error?:string}|null;
        if (failure?.code === "standalone_outcome_unknown" && failure.error?.includes("routing-rerank:")) {
          setStatusMessage("Routing timed out; checking the original provider receipt before safely resuming…");
          const recovered = await recoverLateRoutingResponse({
            cancelled: () => abortController.signal.aborted || composerChatRef.current !== chatId,
            wait: () => waitForRecoveryPoll(1_200),
            readStatus: async () => {
              const status = await fetch(
                `/api/chat/status?chatId=${encodeURIComponent(chatId)}&requestId=${encodeURIComponent(clientRequestId)}`,
                {cache:"no-store",signal:abortController.signal,
                  headers:ownerBearer?{Authorization:`Bearer ${ownerBearer}`}:{}},
              );
              return status.ok ? await status.json() as {workflowStatus?:string|null;routingRecoveryReady?:boolean;status?:string} : null;
            },
            resumeOriginal: async () => {
              setStatusMessage("Original routing response confirmed. Continuing the saved conversation…");
              return fetch("/api/chat",{
                method:"POST",signal:abortController.signal,
                headers:{"Content-Type":"application/json","x-request-id":clientRequestId,
                  ...(ownerBearer?{Authorization:`Bearer ${ownerBearer}`}:{})},
                body:JSON.stringify({actorId,chatId,standaloneResume:true}),
              });
            },
          });
          if (recovered) {
            effectiveResponse = recovered;
          } else {
            // Keep the original pending receipt for later status/recovery. Do
            // not fabricate a failed assistant message or invite a duplicate send.
            setIsRoutingSelectionInFlight(false);
            setStatusMessage("The original request is saved but its routing receipt is not yet recoverable. Do not resend it; check Status / Usage.");
            window.dispatchEvent(new Event("standalone-accounting-updated"));
            return;
          }
        }
      }

      if (effectiveResponse.ok) {
        // Only discard resumable receipts after the server accepts the chat.
        acknowledgeVideoUploads(videosToUpload);
      }

      if (effectiveResponse.status === 202) {
        setStatusMessage(
          "Katie is already processing this request. Reconnecting to the existing server-side job…",
        );
        const pending =
          readPendingChatRequest(chatId) ?? {
            chatId,
            content: requestContent,
            startedAt: optimisticUserMessage.createdAt,
            requestId: clientRequestId,
          };
        let savedAnswerPreviewed = false;
        const recoveredMessages = await pollForPersistedAssistant(
          chatId,
          pending,
          MOBILE_RECOVERY_WINDOW_MS,
          (saved) => {
            savedAnswerPreviewed = true;
            setMessages(saved);
            setMessagesByChatId(cache => ({ ...cache, [chatId]: saved }));
            setStatusMessage("Saved answer restored. Finalizing the original request accounting…");
          },
          ownerBearer,
        );

        if (recoveredMessages) {
          clearPendingChatRequest(chatId);
          setMessages(recoveredMessages);
          setMessagesByChatId((cache) => ({
            ...cache,
            [chatId]: recoveredMessages,
          }));
          setStatusMessage("Existing Katie request completed and was restored.");
        } else {
          setStatusMessage(savedAnswerPreviewed
            ? "Saved reply restored; original request settlement remains pending. Do not resend."
            : "Katie is still processing or verifying the original request. Do not resend; recovery resumes when this conversation is active.");
        }
        return;
      }

      if (!effectiveResponse.ok) {
        const responseText = await effectiveResponse.text();
        let serverMessage = responseText || `Request failed with status ${effectiveResponse.status}.`;

        try {
          const parsed = JSON.parse(responseText) as { error?: string; code?: string };
          if (parsed.code === "standalone_runpod_in_progress") {
            // The server persisted the accepted RunPod job. This is a wait,
            // never an upload failure or permission to resend GPU inference.
            const pending = readPendingChatRequest(chatId);
            if (pending) writePendingChatRequest({ ...pending, waitingForRunpod: true });
            setStatusMessage("Qwen is processing your image. Katie will automatically continue after the saved job finishes.");
            window.dispatchEvent(new Event("katie:runpod-awaiting"));
            return;
          }
          serverMessage = parsed.error ?? serverMessage;
        } catch {
          // Vercel can reject oversized requests before Next.js executes, returning a non-JSON 413 effectiveResponse.
        }

        if (effectiveResponse.status === 413) {
          serverMessage = "The image upload is still too large for the server. Katie compressed it, but the request exceeded the upload limit.";
        }

        const httpCause =
          effectiveResponse.status === 413
            ? serverMessage
            : `Server request failed (HTTP ${effectiveResponse.status}${effectiveResponse.statusText ? ` ${effectiveResponse.statusText}` : ""}): ${serverMessage}`;

        // A proxy timeout or 5xx does not prove the accepted workflow
        // terminated. Use the original request ID and the existing recovery
        // path instead of manufacturing a failed assistant response.
        if (effectiveResponse.status === 408 || effectiveResponse.status >= 500) {
          requestStage = "reading response stream";
          throw new Error(httpCause);
        }

        const failureMessage: Message = {
          id: crypto.randomUUID(),
          chatId,
          role: "assistant",
          content: httpCause,
          createdAt: new Date().toISOString(),
        };
        setMessages((current) => {
          const nextMessages = [...current, failureMessage];
          setMessagesByChatId((cache) => ({ ...cache, [chatId]: nextMessages }));
          return nextMessages;
        });
        clearPendingChatRequest(chatId);
        // Video data has already been saved; preserve its compact reference
        // for the next send rather than uploading the file a second time.
        if (uploadedReferencesForRetry && composerChatRef.current===chatId) setFileReferences(cleanPendingAttachments({images:[],videos:[],files:[],references:uploadedReferencesForRetry}).references);
        setInput(content);
        resetComposerInput(version=>version+1);
        setStatusMessage(httpCause);
        return;
      }

      // A missing stream body is an uncertain delivery, not proof that the
      // original server request failed. Reconcile it through the saved ID.
      requestStage = "reading response stream";
      if (!effectiveResponse.body) {
        throw new Error("Missing response stream from /api/chat.");
      }
      const reader = effectiveResponse.body.getReader();
      const decoder = new TextDecoder();
      let buffered = "";
      let textContent = "";
      let presentation: StructuredResponse | undefined;
      let assets: Array<{ type: string; url: string }> = [];
      let provider = "unknown";
      let model = "unknown";
      let sawInitialMetadata = false;
      let sawFinalReasoningAnswer = false;
      let savedAssistantMessageId: string | null = null;
      let sawPersistedContent = false;

      // The server's content event follows the durable assistant-message write.
      // Do not wait for memory processing or workflow settlement to visually
      // finalize a reply that has already been saved. Pending workflow
      // recovery/accounting remains active until the stream actually ends.
      const commitSavedAnswer = () => {
        if (answerCommitted || !savedAssistantMessageId || !sawPersistedContent) return;
        displayedAssistantId = savedAssistantMessageId;
        answerCommitted = true;
        setAnswerDisplayed(true);
        const assistantMessage: Message = {
          id: savedAssistantMessageId,
          chatId,
          role: "assistant",
          model,
          content: textContent,
          ...(presentation ? { presentation } : {}),
          assets,
          createdAt: new Date().toISOString(),
        };
        // Do not mutate another state from inside a React updater. React may
        // re-run an updater when concurrent rendering restarts.
        setMessages(current => upsertSavedAssistant(current, assistantMessage));
        setMessagesByChatId(cache => ({
          ...cache,
          [chatId]: upsertSavedAssistant(cache[chatId] ?? [], assistantMessage),
        }));
        setStreamingAnswer("");
        setMeta({ provider, model });
        setStatusMessage("Answer saved. Finalizing memory and request accounting…");
      };

      const recordProcessingUpdate = (stage: string, message: string) => {
        setStatusMessage(message);
        setProcessingActivity(current => {
          if (current.at(-1)?.stage === stage && current.at(-1)?.message === message) return current;
          return [...current, {stage,message}].slice(-8);
        });
      };

      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }
        lastStreamProgressAt = Date.now();
        buffered += decoder.decode(value, { stream: true });
        const lines = buffered.split("\n");
        buffered = lines.pop() ?? "";

        for (const line of lines) {
          if (!line.trim()) {
            continue;
          }

          const chunk = JSON.parse(line) as
            | ChatMetadataChunk
            | { type: "delta"; text: string }
            | { type: "processing_update"; stage: string; message: string }
            | {type:"accounting_pause";code:string;requestId:string;message:string}
            | ReasoningStreamEvent
            | {
                type: "content";
                messageId?: string;
                text: string;
                presentation?: StructuredResponse;
                assets?: Array<{ type: string; url: string }>;
                provider?: string;
                model?: string;
              };

          if (chunk.type === "accounting_pause") {
            if (chunk.code === "standalone_runpod_in_progress") {
              const pending = readPendingChatRequest(chatId);
              if (pending) writePendingChatRequest({ ...pending, waitingForRunpod: true });
              setStatusMessage("Qwen is still processing your image. Katie will continue automatically when it finishes.");
              setStreamingAnswer("");
              window.dispatchEvent(new Event("katie:runpod-awaiting"));
              return;
            }
            setStatusMessage(chunk.message + " Review the saved attempt in Usage.");
            clearPendingChatRequest(chatId);
            setStreamingAnswer("");
            window.dispatchEvent(new Event("standalone-accounting-updated"));
            return;
          }
          if (chunk.type === "reasoning_error") throw new TerminalChatError(chunk.message, chunk.messageId);
          if (chunk.type === "processing_update") {
            recordProcessingUpdate(chunk.stage,chunk.message);
            continue;
          }

          // Required review emits metadata without modelId/provider. Render its
          // progress instead of accidentally clearing the active model state.
          if (chunk.type === "metadata" && chunk.review) {
            setStatusMessage(reviewStatusMessage(chunk.review));
            continue;
          }

          if (chunk.type === 'metadata' && typeof chunk.imageObservation === 'string') {
            if (IMAGE_OBSERVATION_STAGES.has(chunk.imageObservation)) {
              setStatusMessage(chunk.imageObservation);
              setImageObservationStages(current => appendImageObservationStage(current, chunk.imageObservation!));
            }
            continue;
          }
          if (chunk.type === "metadata") {
            if (chunk.resetText) {
              textContent = "";
              setStreamingAnswer("");
            }
            setStreamingModel(chunk.modelId);
            provider = chunk.provider;
            setSelectionExplainer(chunk.explainer ?? null);
            setIsRoutingSelectionInFlight(false);

            if (!sawInitialMetadata && !chunk.collaborationEvent) {
              sawInitialMetadata = true;
              setStatusMessage(
                chunk.modelId && chunk.modelId !== "unknown"
                  ? `${chunk.modelId} selected as lead. Preparing the answer…`
                  : "Lead model selected. Preparing the answer…",
              );
            }

            if (chunk.collaborationEvent) {
              sawInitialMetadata = true;
              recordCollaborationEvent(chunk.collaborationEvent);
            }

            if (chunk.providerFailover) {
              const notice = describeProviderFailover(chunk.providerFailover);
              setFailoverNotice(notice);
              setStatusMessage(notice);
            }

            if (chunk.degradedContext?.kind === "repository") {
              setStatusMessage(
                `Repository context is temporarily unavailable. Katie is continuing with the context it already has.`,
              );
            }

            if (chunk.collaboration) {
              setCollaborationSummary(chunk.collaboration);
              setCollaborationActive(false);
            }
          }

          if (chunk.type === "delta") {
            textContent += chunk.text;
            if (!answerCommitted) setStreamingAnswer(textContent);
            // Output text belongs only to the answer, never to Thinking.
          }

          if (
            chunk.type === "reasoning_start" ||
            chunk.type === "reasoning_update" ||
            chunk.type === "reasoning_snapshot" ||
            chunk.type === "final_answer"
          ) {
            if (chunk.type === "final_answer") {
              sawFinalReasoningAnswer = true;
            }
            setReasoningState((current) => applyReasoningEvent(current, chunk));
            if (chunk.type === "final_answer") commitSavedAnswer();
          }

          if (chunk.type === "content") {
            savedAssistantMessageId = chunk.messageId ?? null;
            sawPersistedContent = true;
            textContent = chunk.text;
            if (!answerCommitted) setStreamingAnswer(textContent);
            if (chunk.presentation) {
              const verified = parseStructuredResponse(chunk.presentation);
              if (verified && verified.fallbackMarkdown === chunk.text) presentation = verified;
            }
            if (chunk.assets?.length) {
              assets = [...assets, ...chunk.assets];
            }
            provider = chunk.provider ?? provider;
            model = chunk.model ?? model;
            // This event is emitted only after the canonical database write.
            commitSavedAnswer();
          }
        }
      }

      if (buffered.trim()) {
        const trailingChunk = JSON.parse(buffered) as
          | ChatMetadataChunk
          | { type: "delta"; text: string }
            | {type:"accounting_pause";code:string;requestId:string;message:string}
          | { type: "processing_update"; stage: string; message: string }
          | ReasoningStreamEvent
          | {
              type: "content";
              messageId?: string;
              text: string;
              presentation?: StructuredResponse;
              assets?: Array<{ type: string; url: string }>;
              provider?: string;
              model?: string;
            };

        if (trailingChunk.type === "reasoning_error") throw new TerminalChatError(trailingChunk.message, trailingChunk.messageId);
        if (trailingChunk.type === "processing_update") recordProcessingUpdate(trailingChunk.stage,trailingChunk.message);

        if (trailingChunk.type === "metadata" && trailingChunk.review) {
          setStatusMessage(reviewStatusMessage(trailingChunk.review));
        } else if (trailingChunk.type === 'metadata' && typeof trailingChunk.imageObservation === 'string') {
          if (IMAGE_OBSERVATION_STAGES.has(trailingChunk.imageObservation)) {
            setStatusMessage(trailingChunk.imageObservation);
            setImageObservationStages(current => appendImageObservationStage(current, trailingChunk.imageObservation!));
          }
        } else if (trailingChunk.type === "metadata") {
          if (trailingChunk.resetText) {
            textContent = "";
            setStreamingAnswer("");
          }
          setStreamingModel(trailingChunk.modelId);
          provider = trailingChunk.provider;
          setSelectionExplainer(trailingChunk.explainer ?? null);
          setIsRoutingSelectionInFlight(false);

          if (!sawInitialMetadata && !trailingChunk.collaborationEvent) {
            sawInitialMetadata = true;
            setStatusMessage(
              trailingChunk.modelId && trailingChunk.modelId !== "unknown"
                ? `${trailingChunk.modelId} selected as lead. Preparing the answer…`
                : "Lead model selected. Preparing the answer…",
            );
          }

          if (trailingChunk.collaborationEvent) {
            sawInitialMetadata = true;
            recordCollaborationEvent(trailingChunk.collaborationEvent);
          }

          if (trailingChunk.providerFailover) {
            const notice = describeProviderFailover(trailingChunk.providerFailover);
            setFailoverNotice(notice);
            setStatusMessage(notice);
          }

          if (trailingChunk.collaboration) {
            setCollaborationSummary(trailingChunk.collaboration);
            setCollaborationActive(false);
          }
        }

        if (trailingChunk.type === "delta") {
          textContent += trailingChunk.text;
          if (!answerCommitted) setStreamingAnswer(textContent);
          // Output text belongs only to the answer, never to Thinking.
        }

        if (
          trailingChunk.type === "reasoning_start" ||
          trailingChunk.type === "reasoning_update" ||
          trailingChunk.type === "reasoning_snapshot" ||
          trailingChunk.type === "final_answer"
        ) {
          if (trailingChunk.type === "final_answer") {
            sawFinalReasoningAnswer = true;
          }
          setReasoningState((current) => applyReasoningEvent(current, trailingChunk));
          if (trailingChunk.type === "final_answer") commitSavedAnswer();
        }

        if (trailingChunk.type === "content") {
          savedAssistantMessageId = trailingChunk.messageId ?? null;
          sawPersistedContent = true;
          textContent = trailingChunk.text;
          if (!answerCommitted) setStreamingAnswer(textContent);
          if (trailingChunk.presentation) {
            const verified = parseStructuredResponse(trailingChunk.presentation);
            if (verified && verified.fallbackMarkdown === trailingChunk.text) presentation = verified;
          }
          if (trailingChunk.assets?.length) {
            assets = [...assets, ...trailingChunk.assets];
          }
          provider = trailingChunk.provider ?? provider;
          model = trailingChunk.model ?? model;
          commitSavedAnswer();
        }
      }

      // A provisional delta is not a saved response. Reconcile through the
      // existing request-ID recovery flow if content/ID is missing.
      if (!answerCommitted && (!sawPersistedContent || !savedAssistantMessageId)) {
        throw new Error("Stream ended without a confirmed persisted assistant message ID.");
      }

      abortControllerRef.current = null;
      setMeta({ provider, model });
      if (!answerCommitted) {
        // Legacy/fallback stream lacking a saved message ID: preserve behavior,
        // but never append a second message after early finalization.
        const assistantMessage: Message = {
          id: savedAssistantMessageId ?? crypto.randomUUID(),
          chatId,
          role: "assistant",
          model,
          content: textContent,
          ...(presentation ? { presentation } : {}),
          assets,
          createdAt: new Date().toISOString(),
        };
        setMessages(current => upsertSavedAssistant(current, assistantMessage));
        setMessagesByChatId(cache => ({
          ...cache,
          [chatId]: upsertSavedAssistant(cache[chatId] ?? [], assistantMessage),
        }));
      }
      setStreamingAnswer("");
      if (!sawFinalReasoningAnswer) {
        setReasoningState((current) =>
          applyReasoningEvent(current, {
            type: "final_answer",
            requestId: current.requestId ?? `fallback-${chatId}`,
            answer: textContent,
            summaryScores: current.categories.map((category) => ({
              name: category.name,
              score: category.score,
              confidence: category.confidence
            })),
            completedAt: new Date().toISOString()
          }),
        );
      }
      clearPendingChatRequest(chatId);
      setStatusMessage("Response received.");
    } catch (error: unknown) {
      abortControllerRef.current = null;
      if (recoveredAndSettled && answerCommitted) {
        if (readPendingChatRequest(chatId)?.requestId === clientRequestId) clearPendingChatRequest(chatId);
        setStatusMessage("Answer saved. Ready for your next message.");
        return;
      }
      if (error instanceof PausedChatError) {
        // The original request is already retained on the server. Do not
        // restore it as a sendable draft, manufacture a failed assistant
        // response, or keep the mobile recovery spinner alive.
        clearPendingChatRequest(chatId);
        setStatusMessage(error.message);
        setAccountingResumeFailure(error.message);
        window.dispatchEvent(new Event("standalone-accounting-updated"));
        return;
      }

      if (answerCommitted) {
        // Answer was saved and already displayed; post-answer errors must not
        // manufacture another assistant response or replace the good answer.
        setStatusMessage(`Answer saved; later workflow processing needs attention: ${error instanceof Error ? error.message : String(error)}`);
        return;
      }

      if (requestStage === "preparing attachments") {
        // The optimistic message never reached /api/chat. Restore its draft
        // and the original browser File objects so a retry can consult the
        // durable /api/upload/result instead of uploading video bytes again.
        if (!reactionContent && composerChatRef.current===chatId) {
          setAttachmentError(error instanceof Error?error.message:"The selected attachments could not be prepared.");
          setInput(replySnapshot ? composerValueRef.current : content);
          resetComposerInput(version=>version+1);
          setReplyTo(replySnapshot);
          setSelectedFiles(filesToUpload);
          setSelectedVideos(videosToUpload);
          setSelectedImages(composerImages);
          setFileReferences(priorReferences);
        } else if (!reactionContent) {
          void savePendingAttachments(chatId,{images:composerImages,videos:videosToUpload,files:filesToUpload,references:priorReferences}).catch(()=>undefined);
        }
        setMessages((current) => {
          const withoutOptimistic = current.filter((message) => message.id !== optimisticUserMessage.id);
          setMessagesByChatId((cache) => ({ ...cache, [chatId]: withoutOptimistic }));
          return withoutOptimistic;
        });
      } else if (requestStage === "sending chat request" && uploadedReferencesForRetry) {
        // Server acceptance may be uncertain, but no bytes need transferring
        // if the user chooses to retry after the existing-request recovery.
        if (!reactionContent && composerChatRef.current===chatId) setFileReferences(cleanPendingAttachments({images:[],videos:[],files:[],references:uploadedReferencesForRetry}).references);
      }

      if (error instanceof DOMException && error.name === "AbortError") {
        setStatusMessage("Request canceled.");
        return;
      }

      let rawMessage =
        error instanceof Error ? error.message : "Something went wrong.";
      const isTransportFailure =
        requestStage === "sending chat request" &&
        /load failed|failed to fetch|networkerror|network request failed/i.test(rawMessage);

      console.error("[ChatPanel] request failed", {
        stage: requestStage,
        error,
        browserOnline: typeof navigator !== "undefined" ? navigator.onLine : undefined,
        imageCount: imagesToSend.length,
        imageLengths: imagesToSend.map((image) => image.length),
      });

      let terminalFailure = error instanceof TerminalChatError;
      let failureMessageId = error instanceof TerminalChatError ? error.messageId : undefined;
      const isRecoverableStreamFailure =
        !terminalFailure && (isTransportFailure || requestStage === "reading response stream");

      if (isRecoverableStreamFailure) {
        try {
          const pending =
            readPendingChatRequest(chatId) ?? {
              chatId,
              content:
                content ||
                (hasImages
                  ? "[image]"
                  : videosToUpload.length > 0
                    ? "[video]"
                    : "[file]"),
              startedAt: optimisticUserMessage.createdAt,
              requestId: clientRequestId,
            };

          setStatusMessage(
            "The mobile connection to Katie was interrupted. Waiting for the server-side response to finish…",
          );

          let savedAnswerPreviewed = false;
          const recoveredMessages = await pollForPersistedAssistant(
            chatId,
            pending,
            MOBILE_RECOVERY_WINDOW_MS,
            (saved) => {
              savedAnswerPreviewed = true;
              answerCommitted = true;
              setMessages(saved);
              setMessagesByChatId(cache => ({ ...cache, [chatId]: saved }));
              setStreamingAnswer("");
              setAnswerDisplayed(true);
              setStatusMessage("Saved reply restored; finalizing the original workflow…");
            },
            ownerBearerForRecovery,
          );

          if (recoveredMessages) {
            clearPendingChatRequest(chatId);
            setMessages(recoveredMessages);
            setMessagesByChatId((cache) => ({
              ...cache,
              [chatId]: recoveredMessages,
            }));

            const recoveredAssistant = [...recoveredMessages]
              .reverse()
              .find((candidate) => candidate.role === "assistant");
            if (recoveredAssistant?.model) {
              setMeta({
                provider: "recovered",
                model: recoveredAssistant.model,
              });
            }
            setStatusMessage(
              "The live connection disconnected, but Katie finished on the server. The saved response was restored.",
            );
            return;
          }
          // The polling window is not a terminal server outcome. Retain the
          // request ID and reconcile it when the chat next becomes active.
          setStatusMessage(savedAnswerPreviewed
            ? "Saved reply restored. Workflow settlement is still pending; do not resend."
            : "Connection interrupted. Katie's saved request is not yet verified complete. Do not resend; recovery will continue on return.");
          return;
        } catch (recoveryError: unknown) {
          if (recoveryError instanceof PausedChatError) {
            clearPendingChatRequest(chatId);
            setStatusMessage(recoveryError.message);
            setAccountingResumeFailure(recoveryError.message);
            window.dispatchEvent(new Event("standalone-accounting-updated"));
            return;
          }
          if (recoveryError instanceof TerminalChatError) {
            terminalFailure = true;
            clearPendingChatRequest(chatId);
            if (!reactionContent) { setInput(replySnapshot ? composerValueRef.current : content); resetComposerInput(version=>version+1); setReplyTo(replySnapshot); }
            rawMessage = recoveryError.message;
            failureMessageId = recoveryError.messageId;
          }
          console.error("[ChatPanel] response recovery failed", {
            stage: requestStage,
            recoveryError,
          });
          if (!terminalFailure) {
            setStatusMessage("Connection interrupted; the original request status remains unverified. Do not resend; Katie will check again when the chat resumes.");
            return;
          }
        }
      }

      if (terminalFailure || !isRecoverableStreamFailure) {
        clearPendingChatRequest(chatId);
      }

      const cause = terminalFailure ? "Katie could not complete this request." : isTransportFailure
        ? "Network/transport error: the mobile browser lost its live connection to Katie. Server-side generation may still be running, and Katie will retry recovery when this screen becomes active again."
        : requestStage === "reading response stream"
          ? "Response-stream error: the mobile browser lost or could not finish reading the live stream. Server-side generation may still be running, and Katie will retry recovery when this screen becomes active again."
          : requestStage.includes("upload")
            ? "Attachment upload error: the message could not be sent because an attachment failed during upload or preparation."
            : `Request error during ${requestStage}.`;

      const message = terminalFailure ? chatFailureContent(rawMessage) : `${cause}\n\nTechnical detail: ${rawMessage}\nStage: ${requestStage}`;
      const errorMessage: Message = {
        id: failureMessageId ?? crypto.randomUUID(),
        chatId,
        role: "assistant",
        content: message,
        createdAt: new Date().toISOString(),
      };
      setMessages((current) => {
        const nextMessages = [...current.filter(entry => entry.id !== errorMessage.id), errorMessage];
        setMessagesByChatId((cache) => ({ ...cache, [chatId]: nextMessages }));
        return nextMessages;
      });
      setStatusMessage(message);
    } finally {
      recoveryWatchdogClosed = true;
      if (recoveryWatchdogTimer !== null) window.clearInterval(recoveryWatchdogTimer);
      abortControllerRef.current = null;
      setLoading(false);
      setAnswerDisplayed(false);
      setStreamingModel(null);
    setStreamingAnswer("");
      setIsRoutingSelectionInFlight(false);
    }
  }

  function handleCancelRequest() {
    abortControllerRef.current?.abort();
  }

  async function handleDeleteMessage(messageId: string) {
    if (deletingMessageId || deleteCandidate !== messageId) return;
    if (loading) { setDeleteFailure("Finish the current response before deleting a message."); return; }
    setDeletingMessageId(messageId);
    setDeleteFailure(null);
    try {
      const bearer = await ownerSessionBearer();
      const response = await fetch(`/api/messages?chatId=${encodeURIComponent(chatId)}&messageId=${encodeURIComponent(messageId)}`, {
        method: "DELETE",
        headers: bearer ? { Authorization: `Bearer ${bearer}` } : {},
      });
      if (!response.ok) {
        const body = await response.json().catch(() => ({})) as {error?: string};
        throw new Error(body.error || "Message could not be deleted.");
      }
      setMessages(current => current.filter(message => message.id !== messageId));
      setMessagesByChatId(current => ({...current, [chatId]: (current[chatId] ?? []).filter(message => message.id !== messageId)}));
      setReplyTo(current => current?.id === messageId ? null : current);
      setDeleteCandidate(null);
      setStatusMessage("Message deleted.");
    } catch (error) {
      const message = error instanceof Error ? error.message : "Message deletion failed.";
      setDeleteFailure(message);
      setStatusMessage(message);
    } finally {
      setDeletingMessageId(null);
    }
  }

  async function handleCopyMessage(messageId: string, content: string) {
    await navigator.clipboard.writeText(content);
    setCopiedMessageId(messageId);

    if (copiedFeedbackTimeoutRef.current) {
      clearTimeout(copiedFeedbackTimeoutRef.current);
    }

    copiedFeedbackTimeoutRef.current = setTimeout(() => {
      setCopiedMessageId((current) => (current === messageId ? null : current));
    }, 1500);
  }


  useEffect(() => {
    if (!emojiPickerOpen) {
      return;
    }

    function handlePointerDown(event: MouseEvent) {
      const target = event.target;

      if (!(target instanceof Node)) {
        return;
      }

      if (emojiPickerRef.current?.contains(target) || emojiPopoverRef.current?.contains(target)) {
        return;
      }

      setEmojiPickerOpen(false);
    }

    const escape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setEmojiPickerOpen(false);
      emojiPickerRef.current?.querySelector("button")?.focus();
    };
    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", escape);
    };
  }, [emojiPickerOpen]);

  function handleEmojiToggle(event: ReactMouseEvent<HTMLButtonElement>) {
    event.stopPropagation();
    setEmojiPickerOpen((current) => !current);
  }

  function handleEmojiSelect(emoji: { emoji: string }) {
    const textarea = textareaRef.current;
    const current = composerValueRef.current;
    const selectionStart = textarea?.selectionStart ?? current.length;
    const selectionEnd = textarea?.selectionEnd ?? current.length;
    const nextValue = `${current.slice(0, selectionStart)}${emoji.emoji}${current.slice(selectionEnd)}`;
    const nextCursorPosition = selectionStart + emoji.emoji.length;

    composerValueRef.current = nextValue;
    setInput(nextValue);
    resetComposerInput(version=>version+1);
    setEmojiPickerOpen(false);

    requestAnimationFrame(() => {
      const nextTextarea = textareaRef.current;

      if (!nextTextarea) {
        return;
      }

      nextTextarea.focus();
      nextTextarea.setSelectionRange(nextCursorPosition, nextCursorPosition);
      nextTextarea.style.height = "auto";
      nextTextarea.style.height = `${Math.min(nextTextarea.scrollHeight, 192)}px`;
    });
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      void onSubmit(event);
    }
  }

  function handlePaste(event: ClipboardEvent<HTMLTextAreaElement>) {
    const originChatId=chatId;
    const imageFiles = Array.from(event.clipboardData.items)
      .filter((item) => item.type.startsWith("image/"))
      .map((item) => item.getAsFile())
      .filter((file): file is File => Boolean(file));

    if (!imageFiles.length) {
      return;
    }

    setUploadingFiles(true);
    void Promise.all(imageFiles.map((file) => normalizeImageForChat(file)))
      .then((images) => {
        const selections=images.map((preview,index)=>composerImage(preview,imageFiles[index]));
        if(composerChatRef.current!==originChatId){
          void readPendingAttachments(originChatId).then(saved=>savePendingAttachments(originChatId,{images:[...(saved?.images??[]),...selections],files:saved?.files??[],videos:saved?.videos??[],references:saved?.references??[]})).catch(()=>undefined);
          return;
        }
        setSelectedImages(current=>[...current,...selections]);setAttachmentError("");
        setStatusMessage(`${images.length} image${images.length === 1 ? "" : "s"} ready.`);
      })
      .catch((error: unknown) => {
        if(composerChatRef.current===originChatId)setAttachmentError(error instanceof Error ? error.message : "Failed to prepare pasted image.");
      })
      .finally(() => {if(composerChatRef.current===originChatId)setUploadingFiles(false);});
  }

  function handleFileChange(event: FormEvent<HTMLInputElement>) {
    const originChatId=chatId;
    const picked = Array.from(event.currentTarget.files ?? []);
    // Clear the input so a file can be chosen again after it is removed.
    event.currentTarget.value = "";
    if (picked.length === 0) {
      return;
    }
    if (!picked.some(isZipFile)) {
      addSelectedFiles(picked, originChatId, []);
      return;
    }
    setUploadingFiles(true);
    setStatusMessage("Unzipping…");
    void expandZipSelection(picked)
      .then(({ files, skipped }) => {
        if (composerChatRef.current !== originChatId) return;
        setUploadingFiles(false);
        addSelectedFiles(files, originChatId, skipped);
      })
      .catch(() => {
        if (composerChatRef.current !== originChatId) return;
        setUploadingFiles(false);
        setAttachmentError("Could not open the zip file.");
      });
  }

  function addSelectedFiles(selected: File[], originChatId: string, skippedInArchive: string[]) {
    // Unsupported files are refused here, before they reach the composer, so they can never block sending.
    const files = selected.filter(isSupportedComposerFile);
    const notices = [
      ...selected.filter(file => !isSupportedComposerFile(file)).map(file => `"${file.name}" isn't a supported file type`),
      ...(skippedInArchive.length > 0 ? [`skipped inside the zip: ${skippedInArchive.join(", ")}`] : []),
    ];
    const attachmentNotice = notices.length > 0
      ? `${notices.join("; ")}. Allowed: ${supportedExtensionsForError()}, zip, images, mp4, mov, webm, m4v.`
      : "";
    setAttachmentError(attachmentNotice);
    if (files.length === 0) {
      return;
    }

    const imageFiles = files.filter((file) => file.type.startsWith("image/"));
    const nextFiles = files.filter(
      (file) => !file.type.startsWith("image/") && !file.type.startsWith("video/"),
    );
    const nextVideos = files.filter((file) => file.type.startsWith("video/"));

    setSelectedVideos((current) => [...current, ...nextVideos]);
    setSelectedFiles((current) => [...current, ...nextFiles]);

    if (imageFiles.length === 0) {
      const statusSegments = [
        nextFiles.length > 0
          ? `${nextFiles.length} file${nextFiles.length === 1 ? "" : "s"}`
          : null,
        nextVideos.length > 0
          ? `${nextVideos.length} video${nextVideos.length === 1 ? "" : "s"}`
          : null
      ].filter((segment): segment is string => Boolean(segment));
      setStatusMessage(
        statusSegments.length > 0
          ? `${statusSegments.join(" and ")} ready for upload.`
          : "Attachments ready for upload.",
      );
      return;
    }

    setUploadingFiles(true);
    setStatusMessage(`Preparing ${imageFiles.length} image${imageFiles.length === 1 ? "" : "s"}…`);

    void Promise.all(
      imageFiles.map(async (file) => {
        const normalized = await normalizeImageForChat(file);
        console.info("[ChatPanel] normalized image for chat", {
          originalName: file.name,
          originalType: file.type || "unknown",
          originalBytes: file.size,
          encodedChars: normalized.length,
        });
        return normalized;
      }),
    )
      .then((images) => {
        const selections=images.map((preview,index)=>composerImage(preview,imageFiles[index]));
        if(composerChatRef.current!==originChatId){
          void readPendingAttachments(originChatId).then(saved=>savePendingAttachments(originChatId,{images:[...(saved?.images??[]),...selections],files:saved?.files??[],videos:saved?.videos??[],references:saved?.references??[]})).catch(()=>undefined);
          return;
        }
        setSelectedImages(current=>[...current,...selections]);setAttachmentError(attachmentNotice);

        const statusSegments = [
          images.length > 0
            ? `${images.length} image${images.length === 1 ? "" : "s"}`
            : null,
          nextFiles.length > 0
            ? `${nextFiles.length} file${nextFiles.length === 1 ? "" : "s"}`
            : null,
          nextVideos.length > 0
            ? `${nextVideos.length} video${nextVideos.length === 1 ? "" : "s"}`
            : null
        ].filter((segment): segment is string => Boolean(segment));

        setStatusMessage(`${statusSegments.join(", ")} ready.`);
      })
      .catch((error: unknown) => {
        if(composerChatRef.current===originChatId)setAttachmentError(error instanceof Error ? error.message : "Failed to prepare image.");
      })
      .finally(() => {
        if(composerChatRef.current===originChatId)setUploadingFiles(false);
      });
  }

  const providerNames: ProviderName[] = ["openai","anthropic","google","grok"];
  const showExplainer = !modelExplainerHidden && (isRoutingSelectionInFlight || hasExplainerData(selectionExplainer));
  const showExplainerPanel = isRoutingSelectionInFlight || explainerOpen;
  const overrideReason =
    !isRoutingSelectionInFlight && selectionExplainer?.override?.applied
      ? selectionExplainer.override?.reason
      : null;
    
    useEffect(() => {
      if (!isRoutingSelectionInFlight && !hasExplainerData(selectionExplainer)) {
        setExplainerOpen(false);
      }
    }, [isRoutingSelectionInFlight, selectionExplainer]);
    
    useEffect(() => {
      let timeout: ReturnType<typeof setTimeout> | null = null;
      
      if (!isRoutingSelectionInFlight && hasExplainerData(selectionExplainer)) {
        // Give 1.5s to read the "Why this model" details, then hide
        timeout = setTimeout(() => setExplainerOpen(false), 3000);
      }
    
      return () => {
        if (timeout) clearTimeout(timeout);
      };
    }, [isRoutingSelectionInFlight, selectionExplainer]);          
  
    function handleModelExplainerVisibility(nextHidden: boolean) {
      setModelExplainerHidden(nextHidden);
      if (nextHidden) {
        setExplainerOpen(false);
      }

    if (typeof window !== "undefined") {
      window.localStorage.setItem(MODEL_EXPLAINER_HIDDEN_STORAGE_KEY, String(nextHidden));
    }
  }

  async function handleDownload(imageUrl: string, filename: string) {
    try {
      const response = await fetch(imageUrl);
      if (!response.ok) {
        throw new Error(`Image download failed with status ${response.status}`);
      }

      const imageBlob = await response.blob();
      const blobUrl = URL.createObjectURL(imageBlob);

      const link = document.createElement("a");
      link.href = blobUrl;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);

      URL.revokeObjectURL(blobUrl);
    } catch {
      window.open(imageUrl, "_blank", "noopener,noreferrer");
    }
  }

  return (
    <div className="relative flex h-full min-h-0 w-full flex-1 flex-col overflow-hidden bg-gradient-to-b from-white/[0.02] via-transparent to-black/10">
      <header aria-label="Conversation header" className="conversation-header flex shrink-0 items-center gap-2 border-b border-white/[0.07] px-2 pb-2 pt-[max(0.5rem,env(safe-area-inset-top))] sm:px-6 sm:py-3">
        {workspaceNavigation && <button type="button" aria-label="Open navigation" aria-haspopup="dialog" aria-controls="mobile-navigation"
          onClick={() => window.dispatchEvent(new Event("katie:open-navigation"))}
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-zinc-400 hover:bg-white/5 hover:text-white lg:hidden">
          <svg aria-hidden="true" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.5"><path d="M4 7h16M4 12h12M4 17h16" /></svg>
        </button>}
        <div className="min-w-0 flex-1 px-1">
          <h2 className="truncate text-[15px] font-semibold tracking-tight text-zinc-100 sm:text-lg" title={activeChatTitle}>{activeChatTitle || "New conversation"}</h2>
          <p className="truncate text-xs text-zinc-500">With {activeActorName || "Katie"}</p>
        </div>
        {conversationActions}
        <button type="button" aria-label="Conversation settings" aria-haspopup="dialog" aria-expanded={statusRailOpen} aria-controls="katie-status-rail"
          onClick={() => onOpenSettings ? onOpenSettings() : window.dispatchEvent(new CustomEvent("katie:open-model-controls", {detail:{chatId}}))}
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-white/10 bg-white/[0.025] text-zinc-300 hover:bg-white/10 focus-visible:ring-2 focus-visible:ring-emerald-400">
          <svg aria-hidden="true" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.5"><path d="M4 7h16M4 17h16"/><circle cx="9" cy="7" r="2.5" fill="#121316"/><circle cx="15" cy="17" r="2.5" fill="#121316"/></svg>
        </button>
      </header>
      {conversationWork}

      {modelControlsMount ? createPortal(
        <section id="model-controls" aria-label="Model selection and display settings" className="space-y-3 rounded-xl border border-white/10 bg-white/[0.025] p-3 text-xs text-zinc-300">
          <div className="flex flex-wrap items-center gap-3">
              {!managedAgentId && (
                <button type="button"
                  aria-label="Calibrate memory"
                  aria-controls="chat-memory-calibration"
                  aria-expanded={showMemoryCalibration}
                  onClick={() => setShowMemoryCalibration(open => !open)}
                  className="inline-flex min-h-11 items-center rounded-xl border border-white/15 bg-white/[0.05] px-3 text-[11px] font-medium text-zinc-200 hover:bg-white/10 focus-visible:ring-2 focus-visible:ring-emerald-500">
                  Memory {showMemoryCalibration ? "▴" : "▾"}
                </button>
              )}
              <ReviewModeControl
                key={actorId}
                actorId={actorId}
                actorName={activeActorName}
                managed={Boolean(managedAgentId)}
              />
          </div>
      {showMemoryCalibration && !managedAgentId && (
        <section id="chat-memory-calibration" aria-label="Long-term memory calibration"
          className="min-w-0 rounded-xl border border-white/10 bg-zinc-950/95 p-3">
          <div className="mx-auto max-w-4xl">
            <MemoryCalibration key={actorId+":"+chatId} actorId={actorId} actorName={activeActorName} chatId={chatId} inChat />
          </div>
        </section>
      )}

          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-zinc-100">Model selection</h3>
            <button type="button" aria-expanded={showModelControls} aria-controls="model-selection-fields"
              onClick={() => setShowModelControls(value => !value)}
              className="min-h-9 rounded-lg px-2 text-xs text-zinc-300 underline focus-visible:ring-2 focus-visible:ring-emerald-500">{showModelControls ? "Collapse" : "Expand"}</button>
          </div>
          {showModelControls ? <div id="model-selection-fields" className="space-y-3">
            <fieldset className="space-y-1">
              <legend className="mb-1 font-semibold">Routing</legend>
              <label className="flex min-h-9 items-center gap-2"><input type="radio" name={`routing-choice-${chatId}`} checked={!manualMode}
                onChange={() => {setManualMode(false);setSelectedOverride(null);}} />Choose automatically</label>
              <label className="flex min-h-9 items-center gap-2"><input type="radio" name={`routing-choice-${chatId}`} checked={manualMode}
                onChange={() => setManualMode(true)} />Select a model manually</label>
            </fieldset>
            {!manualMode ? <RoutingPreferenceControls preferences={routingPreferences} /> : <div className="space-y-3">
              <label className="block space-y-1">
                <span className="block text-zinc-400">Provider</span>
                <select aria-label="Model provider" value={manualProvider}
                  onChange={event => {setManualProvider(event.target.value as ProviderName);setSelectedOverride(null);}}
                  className="min-h-10 w-full min-w-0 rounded-lg border border-white/10 bg-zinc-950 px-2 text-sm text-zinc-100">
                  {providerNames.map(name => <option key={name} value={name}>{name === "openai" ? "OpenAI" : name === "anthropic" ? "Anthropic" : name === "google" ? "Google" : "Grok"}</option>)}
                </select>
              </label>
              <label className="block space-y-1">
                <span className="block text-zinc-400">Model</span>
                <select aria-label={`Answering model for ${manualProvider}`}
                  value={selectedOverride?.providerName === manualProvider ? selectedOverride.modelId : ""}
                  onChange={event => setSelectedOverride(event.target.value ? {providerName: manualProvider,modelId:event.target.value} : null)}
                  className="min-h-10 w-full min-w-0 rounded-lg border border-white/10 bg-zinc-950 px-2 text-sm text-zinc-100">
                  <option value="">Select a model</option>
                  {(availableModels[manualProvider] ?? []).map(modelId => <option key={modelId} value={modelId}>{modelId}</option>)}
                </select>
              </label>
              <p className="text-[11px] leading-4 text-zinc-500">{selectedOverride ? "Manual selection takes priority for the next response." : "Select a model to activate the override; Katie routes automatically until then."}</p>
            </div>}
            <details className="rounded-lg border border-white/10 p-2.5">
              <summary className="cursor-pointer font-semibold">Display options</summary>
              <div className="mt-2 space-y-2">
                <label className="flex min-h-9 items-center gap-2"><input type="checkbox" checked={!modelExplainerHidden}
                  onChange={event => handleModelExplainerVisibility(!event.target.checked)} aria-label="Show model selection explainer" />Model explainer</label>
                <label className="flex min-h-9 items-center gap-2"><input type="checkbox" checked={showLiveReasoningExplainer}
                  onChange={event => handleLiveReasoningVisibility(event.target.checked)} aria-label="Show live processing activity" />Live activity</label>
              </div>
            </details>
          </div> : null}
              {showExplainer ? (
                <div
                  ref={explainerContainerRef}
                  className="relative min-w-0"
                  onMouseEnter={() => {
                    if (typeof window !== "undefined" && window.matchMedia("(hover: hover) and (pointer: fine)").matches) {
                      setExplainerOpen(true);
                    }
                  }}
                  onMouseLeave={() => {
                    if (typeof window !== "undefined" && window.matchMedia("(hover: hover) and (pointer: fine)").matches) {
                      setExplainerOpen(false);
                    }
                  }}
                >
                  <div className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.04] pl-2.5 pr-1 py-1 text-[11px] text-zinc-300">
                    <button
                      type="button"
                      onClick={() => setExplainerOpen((current) => !current)}
                      className="inline-flex items-center gap-1 rounded-full px-1 text-left text-zinc-300 hover:text-zinc-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500"
                      aria-expanded={explainerOpen}
                      aria-controls="model-selection-explainer"
                      aria-label="Open model selection explainer"
                    >
                      <span className="truncate">
                        {isRoutingSelectionInFlight
                          ? "Model: Selecting best model…"
                          : `Model: ${selectionExplainer?.selected_provider ?? meta?.provider ?? "unknown"} / ${selectionExplainer?.selected_model ?? meta?.model ?? "Unknown"} · Why?`}
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleModelExplainerVisibility(true)}
                      className="rounded-full border border-white/10 bg-white/[0.05] px-1.5 py-0.5 text-[10px] text-zinc-400 transition hover:text-zinc-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500"
                      aria-label="Hide model selection explainer"
                    >
                      Hide
                    </button>
                  </div>
                  {showExplainerPanel ? (
                    <div
                      id="model-selection-explainer"
                      role="dialog"
                      aria-label="Model selection explainer details"
                      className="mt-2 w-full rounded-2xl border border-white/10 bg-zinc-950/95 p-3 text-xs text-zinc-300 shadow-[0_18px_48px_rgba(0,0,0,0.45)] backdrop-blur"
                    >
                      {isRoutingSelectionInFlight || !selectionExplainer ? (
                        <div className="space-y-2">
                          <div className="rounded-xl border border-white/10 bg-white/[0.03] p-2.5">
                            <p className="font-semibold text-zinc-100">Selecting best model…</p>
                            <p className="mt-1 text-[11px] text-zinc-400">Routing request and preparing explainer.</p>
                            <div className="mt-2 space-y-1.5">
                              <div className="h-2.5 w-44 animate-pulse rounded bg-white/10" />
                              <div className="h-2.5 w-56 animate-pulse rounded bg-white/10" />
                              <div className="h-2.5 w-36 animate-pulse rounded bg-white/10" />
                            </div>
                          </div>
                        </div>
                      ) : (
                        <div className="space-y-2">
                          <div className="rounded-xl border border-white/10 bg-white/[0.03] p-2.5">
                            <p className="font-semibold text-zinc-100">Why this model</p>
                            <p className="mt-1 text-[11px] text-zinc-400">
                              {selectionExplainer.selected_provider ?? "unknown"} / {selectionExplainer.selected_model ?? "unknown"}
                            </p>
                            {selectionExplainer.summary ? <p className="mt-1 text-zinc-300">{selectionExplainer.summary}</p> : null}
                          </div>

                          <div className="grid grid-cols-2 gap-2 text-[11px]">
                            <p className="rounded-lg border border-white/10 bg-white/[0.02] px-2 py-1.5 text-zinc-400">
                              Intent: <span className="text-zinc-200">{formatIntentLabel(selectionExplainer.intent?.label)}</span>
                            </p>
                            <p className="rounded-lg border border-white/10 bg-white/[0.02] px-2 py-1.5 text-zinc-400">
                              Score: <span className="text-zinc-200">{selectionExplainer.top_candidate_score ?? "—"}</span>
                            </p>
                          </div>

                          {selectionExplainer.preference_profile_applied ? (
                            <p className="rounded-lg border border-white/10 bg-white/[0.02] px-2 py-1.5 text-[11px] text-zinc-300">
                              {selectionExplainer.preference_profile_applied}
                            </p>
                          ) : null}

                          {selectionExplainer.top_factors?.length ? (
                            <div className="space-y-1.5">
                              <p className="text-[11px] font-medium uppercase tracking-wide text-zinc-500">Key reasons</p>
                              <ul className="space-y-1.5">
                                {selectionExplainer.top_factors.slice(0, 5).map((factor, index) => (
                                  <li
                                    key={`${factor.label}-${index}`}
                                    className="rounded-lg border border-white/10 bg-white/[0.02] px-2 py-1.5 transition-opacity duration-300"
                                    style={{ transitionDelay: `${index * 45}ms` }}
                                  >
                                    <div className="flex items-center justify-between gap-2">
                                      <span className="truncate text-zinc-300">{factor.label}</span>
                                      <span className="font-mono text-zinc-200">{formatSignedDelta(factor.delta)}</span>
                                    </div>
                                    {factor.detail ? <p className="mt-1 text-[11px] text-zinc-500">{factor.detail}</p> : null}
                                  </li>
                                ))}
                              </ul>
                            </div>
                          ) : null}

                          {selectionExplainer.top_candidates?.length ? (
                            <div className="space-y-1.5">
                              <p className="text-[11px] font-medium uppercase tracking-wide text-zinc-500">Top alternatives</p>
                              <ul className="space-y-1.5">
                                {selectionExplainer.top_candidates.slice(0, 3).map((candidate, index) => (
                                  <li key={`${candidate.provider}-${candidate.model}-${index}`} className="rounded-lg border border-white/10 bg-white/[0.02] px-2 py-1.5">
                                    <p className="text-zinc-200">{candidate.provider ?? "unknown"} / {candidate.model ?? "unknown"}</p>
                                    <p className="text-[11px] text-zinc-500">{candidate.why_not_selected ?? "Valid alternative."}</p>
                                  </li>
                                ))}
                              </ul>
                            </div>
                          ) : null}

                          <div className="flex flex-wrap gap-1.5 pt-1">
                            <span className="rounded-full border border-white/10 bg-white/[0.02] px-2 py-0.5 text-[10px] text-zinc-400">
                              {selectionExplainer.selected_source === "llm-primary" ? "routing: llm-primary" : "routing: deterministic-fallback"}
                            </span>
                            {selectionExplainer.hard_rule_applied ? (
                              <span className="rounded-full border border-amber-400/30 bg-amber-500/10 px-2 py-0.5 text-[10px] text-amber-200">
                                hard rule: {selectionExplainer.hard_rule_applied}
                              </span>
                            ) : null}
                            {selectionExplainer.fallback_used ? (
                              <span className="rounded-full border border-indigo-400/30 bg-indigo-500/10 px-2 py-0.5 text-[10px] text-indigo-200">
                                fallback used{selectionExplainer.fallback_reason ? ` · ${selectionExplainer.fallback_reason}` : ""}
                              </span>
                            ) : null}
                          </div>
                        </div>
                      )}
                      {overrideReason ? <p className="mt-2 text-amber-200/90">Override: {overrideReason}</p> : null}
                    </div>
                  ) : null}
                </div>
              ) : null}
        </section>,modelControlsMount
      ) : null}

      {attachmentSaveError&&<p role="alert" className="px-5 text-xs text-amber-200">Attachments are retained for this session; browser storage could not save them for refresh.</p>}

{chatId && chatId!=='e53defeb-16eb-457e-aa07-435141165ee8' && !managedAgentId ? <LifecycleOwnerApproval key={chatId} chatId={chatId} onCommitted={()=>setGameTrialRefresh(value=>value+1)} /> : null}

      <details name={`conversation-context-${chatId}`} className="conversation-approval-tray min-h-0 max-h-[28%] shrink-0 overflow-y-auto overscroll-contain border-b border-amber-400/20">
        <summary className="sticky top-0 z-10 flex min-h-11 cursor-pointer list-none items-center gap-2 bg-zinc-950 px-4 text-xs text-amber-100 sm:px-6 [&::-webkit-details-marker]:hidden">
          <span className="rounded-full bg-amber-400/15 px-2 py-1 font-medium text-amber-200">Needs you</span>
          <span className="flex-1">Review approvals</span><span aria-hidden="true">⌄</span>
        </summary>
      <section
        role="region"
        aria-label="Project approvals and recovery"
        tabIndex={0}
        className="conversation-approvals min-h-0 touch-pan-y px-3 sm:px-6"
        style={{ WebkitOverflowScrolling: "touch" }}
      >
        <div id="katie-mission-approvals" />
      {spendingApprovalEnabled && !managedAgentId && <div id="katie-inline-spending-approval" className="shrink-0" />}
      {spendingApprovalEnabled && !managedAgentId && !spendingApprovalHostedExternally && <StandaloneUsage inlinePendingOnly actorId={actorId} chatId={chatId} />}
        {chatId && !managedAgentId ? <Task4aContinuationOwnerApproval key={'task4a:'+chatId} chatId={chatId} /> : null}
        {chatId && !managedAgentId ? <Task4aSavedSpecificationRecovery key={'task4a-spec:'+chatId} chatId={chatId} /> : null}
        {chatId && !managedAgentId ? <Task4aSuccessorOwnerApproval key={'task4a-successor:'+chatId} chatId={chatId} /> : null}
        {chatId && !managedAgentId ? <Task4aNativeRecoveryApproval key={'task4a-native:'+chatId} chatId={chatId} /> : null}
        {chatId && !managedAgentId ? <Task4aBlockedDispatchOwnerApproval key={'task4a-blocked-dispatch:'+chatId} chatId={chatId} /> : null}
        {chatId && !managedAgentId ? <Task4aFailedDispatchRecoveryApproval key={'task4a-failed-dispatch:'+chatId} chatId={chatId} /> : null}
        {chatId && !managedAgentId ? <Task4aPostpaidContinuationApproval key={'task4a-postpaid:'+chatId} chatId={chatId} /> : null}
        {organizationApproval?.chatId===chatId && !managedAgentId ? (
          <ProjectOrganizationApproval offer={organizationApproval.offer} disabled={loading}
            onRefresh={()=>setGameTrialRefresh(value=>value+1)} />
        ):null}
        {resourceRecovery?.chatId===chatId && !managedAgentId ? (
          <DeveloperResourceCard proposal={resourceRecovery.proposal}
           pending={projectApprovalPending||loading} error={projectApprovalError}
           onApprove={(hash,ceiling,hours)=>{void approveRecovery(hash,ceiling,hours);}}/>
        ):null}
        {directorRecovery?.chatId===chatId && !managedAgentId ? (
          <DirectorRecoveryControl key={actorId+':'+chatId} recovery={directorRecovery.offer}
            onRefresh={()=>setGameTrialRefresh(value=>value+1)} />
        ):null}
        {gameTrial?.chatId===chatId && !managedAgentId ? (
          <aside className="mx-3 my-2 rounded-xl border border-white/20 p-3">
            <button type="button" className="min-h-11 font-semibold" disabled={projectApprovalPending||loading} onClick={()=>void controlGameTrial()}>
              {gameTrial.mode==='start'?'Start the two-hour tic-tac-toe trial':'Stop the tic-tac-toe trial'}
            </button>
            {projectApprovalError && <p role="alert">{projectApprovalError}</p>}
          </aside>
        ):null}
        {projectApproval?.chatId===chatId && !managedAgentId ? (
          <ProjectApprovalCard
            approval={projectApproval.approval}
            pending={projectApprovalPending || loading}
            error={projectApprovalError}
            onApprove={(hash)=>{void approveProject(hash);}}
            onRequestChanges={requestProjectChanges}
          />
        ) : null}
      </section>
      </details>

      {statusRailOpen && statusMount ? createPortal(
        <div className="space-y-2 text-xs" aria-live="polite">
          <p className="font-medium text-zinc-200">{loading ? (statusMessage || "Thinking / streaming updates") : (statusMessage || "Idle")}</p>
          {imageObservationStages.length > 0 && <ul aria-label="Image analysis stages" className="space-y-1 text-zinc-400">{imageObservationStages.map((stage,index)=><li key={`${index}:${stage}`}>{stage}</li>)}</ul>}
          {(loading || collaborationActivity.length > 0 || reasoningPopupVisible) && <ReasoningExplainerPanel loading={loading} state={reasoningState} statusMessage={statusMessage} processingActivity={processingActivity} collaborationActive={collaborationActive} collaborationActivity={collaborationActivity} collaborationSummary={collaborationSummary} onClose={() => { setReasoningPopupVisible(false); setReasoningPopupDismissed(true); }} />}
        </div>, statusMount
      ) : null}
      {!statusRailOpen && showLiveReasoningExplainer && loading ? (
        <button type="button" onClick={() => onOpenSettings ? onOpenSettings("activity") : window.dispatchEvent(new CustomEvent("katie:open-model-controls",{detail:{chatId}}))}
          className="flex min-h-9 shrink-0 items-center gap-2 px-4 text-left text-xs text-zinc-400 sm:px-6" aria-label="Open activity details">
          <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" aria-hidden="true" />
          <span>{/review/i.test(statusMessage) ? "Reviewing your answer…" : /upload/i.test(statusMessage) ? "Uploading your attachments…" : "Working on your request…"}</span>
          <span aria-hidden="true" className="ml-auto">›</span>
        </button>
      ) : null}

      <section
        aria-label="Conversation messages"
        ref={messagesContainerRef}
        onScroll={event => {
          const container = event.currentTarget;
          readerNearBottomRef.current = container.scrollHeight - container.clientHeight - container.scrollTop < 260;
          if (container.scrollTop < 120 && hasOlderHistory && !historyRequestInFlight.current) {
            void loadOlderHistory();
          }
        }}
        className="relative min-h-0 flex-1 space-y-3 overflow-y-auto px-3 py-3 pb-5 overscroll-contain sm:space-y-5 sm:px-6 sm:py-5 sm:pb-6"
      >
        {isHydratingMessages ? (
          <div className="max-w-2xl rounded-[28px] border border-white/10 bg-white/[0.035] p-6 shadow-[0_20px_60px_rgba(0,0,0,0.18)] backdrop-blur-sm">
            <p className="text-sm font-medium text-zinc-200">Loading saved thread…</p>
            <p className="mt-2 text-sm leading-6 text-zinc-500">Restoring this conversation.</p>
          </div>
        ) : messages.length === 0 ? (
          <div className="max-w-2xl rounded-[28px] border border-white/10 bg-white/[0.035] p-6 shadow-[0_20px_60px_rgba(0,0,0,0.18)] backdrop-blur-sm">
            <p className="text-sm font-medium text-zinc-200">What would you like to get done?</p>
            <p className="mt-2 text-sm leading-6 text-zinc-500">
              Describe the outcome you need, or ask a question.
            </p>
          </div>
        ) : null}
        {hasOlderHistory || loadingOlderHistory || olderHistoryError ? (
          <div className="flex justify-center py-1 text-xs text-zinc-400" role="status">
            {loadingOlderHistory ? "Loading older messages…" :
              olderHistoryError ? <button type="button" onClick={() => void loadOlderHistory()} className="underline">Retry loading older messages</button> :
              <button type="button" onClick={() => void loadOlderHistory()} className="underline">Load older messages</button>}
          </div>
        ) : null}
        {messages.slice(-visibleHistoryCount).map((message) => (
          <div
            key={message.id} id={`message-${message.id}`}
            className={[
              "max-w-4xl overflow-hidden rounded-2xl border px-3 py-3 text-[15px] shadow-[0_14px_36px_rgba(0,0,0,0.16)] backdrop-blur-sm sm:w-full sm:rounded-[24px] sm:px-5 sm:py-4 sm:text-sm sm:shadow-[0_20px_60px_rgba(0,0,0,0.18)]",
              message.role === "user"
                ? "ml-auto w-[92%] border-emerald-400/20 bg-gradient-to-br from-emerald-400/14 via-emerald-500/8 to-sky-500/10 sm:w-full"
                : "w-full border-white/10 bg-white/[0.035]"
            ].join(" ")}
          >
            <div className="mb-2 flex items-center justify-between gap-2 sm:mb-3 sm:items-start">
              <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
                <p className="text-[11px] font-semibold uppercase tracking-[0.24em] text-zinc-400">
                  {message.role === "assistant" ? activeActorName || "Katie" : "You"}
                </p>
                {message.role === "assistant" && message.model && (
                  <span className="min-w-0 break-all text-[11px] text-zinc-500" aria-label={`Model: ${message.model}`}>{message.model}</span>
                )}
                {message.createdAt && !Number.isNaN(Date.parse(message.createdAt)) ? (
                  <time
                    dateTime={message.createdAt}
                    title={new Date(message.createdAt).toISOString()}
                    className="text-[11px] tabular-nums text-zinc-500"
                  >
                    <span className="sm:hidden">{new Intl.DateTimeFormat(undefined, { timeStyle: "short" }).format(new Date(message.createdAt))}</span>
                    <span className="hidden sm:inline">{new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(new Date(message.createdAt))}</span>
                  </time>
                ) : null}
              </div>
              <div className="flex items-center gap-1">
              <button type="button" aria-label={`Reply to ${message.role} message`} onClick={() => {
                setReplyTo({id:message.id,role:message.role,content:message.content});
                requestAnimationFrame(()=>textareaRef.current?.focus());
              }} className="rounded-lg border border-white/10 px-2 py-1 text-[11px] text-zinc-300 hover:bg-white/10">Reply</button>
              {message.role === "assistant" && !managedAgentId && message.content.trimStart().startsWith("#") && (
                <button type="button" disabled={loading}
                  aria-label="Export this saved response as Word and PDF"
                  onClick={() => {
                    setReplyTo({id:message.id,role:message.role,content:message.content});
                    setInput(SAVED_DOCUMENT_EXPORT_PROMPT);
                    resetComposerInput(version=>version+1);
                    requestAnimationFrame(()=>textareaRef.current?.focus());
                  }}
                  className="shrink-0 rounded-lg border border-sky-400/25 px-2 py-1 text-[11px] text-sky-300 hover:bg-sky-400/10 disabled:opacity-40">Word/PDF</button>
              )}
              <button
                type="button"
                onClick={() =>
                  void handleCopyMessage(message.id, message.content ?? "")
                }
                className="shrink-0 rounded-lg border border-white/10 bg-white/[0.03] px-2 py-1 text-[10px] font-medium text-zinc-400 transition hover:border-white/20 hover:bg-white/[0.06] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 sm:rounded-xl sm:px-2.5 sm:py-1.5 sm:text-[11px]"
              >
                {copiedMessageId === message.id ? "Copied" : "Copy"}
              </button>
              <button type="button" onClick={() => { setDeleteFailure(null); setDeleteCandidate(message.id); }} disabled={loading || deletingMessageId !== null} aria-label={`Delete ${message.role} message`} className="shrink-0 rounded-lg border border-red-500/25 px-2 py-1 text-[11px] text-red-300 hover:bg-red-500/10 disabled:opacity-40">{deletingMessageId === message.id ? "Deleting…" : "Delete"}</button></div>
            </div>
            {message.role === "assistant" &&
            message.content.startsWith("[Katie video analysis pending:") ? (() => {
              const id = message.content.match(/pending: ([a-f0-9-]{36})/i)?.[1];
              const job = id ? videoProgress[id] : undefined;
              const label = job?.stage === "qwen_queued" ? "Qwen is waiting for a RunPod worker." :
                job?.stage === "qwen_analyzing" ? "Qwen is analyzing the video." :
                job?.stage === "grok_queued" ? "Grok fallback is queued." :
                job?.stage === "grok_analyzing" ? "Grok is analyzing recovered frames." :
                job?.stage === "delivering" ? "Analysis finished; saving your answer." :
                "Checking the video processing queue.";
              return <div role="status" aria-live="polite"
                className="mb-4 rounded-xl border border-sky-400/25 bg-sky-400/10 p-3 text-sm text-sky-100">
                <div className="flex items-center gap-2 font-semibold">
                  <span aria-hidden="true" className="h-2.5 w-2.5 animate-pulse rounded-full bg-sky-400" />
                  Katie is still working on your video
                </div>
                <p className="mt-1">{label}</p>
                <p className="mt-1 text-xs text-sky-100/70">
                  {job ? "Elapsed: " + Math.floor(job.elapsedSeconds / 60) + " min · " +
                    job.completedCount + "/" + job.videoCount + " Qwen analyses completed" :
                    "Waiting for live status"}
                  {" · Checking every 7 seconds"}
                </p>
              </div>;
            })() : null}
            {message.content ? (
              message.role === "assistant" ? (
                <ProjectUpdateMessage content={message.content}>
                <div className="break-words text-zinc-100/95">
                  {!(message.presentation?.blocks.some(block => block.type === "markdown")) &&
                    <MemoizedAssistantMarkdown>{message.content}</MemoizedAssistantMarkdown>}
                  {message.presentation && <StructuredResponseView response={message.presentation} assets={message.assets} actorId={actorId} chatId={message.chatId} messageId={message.id} onDownload={url => void handleDownload(url, `katie-generated-${Date.now()}.png`)} ordered={message.presentation.blocks.some(block => block.type === "markdown")} />}
                </div>
                </ProjectUpdateMessage>
              ) : (
                <p className="whitespace-pre-wrap break-words leading-7 text-zinc-100/95">{message.content}</p>
              )
            ) : null}
            {message.role === "assistant" && message.id && <MemoizedMessageReactions actorId={actorId} chatId={chatId} messageId={message.id} disabled={loading || Boolean(managedAgentId)} onReaction={onMessageReaction} />}
            {message.attachments?.length ? (
              <ul aria-label="Referenced files" className="mt-3 flex flex-wrap gap-2 text-xs text-zinc-300">
                {message.attachments.map(file => (
                  <li key={file.id} title={file.fileName} className="max-w-full truncate rounded-lg border border-white/10 bg-white/5 px-2 py-1">
                    📎 {file.fileName}
                  </li>
                ))}
              </ul>
            ) : null}
            {message.assets
              ?.filter((asset, index) => asset.type === "image" && !message.presentation?.blocks.some(block => block.type === "media" && block.assetIndex === index))
              .map((asset) => (
                <div key={asset.url} className="group relative mt-4">
                  <div className="relative h-80 w-full overflow-hidden rounded-[22px] border border-white/10 bg-black/20">
                    <Image
                      src={asset.url}
                      alt="Generated asset"
                      fill
                      sizes="(max-width: 768px) 100vw, 768px"
                      className="object-contain"
                      unoptimized
                    />
                  </div>
                  {message.role === "assistant" ? (
                    <button
                      type="button"
                      aria-label={`Use generated image ${(message.assets?.indexOf(asset) ?? 0) + 1} from this message`}
                      aria-pressed={replyTo?.id === message.id && replyTo.imageIndex === message.assets?.indexOf(asset)}
                      onClick={() => setReplyTo({id:message.id,role:message.role,content:message.content,
                        imageIndex:message.assets?.indexOf(asset) ?? 0})}
                      className="mt-2 rounded-lg border border-white/20 px-3 py-1.5 text-xs hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500"
                    >Use this image in my next message</button>
                  ) : null}
                  {message.role === "assistant" ? (
                    <RememberFaceControl
                      actorId={actorId}
                      chatId={message.chatId}
                      messageId={message.id}
                      assetIndex={message.assets?.indexOf(asset) ?? 0}
                    />
                  ) : null}
                  <button
                    type="button"
                    onClick={() =>
                      void handleDownload(
                        asset.url,
                        `katie-generated-${Date.now()}.png`,
                      )
                    }
                    className="absolute right-3 top-3 rounded-xl border border-white/10 bg-zinc-950/80 px-3 py-1.5 text-xs font-medium text-white opacity-0 transition-opacity hover:bg-zinc-900 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 group-hover:opacity-100"
                  >
                    Download
                  </button>
                </div>
              ))}
          </div>
        ))}
        {loading && !answerDisplayed && (
          <div
            aria-label="Katie response progress"
            aria-busy="true"
            className={`${streamingAnswer ? "w-full max-w-4xl" : "w-fit max-w-full"} rounded-[24px] border border-white/10 bg-white/[0.04] px-4 py-3 text-sm text-zinc-300 shadow-[0_20px_60px_rgba(0,0,0,0.18)] backdrop-blur-sm sm:px-5 sm:py-4`}
          >
            <div className="flex items-center gap-3">
              <div className="h-4 w-4 shrink-0 animate-spin rounded-full border-2 border-emerald-400 border-t-transparent" />
              <p className="min-w-0 italic text-zinc-400">
                {streamingAnswer
                  ? "Katie is responding…"
                  : uploadingFiles
                    ? "Uploading attachments..."
                    : statusMessage ||
                      `${streamingModel ?? selectedOverride?.modelId ?? "Master Router"} is thinking...`}
              </p>
            </div>
            {processingActivity.length > 1 && !streamingAnswer ? (
              <ol aria-label="Katie live processing activity" className="mt-2 space-y-1 border-t border-white/10 pt-2 text-xs text-zinc-400">
                {processingActivity.slice(-3).map((step,index) => (
                  <li key={index} className="flex gap-2">
                    <span className="text-emerald-400" aria-hidden="true">•</span>
                    <span>{step.message}</span>
                  </li>
                ))}
              </ol>
            ) : null}
            {streamingAnswer ? (
              <div aria-label="Streaming assistant response" className="mt-3 border-t border-white/10 pt-3 text-zinc-100/95">
                <AssistantMarkdown>{streamingAnswer}</AssistantMarkdown>
              </div>
            ) : null}
          </div>
        )}
        {loading && answerDisplayed ? (
          <p role="status" className="max-w-4xl px-2 py-1 text-xs text-zinc-400">
            {statusMessage || "Saved reply delivered; finalizing request records."}
          </p>
        ) : null}
        <div className="pointer-events-none sticky bottom-3 z-10 ml-auto hidden w-fit flex-col gap-2 pr-1 sm:bottom-4 sm:flex">
          <button
            type="button"
            onClick={scrollToTop}
            className="pointer-events-auto flex h-10 w-10 items-center justify-center rounded-full border border-white/10 bg-zinc-950/80 text-sm text-zinc-200 shadow-[0_14px_30px_rgba(0,0,0,0.3)] backdrop-blur transition hover:border-white/20 hover:bg-zinc-900/90 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500"
            aria-label="Scroll to top"
          >
            ↑
          </button>
          <button
            type="button"
            onClick={scrollToBottom}
            className="pointer-events-auto flex h-10 w-10 items-center justify-center rounded-full border border-white/10 bg-zinc-950/80 text-sm text-zinc-200 shadow-[0_14px_30px_rgba(0,0,0,0.3)] backdrop-blur transition hover:border-white/20 hover:bg-zinc-900/90 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500"
            aria-label="Scroll to bottom"
          >
            ↓
          </button>
        </div>
        <div ref={messagesEndRef} />
      </section>


      {accountingResumeFailure && <p role="alert" className="mx-3 mb-2 rounded-xl border border-amber-400/30 bg-amber-500/10 px-3 py-2 text-sm text-amber-100 sm:mx-6">{accountingResumeFailure}</p>}
      {failoverNotice && (
        <p role="status" className="mx-3 mb-2 rounded-xl border border-amber-400/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-100 sm:mx-6">
          {failoverNotice}
        </p>
      )}
      {managedAgentId && <p className="border-t border-white/10 px-4 py-3 text-sm text-zinc-300">This is a managed agent workspace. <a href={`/agents?chat=${encodeURIComponent(chatId)}`} className="underline">Open Agents management to continue the saved task.</a></p>}
      {!managedAgentId && <SelfToolsOwnerSession chatId={chatId}
        recoverySignInRequired={Boolean(directorRecovery?.chatId===chatId && directorRecovery.offer.managementRetest?.stage==='retest')} />}
      <form aria-label="Message composer" hidden={Boolean(managedAgentId)} onSubmit={onSubmit} className="chat-composer relative z-10 shrink-0 border-t border-white/10 bg-zinc-950/92 px-2 py-2 pb-[calc(env(safe-area-inset-bottom)+0.5rem)] backdrop-blur-xl sm:bg-transparent sm:px-6 sm:py-4 sm:backdrop-blur-none">
        {draftReady && (draft.error || draft.saving) && <p role="status" className="mb-1 px-2 text-xs text-zinc-500">{draft.error ? "Draft kept in this browser; server save unavailable." : "Saving draft…"}</p>}
        <p className="sr-only" role="status" aria-live="polite">
          {statusMessage}
        </p>
        <div className="composer-extras max-h-[min(24vh,10rem)] overflow-y-auto overscroll-contain">
        {replyTo && <div className="mb-2 flex items-start justify-between gap-2 rounded-xl border border-sky-400/20 bg-sky-400/5 px-3 py-2 text-xs text-zinc-300">
          <div className="min-w-0"><span className="font-semibold text-sky-200">Replying to {replyTo.role === "assistant" ? activeActorName : "your message"}{replyTo.imageIndex !== undefined ? ` — image ${replyTo.imageIndex + 1}` : ""}</span><p className="mt-1 line-clamp-2 break-words">{replyTo.content.slice(0,260)}</p></div>
          <button type="button" aria-label="Cancel reply" onClick={()=>setReplyTo(null)} className="shrink-0 rounded px-2 py-1 hover:bg-white/10">✕</button>
        </div>}
        {!hasValidChatSelection ? (
          <p className="mb-3 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-100">
            Open a conversation to send a message.
          </p>
        ) : null}

        {attachmentError && <p role="alert" className="mb-3 text-sm text-amber-200">{attachmentError}</p>}
        {selectedImages.length > 0 ? (
          <div className="mb-2 flex gap-2 overflow-x-auto pb-1">
            {selectedImages.map((image, index) => (
              <div
                key={`${image.preview.slice(0, 32)}-${index}`}
                className="relative h-20 w-20 shrink-0 overflow-hidden rounded-2xl border border-white/10 bg-white/[0.04]"
              >
                <Image
                  src={image.preview}
                  alt={`Selected image ${index + 1}`}
                  fill
                  sizes="96px"
                  className="object-cover"
                  unoptimized
                />
                <button
                  type="button"
                  onClick={() => {
                    setSelectedImages((current) =>
                      current.filter(
                        (_, currentIndex) => currentIndex !== index,
                      ),
                    );
                  }}
                  className="absolute right-1.5 top-1.5 rounded-full bg-red-500/90 px-1.5 py-0.5 text-xs text-white shadow-lg"
                >
                  ✕
                </button>
              </div>
            ))}
          </div>
        ) : null}

        {selectedFiles.length > 0 ? (
          <ul
            className="mb-4 space-y-2 rounded-2xl border border-white/10 bg-white/[0.03] px-4 py-3 text-xs text-zinc-400"
            aria-live="polite"
          >
            {selectedFiles.map((file, index) => (
              <li key={`${file.name}-${index}`} className="flex items-center justify-between gap-3">
                <span className="min-w-0 truncate">📄 {file.name}</span>
                <button
                  type="button"
                  aria-label={`Remove ${file.name}`}
                  onClick={() => {
                    setSelectedFiles((current) => current.filter((_, currentIndex) => currentIndex !== index));
                    setAttachmentError("");
                  }}
                  className="shrink-0 rounded-full bg-red-500/90 px-1.5 py-0.5 text-xs text-white shadow-lg"
                >
                  ✕
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        {selectedVideos.length > 0 ? (
          <ul
            className="mb-4 space-y-2 rounded-2xl border border-white/10 bg-white/[0.03] px-4 py-3 text-xs text-zinc-400"
            aria-live="polite"
          >
            {selectedVideos.map((file, index) => (
              <li key={`${file.name}-${index}`} className="flex items-center justify-between gap-3">
                <span className="min-w-0 truncate">🎬 {file.name}</span>
                <button
                  type="button"
                  aria-label={`Remove ${file.name}`}
                  onClick={() => {
                    setSelectedVideos((current) => current.filter((_, currentIndex) => currentIndex !== index));
                    setAttachmentError("");
                  }}
                  className="shrink-0 rounded-full bg-red-500/90 px-1.5 py-0.5 text-xs text-white shadow-lg"
                >
                  ✕
                </button>
              </li>
            ))}
          </ul>
        ) : null}

        </div>
        <ChatComposerInput
          key={chatId}
          externalValue={input}
          resetVersion={composerResetVersion}
          currentValueRef={composerValueRef}
          textareaRef={textareaRef}
          onDraftChange={setInput}
          onKeyDown={handleKeyDown}
          onPaste={handlePaste}
          actorName={activeActorName}
          managed={Boolean(managedAgentId)}
          draftReady={draftReady}
          attachmentsReady={attachmentsReady}
          hasAttachments={hasComposerAttachments}
          composerAttachmentsReady={composerAttachmentsReady}
          hasValidChatSelection={hasValidChatSelection}
          loading={loading}
          uploadingFiles={uploadingFiles}
          collaborationActive={collaborationActive}
          routingInFlight={isRoutingSelectionInFlight}
          statusMessage={statusMessage}
          onCancel={handleCancelRequest}
          fileControl={<>
            <input
              ref={fileInputRef}
              type="file"
              multiple
              onChange={handleFileChange}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex h-11 w-11 flex-none items-center justify-center rounded-xl border border-white/10 bg-white/[0.05] p-0 text-sm text-zinc-300 transition active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 sm:w-auto sm:rounded-2xl sm:px-3.5 sm:py-3"
              aria-label="Attach files"
            >
              <svg aria-hidden="true" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.7"><path d="m8 13 6-6a3 3 0 0 1 4 4l-8 8a5 5 0 0 1-7-7l9-9" /></svg>
            </button>
          </>}
          emojiControl={<>
              <div ref={emojiPickerRef} className="absolute bottom-2 right-2 block">
                <button
                  type="button"
                  onClick={handleEmojiToggle}
                  className="flex h-9 w-9 items-center justify-center rounded-xl border border-white/10 bg-white/[0.05] text-base text-zinc-300 transition hover:border-white/20 hover:bg-white/[0.08] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500"
                  aria-label="Insert emoji"
                  aria-expanded={emojiPickerOpen}
                >
                  😊
                </button>
                {emojiPickerOpen ? createPortal(
                  <div ref={emojiPopoverRef} role="dialog" aria-label="Emoji picker" className="emoji-picker-popup fixed left-1/2 z-40 max-w-[calc(100vw-2rem)] -translate-x-1/2 overflow-hidden rounded-2xl border border-white/10 bg-zinc-950 shadow-[0_24px_60px_rgba(0,0,0,0.35)] sm:left-auto sm:right-6 sm:translate-x-0">
                    <EmojiPicker
                      onEmojiClick={handleEmojiSelect}
                      theme={Theme.DARK}
                      emojiStyle={EmojiStyle.NATIVE}
                      previewConfig={{ showPreview: false }}
                      autoFocusSearch={false}
                      lazyLoadEmojis
                      skinTonesDisabled
                      width={320}
                      height="min(400px, calc(var(--workspace-height, 100dvh) * .65))"
                    />
                  </div>, document.body
                ) : null}
              </div>
          </>}
        />
      </form>
      {deleteCandidate && (
        <DeleteConfirmationDialog
          title="Delete message?"
          description="Permanently delete this message? This cannot be undone."
          confirmLabel="Delete message"
          busy={deletingMessageId !== null}
          error={deleteFailure}
          onCancel={() => setDeleteCandidate(null)}
          onConfirm={() => void handleDeleteMessage(deleteCandidate)}
        />
      )}
    </div>
  );
}
