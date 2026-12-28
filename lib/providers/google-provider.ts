import { wireEffort } from "../router/answer-effort";
import { isControlPlanePreparationOnly } from "@/lib/router/control-plane-economics";
import { googleGenerateContent, googleGenerateContentStream } from "./google-transport";
import { planBestAnswerOutputTokens } from "./output-planning";
import { nativeToolTurn } from "./native-tools";
import { assertProviderOutput, inspectGoogleStatus } from "./response-errors";
import { GoogleGenAI, ThinkingLevel as GoogleThinkingLevel } from "@google/genai";
import {
  ChatGenerateParams,
  LlmProvider,
  ProviderResponse,
  ProviderStreamHandlers
} from "@/lib/providers/types";
import { buildMemoryContext } from "@/lib/providers/memory-context";
import { compactImageGenerationContext } from "@/lib/providers/image-generation-context";
import { MATH_EXECUTION_PROTOCOL } from "@/lib/providers/math-execution-protocol";
import { formatAttachmentContext } from "@/lib/providers/attachment-context";
import { getKatieOperationalRealityStatement, getKatieReasoningExplainerStatement } from "@/lib/providers/operational-reality";
import {
  isImageGenerationModel,
  normalizeGoogleModelId,
  supportsThinking
} from "@/lib/providers/google-model-capabilities";

type ThinkingLevelInput = "minimal" | "low" | "medium" | "high";

type GoogleInputPart =
  | { text: string }
  | { fileData: { fileUri: string; mimeType: string } }
  | { inlineData: { mimeType: string; data: string } };


const BEHAVIORAL_DIRECTIVE =
  "Always respond in a conversational style. Use a direct, clear, and action-oriented voice. Be direct and to the point. Clearly state the purpose or opinion upfront. Use straightforward language. Focus on actionable points and clear reasoning.";

function buildSystemInstruction(params: ChatGenerateParams): string {
  if (params.routingJudge) return params.persona;
  return `${MATH_EXECUTION_PROTOCOL}

IDENTITY:
Your name is ${params.name}. ${BEHAVIORAL_DIRECTIVE}

CORE_PERSONA: ${params.persona}

SEMANTIC_MEMORY (Summary):
Below is a summary of past interactions and decisions made.

${params.summary}

EPISODIC_MEMORY (History):
Below is the recent log of this specific conversation.

${buildMemoryContext(params.history)}

${`${getKatieOperationalRealityStatement()}

${getKatieReasoningExplainerStatement()}`}`;
}

