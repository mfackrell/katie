import test from "node:test";
import assert from "node:assert/strict";
import JSZip from "jszip";
import { buildFileReferences, validateUploadFiles } from "../lib/uploads/build-file-references";
import { readZipArchive } from "../lib/uploads/zip-archive";
import { isSupportedComposerFile, isZipFile } from "../lib/uploads/composer-file-support";

async function zipOf(entries: Record<string, string>, name = "15_TB_12-31-2025_FINAL.zip"): Promise<File> {
  const zip = new JSZip();
  for (const [path, body] of Object.entries(entries)) zip.file(path, body);
  return new File([await zip.generateAsync({ type: "arraybuffer" })], name, { type: "application/zip" });
}

test("a zip is one attachment whose text holds each readable document under its path", async () => {
  const archive = await zipOf({
    "tb/trial_balance.csv": "account,debit,credit\n1000 Cash,500,0",
    "notes.md": "# Close notes\nAccruals reviewed.",
    "scan.png": "p", "tool.exe": "bin", "inner.zip": "z", "__MACOSX/._notes.md": "m", ".DS_Store": "d",
  });
  const [reference] = await buildFileReferences([archive]);
  assert.equal(reference.fileName, "15_TB_12-31-2025_FINAL.zip");
  assert.equal(reference.mimeType, "application/zip");
  assert.equal(reference.attachmentKind, "text");
  assert.equal(reference.extractionCoverage, "partial");
  assert.match(reference.extractedText ?? "", /### notes\.md\n\n# Close notes/);
  assert.match(reference.extractedText ?? "", /### tb\/trial_balance\.csv\n\naccount,debit,credit/);
  assert.match(reference.extractedText ?? "", /skipped: inner\.zip \(not a supported document type\); scan\.png \(not a supported document type\); tool\.exe/);
  assert.doesNotMatch(reference.extractedText ?? "", /__MACOSX|DS_Store/);
});

test("zip archives pass upload validation as a single file", () => {
  assert.doesNotThrow(() => validateUploadFiles([new File(["x"], "bundle.zip", { type: "application/zip" })]));
  assert.doesNotThrow(() => validateUploadFiles([new File(["x"], "bundle.zip", { type: "application/x-zip-compressed" })]));
});

test("an archive with nothing readable or that cannot be opened is reported", async () => {
  await assert.rejects(readZipArchive(await zipOf({ "tool.exe": "bin" }, "tools.zip")),
    /No readable documents found in zip archive "tools\.zip"\. Skipped: tool\.exe/);
  await assert.rejects(readZipArchive(new File(["not a zip"], "broken.zip", { type: "application/zip" })),
    /Failed to open zip archive "broken\.zip"/);
});

test("the composer accepts zips, documents, images and videos and refuses other files", () => {
  assert.equal(isZipFile({ name: "Bundle.ZIP", type: "" }), true);
  assert.equal(isSupportedComposerFile(new File(["x"], "bundle.zip", { type: "application/zip" })), true);
  assert.equal(isSupportedComposerFile(new File(["x"], "report.pdf", { type: "application/pdf" })), true);
  assert.equal(isSupportedComposerFile(new File(["x"], "clip.mov", { type: "video/quicktime" })), true);
  assert.equal(isSupportedComposerFile(new File(["x"], "setup.exe", { type: "application/octet-stream" })), false);
});
