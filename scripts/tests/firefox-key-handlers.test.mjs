/* Any copyright is dedicated to the Public Domain.
 * https://creativecommons.org/publicdomain/zero/1.0/ */
// Zen rebuilds Firefox's <key> elements inside #zenKeyset. Keys that Firefox
// handles by listening on #mainKeyset, or that DevTools wires up itself, go
// dead unless these hooks stay in place (⌘1–⌘9, ⇧⌘H, ⌥⌘I, ⌥⌘C, ⌥⌘J ...).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = path => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const added = patch =>
  patch
    .split("\n")
    .filter(line => line.startsWith("+") && !line.startsWith("+++"))
    .join("\n");
const removed = patch =>
  patch
    .split("\n")
    .filter(line => line.startsWith("-") && !line.startsWith("---"))
    .join("\n");

test("Firefox's keyset command handler listens on Zen's keyset", () => {
  const patch = read("src/browser/base/content/browser-sets-js.patch");
  assert.match(removed(patch), /getElementById\("mainKeyset"\)\.addEventListener\("command"/);
  assert.match(added(patch), /getElementById\("zenKeyset"\)\.addEventListener\("command"/);
});

test("DevTools announces its keyset so Zen can rebind its keys in place", () => {
  const patch = read("src/devtools/startup/DevToolsStartup-sys-mjs.patch");
  assert.match(added(patch), /new window\.Event\("zen-devtools-keyset-added"\)/);
  const zen = read("src/zen/kbs/ZenKeyboardShortcuts.mjs");
  assert.match(zen, /addEventListener\(\s*"zen-devtools-keyset-added"/);
});

test("Zen's keyset does not shadow DevTools keys with listener-less copies", () => {
  const zen = read("src/zen/kbs/ZenKeyboardShortcuts.mjs");
  const apply = zen.slice(zen.indexOf("  _applyShortcuts() {"), zen.indexOf("  _applyDevtoolsShortcuts(browser) {"));
  assert.match(apply, /key\.isInternal\(\) \|\| key\.getGroup\(\) == "devTools"/);
});

test("Ctrl+Shift+Tab walks recently used tabs backwards instead of opening the all-tabs list", () => {
  const patch = read("src/browser/components/tabbrowser/content/browser-ctrlTab-js.patch");
  assert.match(removed(patch), /this\.showAllTabs\("shift-tab"\)/);
  assert.doesNotMatch(added(patch), /showAllTabs\("shift-tab"\)/);
  assert.match(added(patch), /event\.shiftKey && this\.isOpen/);
});
