import { wireEffort } from "../router/answer-effort";
import { isCapturingControlPlanePreparation, isControlPlanePreparationOnly } from "@/lib/router/control-plane-economics";
import { createAccountingFetch } from "@/lib/standalone-accounting/dispatch";
import { planBestAnswerOutputTokens } from "./output-planning";
import { ProviderResponseError } from "./response-errors";
import { openAiCacheSettings } from "./openai-cache";
import { nativeToolTurn } from "./native-tools";
import OpenAI from "openai";
import {
  ChatGenerateParams,
  FileReference,
  LlmProvider,
  ProviderResponse,
  ProviderStreamHandlers
} from "@/lib/providers/types";
import { buildMemoryContext } from "@/lib/providers/memory-context";
import { MATH_EXECUTION_PROTOCOL } from "@/lib/providers/math-execution-protocol";
import { formatAttachmentContext } from "@/lib/providers/attachment-context";
import { getKatieOperationalRealityStatement, getKatieReasoningExplainerStatement } from "@/lib/providers/operational-reality";

type ResponseContentItem = {
  type: string;
  text?: string;
  [key: string]: unknown;
};

type OpenAiEndpoint = "legacy-completions" | "chat-completions" | "responses";

type ModelClassification = {
  endpoint: OpenAiEndpoint;
  stream: boolean;
  isImageGenerationModel: boolean;
};

type StreamEventWithResponse = {
  type: string;
  response?: OpenAI.Responses.Response;
  data?: OpenAI.Responses.Response;
  delta?: string;
};

const BEHAVIORAL_DIRECTIVE =
  "Always respond in a conversational style. Use a direct, clear, and action-oriented voice. Be direct and to the point. Clearly state the purpose or opinion upfront. Use straightforward language. Focus on actionable points and clear reasoning.";

function buildSystemPromptSections(params: ChatGenerateParams): string[] {
  if (params.routingJudge) return [params.persona];
  return [
    `IDENTITY:
Your name is ${params.name}. ${BEHAVIORAL_DIRECTIVE}

CORE_PERSONA: ${params.persona}

${MATH_EXECUTION_PROTOCOL}`,
    `SEMANTIC_MEMORY (Summary):
Below is a summary of past interactions and decisions made.

${params.summary}`,
    `EPISODIC_MEMORY (History):
Below is the recent log of this specific conversation.

${buildMemoryContext(params.history)}`,
    `${getKatieOperationalRealityStatement()}

${getKatieReasoningExplainerStatement()}`
  ];
}

function buildOpenAiFileInputs(attachments: FileReference[] | undefined): Array<{ type: "input_file"; file_id: string }> {
  if (!attachments?.length) {
    return [];
  }

  return attachments
    .filter((attachment) => attachment.mimeType === "application/pdf")
    .map((attachment) => attachment.providerRef?.openaiFileId)
    .filter((fileId): fileId is string => Boolean(fileId))
    .map((fileId) => ({ type: "input_file", file_id: fileId }));
}

function hasVideoAttachments(attachments: FileReference[] | undefined): boolean {
  return Boolean(
    attachments?.some(
      (attachment) =>
        attachment.attachmentKind === "video" || attachment.mimeType.startsWith("video/"),
    ),
  );
}

function toChatMessages(params: ChatGenerateParams): OpenAI.Chat.ChatCompletionMessageParam[] {
  const attachmentContext = formatAttachmentContext(params.attachments, { userMessage: params.user });
  const userContent: OpenAI.Chat.ChatCompletionContentPart[] = [{ type: "text", text: params.user }];

  if (params.images) {
    params.images.forEach((url) => {
      userContent.push({ type: "image_url", image_url: { url } });
    });
  }

  const messages: OpenAI.Chat.ChatCompletionMessageParam[] = buildSystemPromptSections(params).map((content) => ({
    role: "system",
    content
  }));

  if (attachmentContext) {
    messages.push({ role: "system", content: attachmentContext });
  }

  messages.push({ role: "user", content: userContent });

  return messages;
}