function parseThinkingLevel(modelId: string): {
  normalizedModel: string;
  thinkingLevelInput?: ThinkingLevelInput;
} {
  const match = modelId
    .trim()
    .match(/^(.+?)(?:[#:]thinking=(minimal|low|medium|high)|[#:]?(minimal|low|medium|high))$/i);

  if (!match) {
    return { normalizedModel: normalizeGoogleModelId(modelId) };
  }

  const thinkingLevelInput = (match[2] ?? match[3])?.toLowerCase() as ThinkingLevelInput | undefined;
  return {
    normalizedModel: normalizeGoogleModelId(match[1]),
    thinkingLevelInput
  };
}

function toGoogleThinkingLevel(thinkingLevelInput: ThinkingLevelInput): GoogleThinkingLevel {
  switch (thinkingLevelInput) {
    case "minimal":
      return GoogleThinkingLevel.MINIMAL;
    case "low":
      return GoogleThinkingLevel.LOW;
    case "medium":
      return GoogleThinkingLevel.MEDIUM;
    case "high":
      return GoogleThinkingLevel.HIGH;
  }
}

// Google redirects 2.5 Flash to 3.5 Flash-Lite and 2.5 Pro to 3.8 Flash.
// Keep the requested IDs for pricing/replay. Gemini 3 has no off switch,
// and 3.8 rejects MINIMAL, so use each judge's lowest supported level.
function judgeThinkingLevel(model: string): ThinkingLevelInput | undefined {
  switch (model) {
    case "gemini-2.5-flash":
    case "gemini-3.5-flash":
    case "gemini-3.5-flash-lite":
      return "minimal";
    case "gemini-3.8-flash":
    case "gemini-2.5-pro":
    case "gemini-3.1-pro":
    case "gemini-3.1-pro-preview":
    case "gemini-3.1-pro-latest":
    case "gemini-pro-latest":
      return "low";
    default:
      return undefined;
  }
}

function buildGoogleFileParts(params: ChatGenerateParams): GoogleInputPart[] {
  if (!params.attachments?.length) {
    return [];
  }

  return params.attachments
    .filter((attachment): attachment is typeof attachment & { providerRef: { googleFileUri: string } } =>
      Boolean(attachment.providerRef?.googleFileUri) && (attachment.mimeType.startsWith("video/") || attachment.mimeType === "application/pdf")
    )
    .map((attachment) => ({
      fileData: {
        fileUri: attachment.providerRef.googleFileUri,
        mimeType: attachment.mimeType
      }
    }));
}

function findVideoWithoutGoogleRef(params: ChatGenerateParams): string | null {
  const missing = params.attachments?.find(
    (attachment) =>
      (attachment.attachmentKind === "video" || attachment.mimeType.startsWith("video/")) &&
      !attachment.providerRef?.googleFileUri,
  );
  return missing?.fileName ?? null;
}

function buildGoogleImageParts(params: ChatGenerateParams): GoogleInputPart[] {
  if (!params.images?.length) {
    return [];
  }

  return params.images.map((dataUrl) => {
    const [header, base64Data] = dataUrl.split(",");
    const mimeTypeMatch = header.match(/data:(.*?);base64/);
    const mimeType = mimeTypeMatch ? mimeTypeMatch[1] : "image/jpeg";

    return {
      inlineData: {
        mimeType,
        data: base64Data
      }
    };
  });
}

export class GoogleProvider implements LlmProvider {
  name = "google" as const;
  private client: GoogleGenAI;
  private defaultModel = "gemini-3.1-pro";

  constructor(private readonly apiKey: string) {
    this.client = new GoogleGenAI({ apiKey, httpOptions: { retryOptions: { attempts: 1 } } });
  }

  generateToolTurn(params: import("@/lib/tools/types").ToolTurnParams) { return nativeToolTurn("google", this.apiKey, params); }
  async listModels(): Promise<string[]> {
    try {
      const listResponse = await this.client.models.list();
      const modelIds: string[] = [];

      for await (const model of listResponse) {
        if (model.supportedActions?.includes("generateContent") && model.name) {
          modelIds.push(model.name.replace("models/", ""));
        }
      }

      return modelIds;
    } catch (error) {
      console.error("[GoogleProvider] Failed to list models:", error);
      return [];
    }
  }

  async generate(params: ChatGenerateParams): Promise<ProviderResponse> {
    const missingVideoRef = findVideoWithoutGoogleRef(params);
    if (missingVideoRef) {
      throw new Error(`Google video ingestion requires a file URI. Missing reference for \"${missingVideoRef}\".`);
    }

    const parsedModel = parseThinkingLevel(params.modelId ?? this.defaultModel);
    const selectedModel = parsedModel.normalizedModel;
    const effort = wireEffort("google",selectedModel,params);

    const parts: GoogleInputPart[] = [
      { text: params.user },
      ...buildGoogleFileParts(params),
      ...buildGoogleImageParts(params)
    ];
    const contents: Array<{ role: "user"; parts: GoogleInputPart[] }> = [
      {
        role: "user",
        parts
      }
    ];

    // Two structured recovery calls spent over 3900 of 4096 tokens on
    // thoughts, leaving an incomplete decision. Keep the same total cap.
    const structuredRecovery = params.routingJudge && params.routingRecoverySchema && selectedModel === "gemini-3.8-flash";
    const judgeLevel = params.routingJudge && params.routingJudgeV8 ? judgeThinkingLevel(selectedModel) : undefined;
    const thinkingLevelInput = judgeLevel ?? (structuredRecovery ? "low" : supportsThinking(selectedModel)
      ? parsedModel.thinkingLevelInput ?? "medium"
      : undefined);
    const isImageTask = isImageGenerationModel(selectedModel);
    const plannedOutput = isImageTask ? undefined : planBestAnswerOutputTokens(params, selectedModel, "google");
    const attachmentContext = formatAttachmentContext(params.attachments, { userMessage: params.user });
    const baseSystemInstruction = buildSystemInstruction(isImageTask ? compactImageGenerationContext(params) : params);
    const systemInstructionBase = isImageTask
      ? `${baseSystemInstruction}\n\nIMPORTANT: You have direct image generation capabilities. If the user asks for a photo, design asset, or image, generate it directly as an image modality response.`
      : baseSystemInstruction;
    const systemInstruction = attachmentContext
      ? `${systemInstructionBase}\n\n${attachmentContext}`
      : systemInstructionBase;

    try {
      await params.onProviderSystemPrepared?.({
        provider: "google", model: selectedModel,
        endpoint: "generateContent", systemMessages: [systemInstruction],
      });
      const result = await googleGenerateContent(this.apiKey, {
        model: selectedModel,
        contents,
        config: {
          abortSignal: params.signal,
          systemInstruction,
          ...(plannedOutput ? { maxOutputTokens: plannedOutput } : {}),
          ...(params.routingJudge && params.routingRecoverySchema && !isImageTask
            ? {responseMimeType: "application/json", responseJsonSchema: params.routingRecoverySchema} : {}),
          responseModalities: isImageTask ? ["TEXT", "IMAGE"] : ["TEXT"],
          ...(isImageTask ? { imageConfig: { imageSize: "1K" as const } } : {}),
          ...(effort ? {thinkingConfig:{thinkingLevel:effort.toUpperCase() as GoogleThinkingLevel}} : thinkingLevelInput
            ? { thinkingConfig: { thinkingLevel: toGoogleThinkingLevel(thinkingLevelInput) } }
            : {})
        }
      });

      const finishReason = inspectGoogleStatus(result, selectedModel);
      const responseParts = result.candidates?.[0]?.content?.parts ?? [];
      let text = "";
      const content: Array<{ type: string; url: string }> = [];

      for (const part of responseParts) {
        if (part.text && !part.thought) {
          text += part.text;
        } else if (part.inlineData) {
          const dataUrl = `data:${part.inlineData.mimeType};base64,${part.inlineData.data}`;
          content.push({ type: "image", url: dataUrl });
        }
      }

      const output: ProviderResponse = {
        finishReason,
        text: text || (content.length > 0 ? "[Image Generated]" : ""),
        model: result.modelVersion || selectedModel,
        provider: this.name,
        content: content.length > 0 ? content : undefined
      };
      assertProviderOutput(output);
      return output;
    } catch (error: unknown) {
      if (isControlPlanePreparationOnly(error)) throw error;
      const detail = error instanceof Error ? error.message : String(error);
      console.error(`[GoogleProvider] Gemini error body for model ${selectedModel}: ${detail}`);
      throw error;
    }
  }

  async generateStream(params: ChatGenerateParams, handlers: ProviderStreamHandlers): Promise<ProviderResponse> {
    const missingVideoRef = findVideoWithoutGoogleRef(params);
    if (missingVideoRef) {
      throw new Error(`Google video ingestion requires a file URI. Missing reference for \"${missingVideoRef}\".`);
    }

    const parsedModel = parseThinkingLevel(params.modelId ?? this.defaultModel);
    const selectedModel = parsedModel.normalizedModel;
    const effort = wireEffort("google",selectedModel,params);

    const parts: GoogleInputPart[] = [
      { text: params.user },
      ...buildGoogleFileParts(params),
      ...buildGoogleImageParts(params)
    ];
    const contents: Array<{ role: "user"; parts: GoogleInputPart[] }> = [
      {
        role: "user",
        parts
      }
    ];

    const thinkingLevelInput = supportsThinking(selectedModel)
      ? parsedModel.thinkingLevelInput ?? "medium"
      : undefined;
    const isImageTask = isImageGenerationModel(selectedModel);
    const plannedOutput = isImageTask ? undefined : planBestAnswerOutputTokens(params, selectedModel, "google");
    const attachmentContext = formatAttachmentContext(params.attachments, { userMessage: params.user });
    const baseSystemInstruction = buildSystemInstruction(isImageTask ? compactImageGenerationContext(params) : params);
    const systemInstructionBase = isImageTask
      ? `${baseSystemInstruction}\n\nIMPORTANT: You have direct image generation capabilities. If the user asks for a photo, design asset, or image, generate it directly as an image modality response.`
      : baseSystemInstruction;
    const systemInstruction = attachmentContext
      ? `${systemInstructionBase}\n\n${attachmentContext}`
      : systemInstructionBase;

    try {
      await params.onProviderSystemPrepared?.({
        provider: "google", model: selectedModel,
        endpoint: "generateContentStream", systemMessages: [systemInstruction],
      });
      const result = await googleGenerateContentStream(this.apiKey, {
        model: selectedModel,
        contents,
        config: {
          abortSignal: params.signal,
          systemInstruction,
          ...(plannedOutput ? { maxOutputTokens: plannedOutput } : {}),
          responseModalities: isImageTask ? ["TEXT", "IMAGE"] : ["TEXT"],
          ...(isImageTask ? { imageConfig: { imageSize: "1K" as const } } : {}),
          ...(effort ? {thinkingConfig:{thinkingLevel:effort.toUpperCase() as GoogleThinkingLevel}} : thinkingLevelInput
            ? { thinkingConfig: { thinkingLevel: toGoogleThinkingLevel(thinkingLevelInput) } }
            : {})
        }
      });

      let finishReason: string | undefined;
      let streamedText = "";
      let responseModel = selectedModel;
      const content: Array<{ type: string; url: string }> = [];

      for await (const chunk of result) {
        responseModel = chunk.modelVersion || responseModel;
        finishReason = inspectGoogleStatus(chunk, selectedModel) ?? finishReason;
        const chunkText = (chunk.candidates?.[0]?.content?.parts ?? []).filter(part => !part.thought).map(part => part.text ?? "").join("");
        if (chunkText) {
          streamedText += chunkText;
          await handlers.onTextDelta?.(chunkText);
        }

        const chunkParts = chunk.candidates?.[0]?.content?.parts ?? [];
        for (const part of chunkParts) {
          if (!part.inlineData) {
            continue;
          }

          const dataUrl = `data:${part.inlineData.mimeType};base64,${part.inlineData.data}`;
          content.push({ type: "image", url: dataUrl });
        }
      }

      const output: ProviderResponse = {
        finishReason,
        text: streamedText || (content.length > 0 ? "[Image Generated]" : ""),
        model: responseModel,
        provider: this.name,
        content: content.length > 0 ? content : undefined
      };
      assertProviderOutput(output);
      return output;
    } catch (error: unknown) {
      if (isControlPlanePreparationOnly(error)) throw error;
      const detail = error instanceof Error ? error.message : String(error);
      console.error(`[GoogleProvider] Gemini streaming error body for model ${selectedModel}: ${detail}`);
      throw error;
    }
  }
}
