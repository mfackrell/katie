import { blockUnaccountedPaidDispatch } from "@/lib/standalone-accounting/unsupported";
import { createActivityAccountingFetch } from "@/lib/standalone-accounting/activity";
import { buildImageReference, IMAGE_MIME_TYPES, MAX_IMAGE_BYTES } from "./image-reference";
import { FileReference } from "@/lib/providers/types";
import {
  parseTextFiles,
  validateFile
} from "@/lib/uploads/parse-text-files";
import { supportedExtensionsForError } from "@/lib/uploads/file-type-helpers";
import { chunkExtractedText } from "@/lib/uploads/document-chunking";
import { isZipFile, MAX_ZIP_BYTES, readZipArchive } from "@/lib/uploads/zip-archive";

const MAX_FILES = 5;
const MAX_VIDEO_FILE_SIZE_BYTES = 200 * 1024 * 1024;
const PREVIEW_MAX_CHARS = 2000;
const CSV_PREVIEW_MAX_ROWS = 50;
const GOOGLE_VIDEO_ACTIVE_INITIAL_DELAY_MS = 1000;
const GOOGLE_VIDEO_ACTIVE_POLL_INTERVAL_MS = 1500;
const GOOGLE_VIDEO_ACTIVE_TIMEOUT_MS = 45_000;

const ALLOWED_VIDEO_MIME_TYPES = new Set([
  "video/mp4",
  "video/quicktime",
  "video/webm",
  "video/x-m4v"
]);

const ALLOWED_VIDEO_EXTENSIONS = new Set([".mp4", ".mov", ".webm", ".m4v"]);
const TEXT_EXTENSION_FALLBACK_MIME_TYPES = new Map<string, string>([
  [".md", "text/markdown"],
  [".txt", "text/plain"],
  [".csv", "text/csv"],
  [".json", "application/json"]
]);

function getExtension(name: string): string {
  const lastDotIndex = name.lastIndexOf(".");
  if (lastDotIndex < 0) {
    return "";
  }

  return name.slice(lastDotIndex).toLowerCase();
}

function isAllowedVideoFileType(file: File): boolean {
  if (ALLOWED_VIDEO_MIME_TYPES.has(file.type)) {
    return ALLOWED_VIDEO_EXTENSIONS.has(getExtension(file.name));
  }

  return false;
}

function supportedUploadTypesForError(): string {
  return `${supportedExtensionsForError()}, zip, mp4, mov, webm, m4v`;
}

function assertSupportedUploadType(file: File): void {
  if (isZipFile(file)) {
    if (file.size > MAX_ZIP_BYTES) throw new Error(`Zip archive "${file.name}" is too large. Maximum is ${MAX_ZIP_BYTES / 1024 / 1024} MB.`);
    return;
  }
  if (IMAGE_MIME_TYPES.has(file.type)) {
    if (file.size > MAX_IMAGE_BYTES) throw new Error(`Image "${file.name}" is too large. Maximum is 20 MB.`);
    return;
  }
  if (file.type.startsWith("video/")) {
    if (isAllowedVideoFileType(file)) {
      return;
    }

    throw new Error(`Unsupported file type for "${file.name}".`);
  }

  validateFile(file);
}

function buildCsvPreview(text: string): string {
  const rows = text.split(/\r?\n/).slice(0, CSV_PREVIEW_MAX_ROWS);
  const preview = rows.join("\n");
  return preview.length > PREVIEW_MAX_CHARS ? `${preview.slice(0, PREVIEW_MAX_CHARS)}…` : preview;
}

function buildTextPreview(text: string): string {
  return text.length > PREVIEW_MAX_CHARS ? `${text.slice(0, PREVIEW_MAX_CHARS)}…` : text;
}

function buildParsedTextPreview(fileName: string, mimeType: string, text: string): string {
  return mimeType === "text/csv" || getExtension(fileName) === ".csv"
    ? buildCsvPreview(text)
    : buildTextPreview(text);
}

async function uploadToOpenAi(file: File): Promise<string | undefined> {
  const apiKey = process.env.OPENAI_API_KEY?.trim();
  if (!apiKey) {
    return undefined;
  }

  const { default: OpenAI } = await import("openai");
  const client = new OpenAI({ apiKey, maxRetries: 0, fetch: createActivityAccountingFetch("openai", "attachment-preprocessing") });
  const uploaded = await client.files.create({
    file,
    purpose: "user_data"
  });
  return uploaded.id;
}