function toResponsesInput(params: ChatGenerateParams): OpenAI.Responses.ResponseInput {
  type ResponseInputContentItem =
    | { type: "input_text"; text: string }
    | { type: "input_image"; image_url: string; detail: "auto" }
    | { type: "input_file"; file_id: string };

  type ResponseInputMessage = {
    role: "system" | "user";
    content: ResponseInputContentItem[];
  };

  const mapContent = (text: string): ResponseInputContentItem[] => [{ type: "input_text", text }];
  const attachmentContext = formatAttachmentContext(params.attachments, { userMessage: params.user });

  const messages: ResponseInputMessage[] = buildSystemPromptSections(params).map((content) => ({
    role: "system",
    content: mapContent(content)
  }));

  if (attachmentContext) {
    messages.push({ role: "system", content: mapContent(attachmentContext) });
  }

  const userContent: ResponseInputContentItem[] = [{ type: "input_text", text: params.user }];
  if (params.images) {
    params.images.forEach((url) => {
      userContent.push({
        type: "input_image",
        image_url: url,
        detail: "auto"
      });
    });
  }

  userContent.push(...buildOpenAiFileInputs(params.attachments));
  messages.push({ role: "user", content: userContent });

  return messages as unknown as OpenAI.Responses.ResponseInput;
}

function extractOutputItems(response: OpenAI.Responses.Response): ResponseContentItem[] {
  const items: ResponseContentItem[] = [];

  for (const outputItem of response.output ?? []) {
    if (!outputItem) {
      continue;
    }

    if (
      outputItem.type === "image_generation_call" &&
      "result" in outputItem &&
      typeof outputItem.result === "string"
    ) {
      items.push({ type: outputItem.type, b64_json: outputItem.result });
    }

    if (!("content" in outputItem) || !Array.isArray(outputItem.content)) {
      continue;
    }

    for (const contentItem of outputItem.content) {
      if (!contentItem || typeof contentItem.type !== "string") {
        continue;
      }

      const normalizedItem: ResponseContentItem = { ...contentItem, type: contentItem.type };

      if ("text" in contentItem && typeof contentItem.text === "string") {
        normalizedItem.text = contentItem.text;
      }

      items.push(normalizedItem);
    }
  }

  return items;
}

function extractText(outputItems: ResponseContentItem[], outputText: string | null | undefined): string {
  if (outputText && outputText.trim()) {
    return outputText;
  }

  return outputItems
    .filter((item) => item.type.includes("text") && typeof item.text === "string")
    .map((item) => item.text)
    .join("\n")
    .trim();
}

function isImageGenerationModel(modelLower: string): boolean {
  return modelLower.includes("image") || modelLower.includes("nano-banana");
}

// Versioned, single-turn judge requests only. The installed SDK predates
// "none" and "minimal", so constrain the wire values here. GPT-4.1 Mini
// uses Chat Completions and has no reasoning step or effort parameter.
function judgeReasoning(params: ChatGenerateParams, model: string): Record<string, { effort: "none" | "minimal" | "low" }> {
  if (!params.routingJudge || !params.routingJudgeV8) return {};
  switch (model) {
    case "gpt-5.2":
    case "gpt-5.4":
    case "gpt-5.4-mini":
    case "gpt-5.5":
    case "gpt-5.6-sol":
      return { reasoning: { effort: "none" } };
    case "gpt-5-mini":
      return { reasoning: { effort: "minimal" } };
    case "gpt-5.3-codex":
      return { reasoning: { effort: "low" } };
    default:
      return {};
  }
}

function classifyModel(modelId: string, params: ChatGenerateParams): ModelClassification {
  if (wireEffort("openai",modelId,params)) return {endpoint:"responses",stream:true,isImageGenerationModel:false};
  const modelLower = modelId.toLowerCase();
  const imageGenerationModel = isImageGenerationModel(modelLower);
  const isLegacy =
    modelLower.includes("instruct") && !modelLower.includes("gpt-4") && !modelLower.includes("gpt-5");

  if (isLegacy) {
    return {
      endpoint: "legacy-completions",
      stream: false,
      isImageGenerationModel: false
    };
  }

  const isResponsesApi =
    (modelLower.includes("gpt-5") || imageGenerationModel || /^o[1-4]/.test(modelLower)) &&
    !modelLower.includes("search-preview") &&
    // The chat-latest aliases are Chat Completions models, not Responses models.
    !modelLower.includes("chat-latest");

  if (isResponsesApi) {
    return {
      endpoint: "responses",
      stream: !imageGenerationModel && !/^gpt-5\.5-pro(?:-2026-04-23)?$/.test(modelLower),
      isImageGenerationModel: imageGenerationModel
    };
  }

  return {
    endpoint: "chat-completions",
    stream: true,
    isImageGenerationModel: false
  };
}

