import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

// Peek used to hide its page (opacity 0) on every link-click open, but only the
// element-preview path fades it back in. With the preview off by default, the
// page stayed invisible and the dimmed parent showed through instead.
test("Peek hides its page for the opening only when an element preview will fade it in", () => {
  const source = readFileSync(new URL("../../src/zen/glance/ZenGlanceManager.mjs", import.meta.url), "utf8");
  const start = source.indexOf("  #animateGlanceOpening(data, browserElement) {");
  const body = source.slice(start, source.indexOf("\n  }\n", start));
  const hides = [...body.matchAll(/this\.contentWrapper\.style\.opacity = 0;/g)];
  assert.equal(hides.length, 1);
  const guard = body.lastIndexOf("if (", hides[0].index);
  assert.match(body.slice(guard, hides[0].index), /^if \(data\.elementData\) \{/);
  assert.match(source, /if \(data\.elementData\) \{\s*gZenUIManager\s*\.elementAnimate\(\s*this\.contentWrapper,\s*\{ opacity: \[0, 1\] \}/);
});
