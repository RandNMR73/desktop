/* Any copyright is dedicated to the Public Domain.
   https://creativecommons.org/publicdomain/zero/1.0/ */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const root = new URL("../../", import.meta.url);
const read = path => readFileSync(new URL(path, root), "utf8");
// The patched text around each change: its own lines and the context.
const patched = read("src/toolkit/components/pdfjs/content/web/viewer-mjs.patch")
  .split("\n")
  .filter(line => /^[+ ]/.test(line) && !line.startsWith("+++"))
  .map(line => line.slice(1))
  .join("\n");

function method(name) {
  const start = patched.indexOf(`  #${name}(`);
  assert.notEqual(start, -1, name);
  return patched.slice(start, patched.indexOf("\n  }\n", start) + 4);
}

function viewer(visibilityState, visible, pdfDocument = {}) {
  const constants = patched.match(/^const ZEN_\w+ = .+;$/gm).join("\n");
  return new Function(
    "document",
    "visible",
    "pdfDocument",
    `const DEFAULT_CACHE_SIZE = 10;
    ${constants}
    return new (class {
      resized = [];
      pdfDocument = pdfDocument;
      #buffer = { resize: (size, ids) => this.resized.push([size, [...ids]]) };
      _getVisiblePages() { return { ids: visible }; }
      ${method("zenCacheSize")}
      ${method("zenTrimHidden")}
      size(...canvases) { return this.#zenCacheSize(canvases.map(canvas => ({ view: { canvas } }))); }
      trim() { this.#zenTrimHidden(); }
    })();`
  )({ visibilityState }, visible, pdfDocument);
}

test("a PDF keeps fewer pages when each one is large", () => {
  const pdf = viewer("visible", new Set([1]));
  const letterAtRetina = { width: 1632, height: 2112 };
  const letterFillingAWideWindow = { width: 2936, height: 3800 };
  assert.equal(pdf.size(letterAtRetina), 10);
  assert.equal(pdf.size(letterFillingAWideWindow), 6);
  assert.equal(pdf.size(letterAtRetina, letterFillingAWideWindow), 6);
  assert.equal(pdf.size(null), 10, "nothing is drawn yet");
});

test("a hidden PDF keeps only the pages it was showing", () => {
  const hidden = viewer("hidden", new Set([4, 5]));
  hidden.trim();
  assert.deepEqual(hidden.resized, [[2, [4, 5]]]);

  for (const pdf of [
    viewer("visible", new Set([4])),
    viewer("hidden", new Set()),
    viewer("hidden", new Set([4]), null),
  ]) {
    pdf.trim();
    assert.deepEqual(pdf.resized, []);
  }
});

test("macOS running short of memory puts idle tabs to sleep", () => {
  const prefs = read("prefs/firefox/performance.yaml");
  const value = name =>
    prefs.match(new RegExp(`- name: ${name.replaceAll(".", "\\.")}\\n(?:  condition: .+\\n)?  value: (.+)`))?.[1];
  assert.equal(value("browser.lowMemoryResponseMask"), "1");
  assert.equal(value("browser.lowMemoryResponseOnWarn"), "true");
  assert.equal(value("browser.tabs.min_inactive_duration_before_unload"), "3600000");
});
