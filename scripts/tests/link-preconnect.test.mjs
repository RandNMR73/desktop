/* Any copyright is dedicated to the Public Domain.
 * https://creativecommons.org/publicdomain/zero/1.0/ */
import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFileSync } from "node:fs";

const read = (path) =>
  readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const source = read("src/zen/common/modules/ZenLinkPreconnect.mjs").replace(
  "export class ZenLinkPreconnect",
  "globalThis.ZenLinkPreconnect = class ZenLinkPreconnect",
);

function fixture({ restMs = 50 } = {}) {
  let now = 1000;
  let nextId = 1;
  const timers = new Map();
  const listeners = new Map();
  const connected = [];
  const window = {
    gBrowser: { contentPrincipal: { originSuffix: "" } },
    addEventListener: (type, l) => listeners.set(type, l),
    removeEventListener: (type) => listeners.delete(type),
    setTimeout(fn, ms) {
      timers.set(nextId, { fn, at: now + ms });
      return nextId++;
    },
    clearTimeout: (id) => timers.delete(id),
  };
  const context = vm.createContext({
    Services: {
      prefs: { getIntPref: () => restMs },
      io: {
        newURI(url) {
          const u = new URL(url);
          return { spec: url, prePath: u.origin };
        },
      },
    },
    Date: { now: () => now },
  });
  vm.runInContext(source, context);
  new context.ZenLinkPreconnect(window, (uri) => connected.push(uri.spec));
  return {
    window,
    listeners,
    connected,
    timers,
    over: (url) => listeners.get("OverLink").handleEvent({ detail: { url } }),
    pass(ms) {
      now += ms;
      for (const [id, t] of [...timers]) {
        if (t.at <= now) {
          timers.delete(id);
          t.fn();
        }
      }
    },
  };
}

test("connects once the pointer has rested on a link", () => {
  const f = fixture();
  f.over("https://a.example/x");
  f.pass(49);
  assert.deepEqual(f.connected, []);
  f.pass(1);
  assert.deepEqual(f.connected, ["https://a.example/x"]);
});

test("sweeping across links connects to none of them", () => {
  const f = fixture();
  for (const url of ["https://a.example/", "https://b.example/", ""]) {
    f.over(url);
    f.pass(20);
  }
  f.pass(500);
  assert.deepEqual(f.connected, []);
});

test("does not repeat a site until its idle connection has gone", () => {
  const f = fixture();
  f.over("https://a.example/1");
  f.pass(50);
  f.over("https://a.example/2");
  f.pass(50);
  assert.equal(f.connected.length, 1);
  f.over("https://a.example/3");
  f.pass(5000);
  assert.equal(f.connected.length, 2);
});

test("another container gets its own connection", () => {
  const f = fixture();
  f.over("https://a.example/");
  f.pass(50);
  f.window.gBrowser.contentPrincipal.originSuffix = "^userContextId=2";
  f.over("https://a.example/");
  f.pass(50);
  assert.equal(f.connected.length, 2);
});

test("ignores links that aren't websites, bad URLs and a rest time of 0", () => {
  const f = fixture();
  for (const url of [
    "mailto:a@b.c",
    "javascript:void 0",
    "file:///x",
    "https://",
    undefined,
  ]) {
    f.over(url);
    f.pass(100);
  }
  assert.deepEqual(f.connected, []);
  const off = fixture({ restMs: 0 });
  off.over("https://a.example/");
  assert.equal(off.timers.size, 0);
});

test("closing the window cancels a waiting connection", () => {
  const f = fixture();
  f.over("https://a.example/");
  f.listeners.get("unload")();
  f.pass(100);
  assert.deepEqual(f.connected, []);
  assert.equal(f.listeners.has("OverLink"), false);
});

test("is packaged, started and on by default", () => {
  assert.match(
    read("src/zen/common/jar.inc.mn"),
    /zen-components\/ZenLinkPreconnect\.mjs\s/,
  );
  assert.match(
    read("src/zen/common/modules/ZenStartup.mjs"),
    /new ZenLinkPreconnect\(\s*window,/,
  );
  assert.match(
    read("prefs/zen/links.yaml"),
    /preconnect-hover-ms\n {2}value: [1-9]/,
  );
});
