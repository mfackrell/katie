import JSZip from "jszip";
import { detectFileType, getFileExtension, mimeTypeForSupportedExtension } from "@/lib/uploads/file-type-helpers";

const IMAGE_TYPES: Record<string, string> = {
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp",
};
const VIDEO_TYPES: Record<string, string> = {
  ".mp4": "video/mp4", ".mov": "video/quicktime", ".webm": "video/webm", ".m4v": "video/x-m4v",
};

export function isZipFile(file: File): boolean {
  return getFileExtension(file.name) === ".zip" ||
    ["application/zip", "application/x-zip-compressed", "application/x-zip"].includes(file.type);
}

/** True when the composer can send this file (document, image or video). */
export function isSupportedComposerFile(file: File): boolean {
  const extension = getFileExtension(file.name);
  return Boolean(detectFileType(file)) || file.type.startsWith("image/") || file.type.startsWith("video/") ||
    extension in IMAGE_TYPES || extension in VIDEO_TYPES;
}

function mimeTypeFor(name: string): string {
  const extension = getFileExtension(name);
  return mimeTypeForSupportedExtension(name) ?? IMAGE_TYPES[extension] ?? VIDEO_TYPES[extension] ?? "";
}

/**
 * Replaces each selected .zip with the supported files inside it, so archives
 * go through the same upload path as files chosen one by one. Folders,
 * macOS metadata, hidden files, nested archives and unsupported types are
 * skipped and reported by name.
 */
export async function expandZipSelection(files: File[]): Promise<{ files: File[]; skipped: string[] }> {
  const expanded: File[] = [];
  const skipped: string[] = [];
  for (const file of files) {
    if (!isZipFile(file)) {
      expanded.push(file);
      continue;
    }
    let archive: JSZip;
    try {
      archive = await JSZip.loadAsync(await file.arrayBuffer());
    } catch {
      skipped.push(`${file.name} (could not be opened)`);
      continue;
    }
    for (const entry of Object.values(archive.files)) {
      if (entry.dir) continue;
      const path = entry.name;
      const name = path.split("/").pop() ?? path;
      if (!name || name.startsWith(".") || path.startsWith("__MACOSX/")) continue;
      const extracted = new File([await entry.async("blob")], name, { type: mimeTypeFor(name) });
      if (isZipFile(extracted) || !isSupportedComposerFile(extracted)) {
        skipped.push(`${file.name}/${path}`);
        continue;
      }
      expanded.push(extracted);
    }
  }
  return { files: expanded, skipped };
}