function toProviderResponse(
  response: Pick<ProviderResponse, "text" | "content" | "usage" | "responseStatus" | "incompleteReason" | "providerResponseId" | "finishReason">,
  model: string,
  provider: OpenAiProvider["name"]
): ProviderResponse {
  return {
    text: response.text,
    model,
    provider,
    content: response.content,
    usage: response.usage,
    responseStatus: response.responseStatus,
    incompleteReason: response.incompleteReason,
    providerResponseId: response.providerResponseId,
    finishReason: response.finishReason
  };
}

function getCompletedResponseFromEvent(event: unknown): OpenAI.Responses.Response | undefined {
  if (!event || typeof event !== "object") {
    return undefined;
  }

  const candidate = event as StreamEventWithResponse;
  return candidate.response ?? candidate.data;
}

export class OpenAiProvider implements LlmProvider {
  name = "openai" as const;
  private client: OpenAI;
  private defaultModel = "gpt-4o";

  constructor(private readonly apiKey: string) {
    this.client = new OpenAI({ apiKey, maxRetries: 0, fetch: createAccountingFetch("openai") });
  }

  generateToolTurn(params: import("@/lib/tools/types").ToolTurnParams) { return nativeToolTurn("openai", this.apiKey, params); }
  async listModels(): Promise<string[]> {
    const models = await this.client.models.list();
    return models.data.map((model) => model.id);
  }

  private logRequest(
    message: string,
    details: {
      model: string;
      endpoint: OpenAiEndpoint;
      requestedStreaming: boolean;
      actualStreaming: boolean;
      requestedModel?: string;
    }
  ): void {
    // Serialized cost quotation never dispatches a provider request.
    if (isCapturingControlPlanePreparation()) return;
    console.info(`[OpenAiProvider] ${message}`, details);
  }

  private getModelCandidates(selectedModel: string): string[] {
    return [selectedModel];
  }

  private async generateViaLegacyCompletions(
    selectedModel: string,
    params: ChatGenerateParams
  ): Promise<ProviderResponse> {
    const completion = await this.client.completions.create({
      model: selectedModel,
      prompt: `IDENTITY:\nYour name is ${params.name}. ${BEHAVIORAL_DIRECTIVE}\n\nCORE_PERSONA: ${params.persona}\n\n${MATH_EXECUTION_PROTOCOL}\n\nUser request:\n${params.user}`
    }, { signal: params.signal, maxRetries: 0 });

    return toProviderResponse({
      text: completion.choices[0]?.text ?? "",
      finishReason: completion.choices[0]?.finish_reason ?? undefined
    }, completion.model || selectedModel, this.name);
  }

  private async generateViaChatCompletions(
    selectedModel: string,
    params: ChatGenerateParams
  ): Promise<ProviderResponse> {
    const plannedOutput = planBestAnswerOutputTokens(params, selectedModel);
    const completion = await this.client.chat.completions.create({
      model: selectedModel,
      ...(plannedOutput ? { max_tokens: plannedOutput } : {}),
      ...openAiCacheSettings(selectedModel, params.promptCacheKey, "chat-completions"),
      ...(params.routingJudge && params.routingJudgeV8 && params.routingJudgeChatSchema && selectedModel === "gpt-4.1-mini" ? {
        response_format: {type: "json_schema" as const,
          json_schema: {name: "routing_decision", strict: true, schema: params.routingJudgeChatSchema}},
      } : {}),
      messages: toChatMessages(params)
    }, { signal: params.signal, maxRetries: 0 });

    return toProviderResponse({
      text: completion.choices[0]?.message?.content ?? "",
      finishReason: completion.choices[0]?.finish_reason ?? undefined
    }, completion.model || selectedModel, this.name);
  }

