import JSZip from "jszip";
import { convertToPlainText } from "@/lib/uploads/parse-text-files";
import { detectFileType, getFileExtension, mimeTypeForSupportedExtension } from "@/lib/uploads/file-type-helpers";

export { isZipFile } from "@/lib/uploads/composer-file-support";

export const MAX_ZIP_BYTES = 25 * 1024 * 1024;
const MAX_ZIP_DOCUMENTS = 50;
const MAX_ZIP_EXTRACTED_BYTES = 100 * 1024 * 1024;

export type ZipArchiveText = { text: string; included: string[]; skipped: string[] };

/**
 * Reads a .zip uploaded as one attachment: every supported document inside is
 * converted to text with the same parsers as single uploads and joined under
 * its path. Folders, macOS metadata and hidden files are ignored; images,
 * videos, nested archives, unsupported or unreadable files are listed as skipped.
 */
export async function readZipArchive(file: File): Promise<ZipArchiveText> {
  let archive: JSZip;
  try {
    archive = await JSZip.loadAsync(await file.arrayBuffer());
  } catch {
    throw new Error(`Failed to open zip archive "${file.name}".`);
  }
  const entries = Object.values(archive.files)
    .filter(entry => !entry.dir && !entry.name.startsWith("__MACOSX/") &&
      !(entry.name.split("/").pop() ?? "").startsWith("."))
    .sort((a, b) => a.name.localeCompare(b.name));
  const sections: string[] = [];
  const included: string[] = [];
  const skipped: string[] = [];
  let extractedBytes = 0;
  for (const entry of entries) {
    const path = entry.name;
    const name = path.split("/").pop() ?? path;
    const type = mimeTypeForSupportedExtension(name);
    if (!type || getFileExtension(name) === ".zip") {
      skipped.push(`${path} (not a supported document type)`);
      continue;
    }
    if (included.length >= MAX_ZIP_DOCUMENTS) {
      skipped.push(`${path} (archive document limit of ${MAX_ZIP_DOCUMENTS} reached)`);
      continue;
    }
    const blob = await entry.async("blob");
    extractedBytes += blob.size;
    if (extractedBytes > MAX_ZIP_EXTRACTED_BYTES) {
      skipped.push(`${path} (archive exceeds ${MAX_ZIP_EXTRACTED_BYTES / 1024 / 1024} MB uncompressed)`);
      continue;
    }
    const document = new File([blob], name, { type });
    if (!detectFileType(document)) {
      skipped.push(`${path} (not a supported document type)`);
      continue;
    }
    try {
      const text = (await convertToPlainText(document)).trim();
      if (!text) {
        skipped.push(`${path} (no readable text)`);
        continue;
      }
      sections.push(`### ${path}\n\n${text}`);
      included.push(path);
    } catch (error) {
      skipped.push(`${path} (${error instanceof Error ? error.message.slice(0, 160) : "could not be read"})`);
    }
  }
  if (sections.length === 0) {
    throw new Error(`No readable documents found in zip archive "${file.name}".` +
      (skipped.length > 0 ? ` Skipped: ${skipped.join("; ")}.` : ""));
  }
  const header = `Contents of zip archive "${file.name}": ${included.length} document${included.length === 1 ? "" : "s"} read` +
    (skipped.length > 0 ? `; skipped: ${skipped.join("; ")}` : "") + ".";
  return { text: `${header}\n\n${sections.join("\n\n")}`, included, skipped };
}
