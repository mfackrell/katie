import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import React from "react";
import { renderToString } from "react-dom/server";
import ts from "typescript";

const require = createRequire(import.meta.url);
const source = ts.transpileModule(readFileSync("components/structured-response-view.tsx", "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
}).outputText;
const exports = {};
new Function("require", "exports", source)(name => {
  // These unrelated blocks must never execute in a chart-only response.
  if (name.startsWith("@/components/")) return new Proxy({}, { get() { return () => { throw Error("Unexpected non-chart block"); }; } });
  return require(name);
}, exports);

for (const chart of ["donut", "bar", "line"]) {
  test(`${chart} chart titles render as continuous server text for hydration`, () => {
    const html = renderToString(React.createElement(exports.StructuredResponseView, { response: {
      version: 1, fallbackMarkdown: "Measured chart.", blocks: [{
        type: "chart", chart, title: "Measured chart", unit: "USD",
        points: [{ label: "A & B", value: 25 }, { label: "C", value: 75 }],
        evidence: { origin: "observed", description: "Synthetic rendering regression" },
        accessibleSummary: "Two values, 25 and 75 USD",
      }],
    } }));
    assert.deepEqual([...html.matchAll(/<title>(.*?)<\/title>/g)].map(match => match[1]), ["A &amp; B: 25 USD", "C: 75 USD"]);
    assert.ok(html.includes('aria-label="Two values, 25 and 75 USD"'));
  });
}