  private async generateViaResponses(
    selectedModel: string,
    params: ChatGenerateParams,
    classification: ModelClassification
  ): Promise<ProviderResponse> {
    const plannedOutput = planBestAnswerOutputTokens(params, selectedModel);
    const response = await this.client.responses.create({
      model: selectedModel,
      ...(wireEffort("openai",selectedModel,params)
        ? {reasoning:{effort:params.answerEffort as NonNullable<OpenAI.Responses.ResponseCreateParams["reasoning"]>["effort"]}}
        : judgeReasoning(params, selectedModel)),
      ...(plannedOutput ? { max_output_tokens: plannedOutput } : {}),
      ...openAiCacheSettings(selectedModel, params.promptCacheKey),
      input: toResponsesInput(params),
      ...(classification.isImageGenerationModel
        ? {
            modalities: ["text", "image"],
            image: { size: "1024x1024" }
          }
        : {})
    }, { signal: params.signal, maxRetries: 0 });

    const contentItems = extractOutputItems(response);
    const text = extractText(contentItems, response.output_text);

    return toProviderResponse(
      {
        text,
        content: contentItems,
        responseStatus: response.status,
        incompleteReason: response.incomplete_details?.reason ?? undefined,
        providerResponseId: response.id,
        usage: response.usage
          ? {
              inputTokens: response.usage.input_tokens,
              outputTokens: response.usage.output_tokens,
              totalTokens: response.usage.total_tokens,
              reasoningTokens: response.usage.output_tokens_details?.reasoning_tokens ?? 0
            }
          : undefined
      },
      response.model || selectedModel,
      this.name
    );
  }

  private async generateStreamViaChatCompletions(
    selectedModel: string,
    params: ChatGenerateParams,
    handlers: ProviderStreamHandlers
  ): Promise<ProviderResponse> {
    const plannedOutput = planBestAnswerOutputTokens(params, selectedModel);
    const stream = await this.client.chat.completions.create({
      model: selectedModel,
      ...(plannedOutput ? { max_tokens: plannedOutput } : {}),
      ...openAiCacheSettings(selectedModel, params.promptCacheKey, "chat-completions"),
      messages: toChatMessages(params),
      stream: true,
      stream_options: { include_usage: true }
    }, { signal: params.signal, maxRetries: 0 });

    let fullText = "";
    let responseModel = selectedModel;
    let finishReason: string | undefined;

    for await (const chunk of stream) {
      responseModel = chunk.model || responseModel;
      const choice = chunk.choices[0];
      if (choice?.finish_reason) finishReason = choice.finish_reason;
      const delta = choice?.delta?.content ?? "";
      if (!delta) {
        continue;
      }

      fullText += delta;
      await handlers.onTextDelta?.(delta);
    }

    if (!finishReason) {
      // EOF is not proof a paid Chat Completions stream completed.
      throw new ProviderResponseError(
        "Chat Completions stream ended without a provider finish reason.",
        false, "PROVIDER_TERMINAL_MISSING");
    }
    return toProviderResponse({ text: fullText, finishReason }, responseModel, this.name);
  }

