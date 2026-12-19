import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const panel = readFileSync(new URL("../components/chat-panel.tsx", import.meta.url), "utf8");

test("message list replacements do not pull the reader to the bottom", () => {
  // Background refreshes and older-history pages replace `messages`; following on every change
  // made the history impossible to scroll (Dec 19).
  assert.doesNotMatch(panel, /useEffect\(\(\) => \{\s*scrollToBottom\(\);\s*\}, \[messages, loading\]\);/);
  assert.match(panel, /if \(loading \|\| lastMessageRole === "user" \|\| readerNearBottomRef\.current\) scrollToBottom\(\);/);
  assert.match(panel, /\}, \[lastMessageId, loading\]\);/);
});

test("the reader's position is tracked on scroll", () => {
  assert.match(panel, /readerNearBottomRef\.current = container\.scrollHeight - container\.clientHeight - container\.scrollTop < 260;/);
});