async function uploadToGoogle(file: File): Promise<string | undefined> {
  const apiKey = process.env.GOOGLE_API_KEY?.trim();
  if (!apiKey) {
    return undefined;
  }

  const { GoogleGenAI } = await import("@google/genai");
  blockUnaccountedPaidDispatch("Google file upload and storage");
  const client = new GoogleGenAI({ apiKey });
  const upload = await client.files.upload({
    file,
    config: {
      mimeType: file.type || undefined
    }
  });
  if (!isAllowedVideoFileType(file)) {
    return upload.uri ?? undefined;
  }

  const googleFileName = typeof upload.name === "string" ? upload.name : undefined;
  const googleFileUri = upload.uri ?? undefined;
  console.info(
    `[uploads] google video uploaded name="${file.name}" googleFileName="${googleFileName ?? "unknown"}" googleFileUri="${googleFileUri ?? "missing"}"`
  );

  if (!googleFileName || !googleFileUri) {
    return googleFileUri;
  }

  await waitForGoogleVideoFileActive({
    apiKey,
    fileName: file.name,
    googleFileName,
    googleFileUri
  });
  return googleFileUri;
}

function normalizeGoogleFileState(stateValue: unknown): string {
  if (typeof stateValue === "string") {
    const withPrefixRemoved = stateValue.startsWith("STATE_") ? stateValue.slice(6) : stateValue;
    const namespaced = withPrefixRemoved.includes(".")
      ? withPrefixRemoved.slice(withPrefixRemoved.lastIndexOf(".") + 1)
      : withPrefixRemoved;
    return namespaced.toUpperCase();
  }

  if (stateValue && typeof stateValue === "object" && "name" in stateValue) {
    const name = (stateValue as { name?: unknown }).name;
    return typeof name === "string" ? normalizeGoogleFileState(name) : "UNKNOWN";
  }

  return "UNKNOWN";
}

async function waitForGoogleVideoFileActive(params: {
  apiKey: string;
  fileName: string;
  googleFileName: string;
  googleFileUri: string;
}): Promise<void> {
  const { apiKey, fileName, googleFileName, googleFileUri } = params;
  const fileUrl = `https://generativelanguage.googleapis.com/v1beta/${googleFileName}?key=${encodeURIComponent(apiKey)}`;
  const startTime = Date.now();
  let lastState = "PENDING";

  await new Promise((resolve) => setTimeout(resolve, GOOGLE_VIDEO_ACTIVE_INITIAL_DELAY_MS));

  while (Date.now() - startTime <= GOOGLE_VIDEO_ACTIVE_TIMEOUT_MS) {
    const response = await fetch(fileUrl, { method: "GET" });
    if (!response.ok) {
      throw new Error(`Google video processing failed for "${fileName}".`);
    }

    const payload = (await response.json()) as { state?: unknown };
    const currentState = normalizeGoogleFileState(payload.state);

    if (currentState !== lastState) {
      console.info(
        `[uploads] google video state transition name="${fileName}" googleFileName="${googleFileName}" googleFileUri="${googleFileUri}" state="${lastState}"->"${currentState}"`
      );
      lastState = currentState;
    }

    if (currentState === "ACTIVE") {
      return;
    }

    if (currentState === "FAILED") {
      console.error(
        `[uploads] google video processing failed name="${fileName}" googleFileName="${googleFileName}" googleFileUri="${googleFileUri}" state="${currentState}"`
      );
      throw new Error(`Google video processing failed for "${fileName}".`);
    }

    await new Promise((resolve) => setTimeout(resolve, GOOGLE_VIDEO_ACTIVE_POLL_INTERVAL_MS));
  }

  console.error(
    `[uploads] google video processing timed out name="${fileName}" googleFileName="${googleFileName}" googleFileUri="${googleFileUri}" lastState="${lastState}"`
  );
  throw new Error(
    `Google video processing timed out for "${fileName}". Try again in a moment or upload a shorter video.`
  );
}

async function buildProviderRef(file: File): Promise<FileReference["providerRef"]> {
  const [openaiFileId, googleFileUri] = await Promise.all([
    uploadToOpenAi(file).catch(() => undefined),
    uploadToGoogle(file).catch(() => undefined)
  ]);

  const providerRef: FileReference["providerRef"] = {};

  if (openaiFileId) {
    providerRef.openaiFileId = openaiFileId;
  }

  if (googleFileUri) {
    providerRef.googleFileUri = googleFileUri;
  }

  return Object.keys(providerRef).length > 0 ? providerRef : undefined;
}