  private async generateStreamViaResponses(
    selectedModel: string,
    params: ChatGenerateParams,
    classification: ModelClassification,
    handlers: ProviderStreamHandlers
  ): Promise<ProviderResponse> {
    const plannedOutput = planBestAnswerOutputTokens(params, selectedModel);
    const stream = await this.client.responses.create({
      model: selectedModel,
      ...(wireEffort("openai",selectedModel,params)
        ? {reasoning:{effort:params.answerEffort as NonNullable<OpenAI.Responses.ResponseCreateParams["reasoning"]>["effort"]}} : {}),
      ...(plannedOutput ? { max_output_tokens: plannedOutput } : {}),
      ...openAiCacheSettings(selectedModel, params.promptCacheKey),
      input: toResponsesInput(params),
      stream: true,
      ...(classification.isImageGenerationModel
        ? {
            modalities: ["text", "image"],
            image: { size: "1024x1024" }
          }
        : {})
    }, { signal: params.signal, maxRetries: 0 });

    let streamedText = "";
    let completedResponse: OpenAI.Responses.Response | undefined;

    for await (const event of stream) {
      if (event.type === "response.output_text.delta") {
        const delta = typeof event.delta === "string" ? event.delta : "";
        if (!delta) {
          continue;
        }

        streamedText += delta;
        await handlers.onTextDelta?.(delta);
        continue;
      }

      if (event.type === "response.completed" || event.type === "response.incomplete" ||
          event.type === "response.failed") {
        completedResponse = getCompletedResponseFromEvent(event);
      }
    }

    if (!completedResponse) {
      // A missing terminal event is not a valid completion, even if some
      // streamed text was received. Never publish an unverified partial answer.
      throw new ProviderResponseError(
        "OpenAI streaming ended without a provider terminal response. Billing evidence remains with the accounting ledger.",
        false, "PROVIDER_TERMINAL_MISSING");
    }

    const contentItems = extractOutputItems(completedResponse);
    const text = extractText(contentItems, completedResponse.output_text) || streamedText;

    return toProviderResponse(
      {
        text,
        content: contentItems,
        responseStatus: completedResponse.status,
        incompleteReason: completedResponse.incomplete_details?.reason ?? undefined,
        providerResponseId: completedResponse.id,
        usage: completedResponse.usage
          ? {
              inputTokens: completedResponse.usage.input_tokens,
              outputTokens: completedResponse.usage.output_tokens,
              totalTokens: completedResponse.usage.total_tokens,
              reasoningTokens: completedResponse.usage.output_tokens_details?.reasoning_tokens ?? 0
            }
          : undefined
      },
      completedResponse.model || selectedModel,
      this.name
    );
  }

  private async generateForModel(
    selectedModel: string,
    params: ChatGenerateParams,
    classification: ModelClassification
  ): Promise<ProviderResponse> {
    switch (classification.endpoint) {
      case "legacy-completions":
        return this.generateViaLegacyCompletions(selectedModel, params);
      case "responses":
        return this.generateViaResponses(selectedModel, params, classification);
      case "chat-completions":
      default:
        return this.generateViaChatCompletions(selectedModel, params);
    }
  }

  private async generateStreamForModel(
    selectedModel: string,
    params: ChatGenerateParams,
    classification: ModelClassification,
    handlers: ProviderStreamHandlers
  ): Promise<ProviderResponse> {
    if (hasVideoAttachments(params.attachments) && classification.endpoint !== "responses") {
      throw new Error(
        `OpenAI model ${selectedModel} does not support video attachments in this flow. Use a Responses API-capable model.`,
      );
    }

    if (!classification.stream) {
      this.logRequest("Streaming fallback to non-streaming endpoint", {
        model: selectedModel,
        endpoint: classification.endpoint,
        requestedStreaming: true,
        actualStreaming: false
      });
      return this.generateForModel(selectedModel, params, classification);
    }

    switch (classification.endpoint) {
      case "responses":
        return this.generateStreamViaResponses(selectedModel, params, classification, handlers);
      case "chat-completions":
        return this.generateStreamViaChatCompletions(selectedModel, params, handlers);
      case "legacy-completions":
      default:
        this.logRequest("Streaming fallback to non-streaming endpoint", {
          model: selectedModel,
          endpoint: classification.endpoint,
          requestedStreaming: true,
          actualStreaming: false
        });
        return this.generateForModel(selectedModel, params, classification);
    }
  }

