import { detectFileType, getFileExtension } from "@/lib/uploads/file-type-helpers";

const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp"]);
const VIDEO_EXTENSIONS = new Set([".mp4", ".mov", ".webm", ".m4v"]);
const ZIP_MIME_TYPES = new Set(["application/zip", "application/x-zip-compressed", "application/x-zip"]);

export function isZipFile(file: { name: string; type: string }): boolean {
  return getFileExtension(file.name) === ".zip" || ZIP_MIME_TYPES.has(file.type);
}

/** True when the composer can send this file: a document, a .zip of documents, an image or a video. */
export function isSupportedComposerFile(file: File): boolean {
  const extension = getFileExtension(file.name);
  return isZipFile(file) || Boolean(detectFileType(file)) ||
    file.type.startsWith("image/") || file.type.startsWith("video/") ||
    IMAGE_EXTENSIONS.has(extension) || VIDEO_EXTENSIONS.has(extension);
}