export function validateUploadFiles(files: File[]): void {
  if (files.length > MAX_FILES) {
    throw new Error(`Too many files. Maximum allowed is ${MAX_FILES}.`);
  }

  files.forEach((file) => {
    try {
      assertSupportedUploadType(file);
    } catch (error) {
      if (error instanceof Error && error.message.includes("Unsupported file type")) {
        throw new Error(
          `Unsupported file type for "${file.name}". Allowed types: ${supportedUploadTypesForError()}.`
        );
      }

      throw error;
    }

    if (file.size === 0) {
      throw new Error(`File "${file.name}" is empty.`);
    }

    if (isAllowedVideoFileType(file) && file.size > MAX_VIDEO_FILE_SIZE_BYTES) {
      throw new Error(`File "${file.name}" is too large. Maximum video file size is 200MB.`);
    }
  });
}

export async function buildFileReferences(files: File[]): Promise<FileReference[]> {
  validateUploadFiles(files);
  const textLikeFiles = files.filter((file) => !isAllowedVideoFileType(file) && !IMAGE_MIME_TYPES.has(file.type) && !isZipFile(file));
  const parsedFiles = textLikeFiles.length > 0 ? await parseTextFiles(textLikeFiles) : [];
  const parsedByFile = new Map(textLikeFiles.map((file, index) => [file, parsedFiles[index]]));

  return Promise.all(
    files.map(async (file) => {
      if (IMAGE_MIME_TYPES.has(file.type)) return buildImageReference(file);
      if (isZipFile(file)) {
        // One attachment for the whole archive: its documents' text, each under its path.
        const archive = await readZipArchive(file);
        const extractedChunks = chunkExtractedText(archive.text);
        return {
          fileId: crypto.randomUUID(),
          fileName: file.name,
          mimeType: "application/zip",
          preview: buildParsedTextPreview(file.name, "application/zip", archive.text),
          extractedText: archive.text,
          extractedChunks,
          totalChunks: extractedChunks.length,
          truncatedForContext: extractedChunks.length > 1,
          extractionCoverage: archive.skipped.length > 0 ? "partial" : "full",
          attachmentKind: "text",
        } satisfies FileReference;
      }
      const extension = getExtension(file.name);
      const parsed = parsedByFile.get(file);
      const mimeType = parsed?.mimeType || file.type || TEXT_EXTENSION_FALLBACK_MIME_TYPES.get(extension) || "text/plain";
      const providerRef = await buildProviderRef(file.type === mimeType ? file : new File([file], file.name, { type: mimeType }));

      if (isAllowedVideoFileType(file)) {
        return {
          fileId: crypto.randomUUID(),
          fileName: file.name,
          mimeType,
          preview: `[Video attachment metadata only. No transcript or frame extraction is currently available. Name: ${file.name}; MIME: ${mimeType}; Size: ${file.size} bytes.]`,
          extractionCoverage: "preview-only",
          attachmentKind: "video",
          providerRef
        } satisfies FileReference;
      }

      if (!parsed) {
        throw new Error(`Failed to parse file "${file.name}".`);
      }

      if (!parsed.text.trim() && mimeType === "application/pdf") {
        return { fileId: crypto.randomUUID(), fileName: file.name, mimeType, preview: "PDF source attached for native visual inspection; no machine-readable text was extracted.", attachmentKind: "file", extractionCoverage: "preview-only", sourceFingerprint: parsed.sourceFingerprint, pdfInventory: parsed.pdfInventory, providerRef } satisfies FileReference;
      }
      if (!parsed.text.trim()) {
        throw new Error(`Failed to ingest readable text from "${file.name}". Parsed text was empty.`);
      }

      const pageChunks = parsed.pdfInventory?.pages.flatMap(page => chunkExtractedText(page.text).map(chunk => ({ ...chunk, physicalPage: page.physicalPage })));
      const extractedChunks = pageChunks ? pageChunks.map((chunk, index) => ({...chunk, index, total: pageChunks.length})) : chunkExtractedText(parsed.text);
      if (extractedChunks.length === 0) {
        throw new Error(`Failed to ingest readable text from "${file.name}". Parsed text was empty.`);
      }

      return {
        fileId: crypto.randomUUID(),
        fileName: file.name,
        mimeType,
        preview: buildParsedTextPreview(file.name, mimeType, parsed.text),
        extractedText: parsed.text,
        extractedChunks,
        totalChunks: extractedChunks.length,
        truncatedForContext: extractedChunks.length > 1,
        extractionCoverage: parsed.pdfInventory ? "partial" : "full",
        sourceFingerprint: parsed.sourceFingerprint,
        pdfInventory: parsed.pdfInventory,
        attachmentKind: "text",
        providerRef
      } satisfies FileReference;
    })
  );
}
