import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const panel = readFileSync("components/chat-panel.tsx", "utf8");
const sectionStart = panel.indexOf('aria-label="Project approvals and recovery"');
const sectionEnd = panel.indexOf("</section>", sectionStart);

test("mobile approvals share a collapsed, height-bounded, touch-scrollable tray", () => {
  assert.ok(sectionStart >= 0 && sectionEnd > sectionStart, "approval region exists");
  const block = panel.slice(panel.lastIndexOf("<details",sectionStart), sectionEnd);
  assert.match(block, /<summary[\s\S]*Needs you[\s\S]*Review approvals/);
  for (const css of ["min-h-0", "max-h-[28%]", "overflow-y-auto", "touch-pan-y", 'WebkitOverflowScrolling: "touch"']) {
    assert.ok(block.includes(css), "missing mobile approval scroll contract: " + css);
  }
  for (const component of [
    "Task4aContinuationOwnerApproval",
    "Task4aSavedSpecificationRecovery",
    "Task4aSuccessorOwnerApproval",
    "Task4aNativeRecoveryApproval",
    "DeveloperResourceCard",
    "ProjectApprovalCard",
  ]) {
    assert.ok(block.includes("<" + component), component + " remains reachable in the scrolling region");
  }
});

test("native lifecycle approvals are outside the clipped tray and refresh project state", () => {
  const tray = panel.lastIndexOf("<details",sectionStart);
  const mount = panel.indexOf("<LifecycleOwnerApproval ");
  assert.ok(mount > 0 && mount < tray);
  assert.match(panel.slice(mount,mount+180),/onCommitted=\{\(\)=>setGameTrialRefresh/);
});

test("the separate conversation scroll region and composer are preserved", () => {
  const messageRef = panel.indexOf('ref={messagesContainerRef}', sectionEnd);
  assert.ok(messageRef > sectionEnd, "approval region remains separate from the message history");
  assert.ok(panel.slice(messageRef, messageRef + 500).includes("overflow-y-auto"), "message history stays scrollable");
  assert.ok(panel.includes("<ChatComposerInput"), "chat composer remains mounted");
});
