/* Any copyright is dedicated to the Public Domain.
   https://creativecommons.org/publicdomain/zero/1.0/ */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = path => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");

test("a page picture that cannot be taken never stalls a tab swap", async () => {
  const source = read("src/zen/sessionstore/ZenWindowSync.sys.mjs");
  const start = source.indexOf("  #styleSwapedBrowsers(");
  const method = source.slice(start, source.indexOf("\n  }\n", start) + 4);
  const errors = [];
  const sync = new Function("lazy", "console", `return new (class {
    removed = [];
    async #captureBrowserToURL() { throw new Error("no snapshot"); }
    async #createPseudoImageForBrowser() { throw new Error("unreached"); }
    #maybeRemovePseudoImageForBrowser(browser) { this.removed.push(browser); }
    ${method}
    swap(...args) { return this.#styleSwapedBrowsers(...args); }
  })();`)({ setTimeout: callback => setTimeout(callback, 0) }, { error: e => errors.push(e.message) });
  const browser = () => ({ setAttribute() {}, removeAttribute() {}, focus() {} });
  const ours = { linkedBrowser: browser() }, other = { linkedBrowser: browser() };
  other.documentGlobal = { gBrowser: { selectedBrowsers: [other.linkedBrowser] } };
  let swapped = false;
  const done = sync.swap(ours, other, () => { swapped = true; }).then(() => "done");
  const late = new Promise(resolve => { setTimeout(resolve, 500, "stalled").unref(); });
  assert.equal(await Promise.race([done, late]), "done");
  assert.ok(swapped);
  assert.deepEqual(errors, ["no snapshot"]);
});

test("the unused page toolbar adds no work to a page load", () => {
  const actors = read("src/zen/common/sys/ZenActorsManager.sys.mjs");
  const entry = actors.slice(actors.indexOf("  ZenBrowserToolbar: {"), actors.indexOf("  ZenWindowDrag: {"));
  assert.match(entry, /enablePreference: "zen\.browser-toolbar\.enabled"/);
  assert.match(read("prefs/zen/browser-toolbar.yaml"), /- name: zen\.browser-toolbar\.enabled\n {2}value: false/);
});

test("the window buttons are macOS's own colors at rest", () => {
  assert.match(read("prefs/zen/view.yaml"), /- name: zen\.widget\.mac\.mono-window-controls\n {2}value: false/);
});
