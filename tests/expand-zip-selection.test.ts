import test from "node:test";
import assert from "node:assert/strict";
import JSZip from "jszip";
import { expandZipSelection, isSupportedComposerFile } from "../lib/uploads/expand-zip-selection";

async function zipOf(entries: Record<string, string>, name = "bundle.zip"): Promise<File> {
  const zip = new JSZip();
  for (const [path, body] of Object.entries(entries)) zip.file(path, body);
  return new File([await zip.generateAsync({ type: "arraybuffer" })], name, { type: "application/zip" });
}

test("a zip is replaced by the supported files inside it, with skipped entries reported", async () => {
  const archive = await zipOf({
    "ledger/02_GL_Detail.xlsx": "x", "notes.txt": "hello", "scan.png": "p",
    "tool.exe": "bin", "inner.zip": "z", "__MACOSX/._notes.txt": "m", ".DS_Store": "d",
  });
  const plain = new File(["a,b"], "rows.csv", { type: "text/csv" });
  const { files, skipped } = await expandZipSelection([plain, archive]);
  assert.deepEqual(files.map(file => file.name).sort(), ["02_GL_Detail.xlsx", "notes.txt", "rows.csv", "scan.png"]);
  assert.equal(files.find(file => file.name === "02_GL_Detail.xlsx")?.type,
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  assert.deepEqual(skipped.sort(), ["bundle.zip/inner.zip", "bundle.zip/tool.exe"]);
});

test("an unreadable zip is reported instead of attached", async () => {
  const broken = new File(["not a zip"], "broken.zip", { type: "application/zip" });
  assert.deepEqual(await expandZipSelection([broken]), { files: [], skipped: ["broken.zip (could not be opened)"] });
});

test("unsupported files are recognized before they reach the composer", () => {
  assert.equal(isSupportedComposerFile(new File(["x"], "report.pdf", { type: "application/pdf" })), true);
  assert.equal(isSupportedComposerFile(new File(["x"], "clip.mov", { type: "video/quicktime" })), true);
  assert.equal(isSupportedComposerFile(new File(["x"], "setup.exe", { type: "application/octet-stream" })), false);
});