  async generateStream(params: ChatGenerateParams, handlers: ProviderStreamHandlers): Promise<ProviderResponse> {
    const requestedModel = params.modelId ?? this.defaultModel;
    const modelCandidates = this.getModelCandidates(requestedModel);
    let lastError: unknown;

    for (const [index, selectedModel] of modelCandidates.entries()) {
      const classification = classifyModel(selectedModel, params);

      if (index > 0) {
        this.logRequest("Trying fallback model candidate", {
          requestedModel,
          model: selectedModel,
          endpoint: classification.endpoint,
          requestedStreaming: true,
          actualStreaming: classification.stream
        });
      }

      this.logRequest("Dispatching request", {
        model: selectedModel,
        endpoint: classification.endpoint,
        requestedStreaming: true,
        actualStreaming: classification.stream
      });

      try {
        if (params.onProviderSystemPrepared) {
          const attachmentContext = formatAttachmentContext(params.attachments, { userMessage: params.user });
          const systemMessages = classification.endpoint === "legacy-completions"
            ? [`IDENTITY:\nYour name is ${params.name}. ${BEHAVIORAL_DIRECTIVE}\n\nCORE_PERSONA: ${params.persona}\n\n${MATH_EXECUTION_PROTOCOL}\n\nUser request:\n${params.user}`]
            : [...buildSystemPromptSections(params), ...(attachmentContext ? [attachmentContext] : [])];
          await params.onProviderSystemPrepared({
            provider: "openai", model: selectedModel, endpoint: classification.endpoint, systemMessages
          });
        }
        return await this.generateStreamForModel(selectedModel, params, classification, handlers);
      } catch (error: unknown) {
        if (isControlPlanePreparationOnly(error)) throw error;
        lastError = error;
        console.warn("[OpenAiProvider] streaming_attempt_failed", { model:selectedModel, endpoint:classification.endpoint,
          status: error && typeof error === "object" && "status" in error ? (error as {status:unknown}).status : null,
          code: error && typeof error === "object" && "code" in error && typeof (error as {code:unknown}).code === "string" ? (error as {code:string}).code.slice(0,100) : null,
          type: error && typeof error === "object" && "type" in error && typeof (error as {type:unknown}).type === "string" ? (error as {type:string}).type.slice(0,100) : null });
      }
    }

    if (lastError) throw lastError;
    throw new Error(`OpenAI streaming request failed for model ${requestedModel}`);
  }

  async generate(params: ChatGenerateParams): Promise<ProviderResponse> {
    const requestedModel = params.modelId ?? this.defaultModel;
    const modelCandidates = this.getModelCandidates(requestedModel);
    let lastError: unknown;

    for (const [index, selectedModel] of modelCandidates.entries()) {
      const classification = classifyModel(selectedModel, params);
      if (hasVideoAttachments(params.attachments) && classification.endpoint !== "responses") {
        throw new Error(
          `OpenAI model ${selectedModel} does not support video attachments in this flow. Use a Responses API-capable model.`,
        );
      }

      if (index > 0) {
        this.logRequest("Trying fallback model candidate", {
          requestedModel,
          model: selectedModel,
          endpoint: classification.endpoint,
          requestedStreaming: false,
          actualStreaming: false
        });
      }

      this.logRequest("Dispatching request", {
        model: selectedModel,
        endpoint: classification.endpoint,
        requestedStreaming: false,
        actualStreaming: false
      });

      try {
        if (params.onProviderSystemPrepared) {
          const attachmentContext = formatAttachmentContext(params.attachments, { userMessage: params.user });
          const systemMessages = classification.endpoint === "legacy-completions"
            ? [`IDENTITY:\nYour name is ${params.name}. ${BEHAVIORAL_DIRECTIVE}\n\nCORE_PERSONA: ${params.persona}\n\n${MATH_EXECUTION_PROTOCOL}\n\nUser request:\n${params.user}`]
            : [...buildSystemPromptSections(params), ...(attachmentContext ? [attachmentContext] : [])];
          await params.onProviderSystemPrepared({
            provider: "openai", model: selectedModel, endpoint: classification.endpoint, systemMessages
          });
        }
        return await this.generateForModel(selectedModel, params, classification);
      } catch (error: unknown) {
        if (isControlPlanePreparationOnly(error)) throw error;
        lastError = error;
        console.warn("[OpenAiProvider] attempt_failed", { model:selectedModel, endpoint:classification.endpoint,
          status: error && typeof error === "object" && "status" in error ? (error as {status:unknown}).status : null,
          code: error && typeof error === "object" && "code" in error && typeof (error as {code:unknown}).code === "string" ? (error as {code:string}).code.slice(0,100) : null,
          type: error && typeof error === "object" && "type" in error && typeof (error as {type:unknown}).type === "string" ? (error as {type:string}).type.slice(0,100) : null });
      }
    }

    if (lastError) throw lastError;
    throw new Error(`OpenAI request failed for model ${requestedModel}`);
  }
}
