import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { verifiedFileOnlyPdfReceipt } from "../lib/chat/file-only-pdf-receipt";
import type { FileReference } from "../lib/providers/types";

const resume: FileReference = {
  fileId: "fresh-resume",
  fileName: "Resume-Mark-Fackrell (1).pdf",
  mimeType: "application/pdf",
  attachmentKind: "text",
  preview: "Partial source preview",
  extractedText: "Operational CFO and financial executive.",
  extractedChunks: [
    { index: 0, total: 2, text: "Operational CFO" },
    { index: 1, total: 2, text: "Financial executive" },
  ],
  extractionCoverage: "partial",
};

test("file-only composer upload acknowledges the exact readable fresh PDF without a provider call", () => {
  const receipt = verifiedFileOnlyPdfReceipt("[file]", [resume], new Set([resume.fileId]));
  assert.ok(receipt);
  assert.match(receipt, /Received "Resume-Mark-Fackrell \(1\)\.pdf"/);
  assert.match(receipt, /I have readable extracted text/);
  assert.match(receipt, /2 text chunks/);
  assert.match(receipt, /Extraction coverage is incomplete/);
  assert.match(receipt, /What would you like me to do with it/);
  assert.doesNotMatch(receipt, /send the file again|cannot see the file|paste the text/i);
  assert.equal(verifiedFileOnlyPdfReceipt(" [files] ", [resume], new Set([resume.fileId])), receipt);
});

test("receipt cannot be triggered by an older, unselected, multiple, or unrelated source", () => {
  const old = { ...resume, fileId: "old-resume" };
  assert.equal(verifiedFileOnlyPdfReceipt("[file]", [resume], new Set([old.fileId])), null);
  assert.equal(verifiedFileOnlyPdfReceipt("[file]", [resume], new Set()), null);
  assert.equal(verifiedFileOnlyPdfReceipt("[file]", [resume], null), null);
  assert.equal(verifiedFileOnlyPdfReceipt("[file]", [resume, old], new Set([resume.fileId, old.fileId])), null);
  assert.equal(verifiedFileOnlyPdfReceipt("[file]", [{ ...resume, mimeType: "text/plain" }], new Set([resume.fileId])), null);
  assert.equal(verifiedFileOnlyPdfReceipt("Read my résumé", [resume], new Set([resume.fileId])), null);
  assert.equal(verifiedFileOnlyPdfReceipt("Tell me a joke", [resume], new Set([resume.fileId])), null);
  assert.equal(verifiedFileOnlyPdfReceipt("[file]", [], new Set([resume.fileId])), null);
});

test("receipt differentiates readable text from metadata-only or uninspected source", () => {
  const missing: FileReference = { ...resume, extractedText: "", extractedChunks: [], extractionCoverage: "preview-only" };
  const receipt = verifiedFileOnlyPdfReceipt("[file]", [missing], new Set([resume.fileId]));
  assert.ok(receipt);
  assert.match(receipt, /no readable text was extracted/);
  assert.doesNotMatch(receipt, /I have readable extracted text/);
});

test("actual chat route persists uploaded source with the local receipt, before any model dispatch", async () => {
  const route = readFileSync("app/api/chat/route.ts", "utf8");
  const source = ts.createSourceFile("route.ts", route, ts.ScriptTarget.Latest, true);
  const routingCalls: ts.CallExpression[] = [];
  let localResponse: ts.IfStatement | undefined;
  let receiptCall: ts.CallExpression | undefined;
  function visit(node: ts.Node) {
    if (ts.isIfStatement(node) && ts.isIdentifier(node.expression) && node.expression.text === "localKatieResponse") localResponse = node;
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      if (node.expression.text === "chooseProvider") routingCalls.push(node);
      if (node.expression.text === "verifiedFileOnlyPdfReceipt") receiptCall = node;
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  assert.ok(localResponse && receiptCall && routingCalls.length > 0);
  assert.ok(receiptCall.getStart(source) < localResponse.getStart(source));
  assert.ok(routingCalls.every(call => call.getStart(source) > localResponse!.end), "local receipt returns before every routing dispatch site");
  assert.ok(ts.isBlock(localResponse.thenStatement));
  assert.ok(localResponse.thenStatement.statements.some(ts.isReturnStatement), "the local receipt must terminate this route");

  const events: string[] = [];
  const messages: Array<{ role: string; content: string; attachments?: Array<{ id: string; conversationUsage: string }> }> = [];
  const receipt = verifiedFileOnlyPdfReceipt("[file]", [resume], new Set([resume.fileId]));
  assert.ok(receipt);
  const sandbox = {
    console: { log() {}, info() {} }, requestId: "request", actorId: "actor", chatId: "chat",
    localKatieResponse: { reason: "upload-receipt", text: receipt }, fileOnlyPdfReceipt: receipt,
    imageFollowup: null, pdfProgress: {}, taskProgressUserMessageId: "user-message", taskProgressAssistantMessageId: "assistant-message",
    newAttachments: [resume], retainedImageDescriptors: new Map(), fileReferences: [{ storageToken: "source-token" }],
    freshTaskDescriptions: new Map([[resume.fileId, "verified source"]]), legacyImageSources: new Map(),
    standaloneImageObservation: false, message: "[file]", requestTracked: true, NextResponse: Response,
    async persistConversationAttachment(chatId: string, attachment: FileReference, storageToken: string) {
      events.push("persist");
      assert.equal(chatId, "chat"); assert.equal(attachment, resume); assert.equal(storageToken, "source-token");
      return { id: resume.fileId, fileName: resume.fileName };
    },
    async saveMessage(_chatId: string, message: typeof messages[number]) { events.push(`save-${message.role}`); messages.push(message); },
    async completeChatRequest(id: string, result: { assistantMessageId: string; assistantModel: string; assistantContent: string }) {
      events.push("complete"); assert.equal(id, "request");
      assert.equal(result.assistantMessageId, "assistant-message"); assert.equal(result.assistantModel, "katie-local"); assert.equal(result.assistantContent, receipt);
    },
    async refreshShortTermMemory() { events.push("refresh"); },
    chooseProvider() { assert.fail("a file-only receipt must not dispatch a routing model"); },
  };
  const execute = runInNewContext(ts.transpileModule(`(async () => ${localResponse.thenStatement.getText(source)})`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText, sandbox) as () => Promise<Response>;
  const response = await execute();
  assert.deepEqual(events, ["persist", "save-user", "save-assistant", "complete", "refresh"]);
  assert.equal(messages[0].attachments?.[0].id, resume.fileId);
  assert.equal(messages[0].attachments?.[0].conversationUsage, "uploaded");
  assert.equal(messages[1].content, receipt);
  const delivered = (await response.text()).trim().split("\n").map(line => JSON.parse(line));
  assert.equal(delivered[0].modelId, "katie-local");
  assert.equal(delivered[1].text, receipt);
});
