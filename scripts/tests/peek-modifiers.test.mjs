import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

// Firefox 160 sync: upstream folded ZenGlanceChild into ZenContentHandlerChild
// and renamed its messages from ZenGlance:* to ZenContentHandler:*.
const source = readFileSync(new URL("../../src/zen/common/actors/ZenContentHandlerChild.sys.mjs", import.meta.url), "utf8")
  .replace(/^import .*;$/gm, "")
  .replace("export class ZenContentHandlerChild", "globalThis.Actor = class ZenContentHandlerChild");

// Upstream 1.26b renamed zen.glance.activation-method to
// zen.glance.activation-modifiers; the fork keeps Arc's Shift-click default.
const PEEK_PREF = "zen.glance.activation-modifiers";
const glancePrefs = readFileSync(new URL("../../prefs/zen/glance.yaml", import.meta.url), "utf8");
const shippedActivation = glancePrefs.match(
  /^- name: zen\.glance\.activation-modifiers\n\s+value: "([^"]*)"/m
)?.[1];

test("Peek ships with Arc's Shift-click activation", () => {
  assert.equal(shippedActivation, "shift");
});

function fixture(activationMethod = shippedActivation, options = {}) {
  const messages = [];
  const principal = {};
  const node = { getBoundingClientRect: () => ({ left: 1, top: 2, width: 30, height: 20 }) };
  const context = vm.createContext({
    JSWindowActorChild: class { sendAsyncMessage(name, data) { messages.push({ name, data }); } },
    XPCOMUtils: { defineLazyPreferenceGetter(target, key, pref, fallback) {
      target[key] = key === "activationMethod" ? activationMethod : fallback;
    } },
    ChromeUtils: { defineESModuleGetters(target) {
      target.BrowserUtils = { hrefAndLinkNodeForClickEvent: () =>
        [options.href ?? "https://example.test/preview", options.noLink ? null : node, principal] };
    } },
    AppConstants: { platform: "macosx" },
    HTMLInputElement: { isInstance: e => !!e && String(e.kind).startsWith("input") },
    HTMLTextAreaElement: { isInstance: e => !!e && e.kind === "textarea" },
    Services: {
      prefs: { getStringPref: (pref, fallback) =>
        pref === PEEK_PREF ? activationMethod : fallback },
      io: { extractScheme: href => href.split(":")[0] },
      scriptSecurityManager: { checkLoadURIStrWithPrincipal() {
        if (options.denied) throw new Error("Denied");
      } },
    },
  });
  vm.runInContext(source, context);
  const actor = new context.Actor();
  actor.browsingContext = { fullZoom: 1 };
  const click = overrides => {
    const event = { button: 0, defaultPrevented: false, target: node, clientX: 10, clientY: 20,
      ctrlKey: false, altKey: false, shiftKey: false, metaKey: false,
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() { this.stopped = true; }, ...overrides };
    actor.on_click(event);
    return event;
  };
  return { actor, click, messages, node, principal };
}

const keys = ["ctrl", "alt", "shift", "meta"];
for (const activation of keys) {
  for (let mask = 0; mask < 16; mask++) {
    test(`Peek configured for ${activation}: modifier mask ${mask}`, () => {
      const f = fixture(activation);
      const event = f.click(Object.fromEntries(keys.map((key, bit) => [key + "Key", !!(mask & (1 << bit))])));
      const expected = mask === (1 << keys.indexOf(activation));
      assert.equal(f.messages.length, expected ? 1 : 0);
      assert.equal(event.defaultPrevented, expected);
      assert.equal(!!event.stopped, expected);
      if (expected) {
        assert.equal(f.messages[0].name, "ZenContentHandler:OpenGlance");
        assert.equal(f.messages[0].data.url, "https://example.test/preview");
        assert.equal(f.messages[0].data.triggeringPrincipal, f.principal);
      }
    });
  }
}

for (const [name, options, event] of [
  ["middle button", {}, { button: 1 }],
  ["right button", {}, { button: 2 }],
  ["cancelled click", {}, { defaultPrevented: true }],
  ["non-link", { noLink: true }, {}],
  ["javascript link", { href: "javascript:alert(1)" }, {}],
  ["denied principal", { denied: true }, {}],
]) {
  test(`Peek preserves the ${name} guard`, () => {
    const f = fixture(undefined, options);
    const result = f.click({ shiftKey: true, ...event });
    assert.equal(f.messages.length, 0);
    assert.equal(result.defaultPrevented, !!event.defaultPrevented);
    assert.equal(!!result.stopped, false);
  });
}

test("text-selection drag does not trigger Peek; the next click still works", () => {
  const f = fixture();
  f.actor.on_mousedown({ target: f.node, clientX: 10, clientY: 20 });
  assert.equal(f.messages.pop().name, "ZenContentHandler:RecordLinkClickData");
  assert.equal(f.click({ shiftKey: true, clientX: 15 }).defaultPrevented, false);
  assert.equal(f.messages.length, 0);
  assert.equal(f.click({ shiftKey: true }).defaultPrevented, true);
});

test("minor mouse jitter and lock-state keys do not block Shift-click", () => {
  const f = fixture();
  f.actor.on_mousedown({ target: f.node, clientX: 10, clientY: 20 });
  f.messages.length = 0;
  assert.equal(f.click({ shiftKey: true, clientX: 14, getModifierState: () => true }).defaultPrevented, true);
  assert.equal(f.messages.length, 1);
});

function escapeFixture(focused, { designMode = "off" } = {}) {
  const f = fixture();
  f.actor.document = { activeElement: focused, designMode };
  f.actor.contentWindow = { document: f.actor.document, setTimeout() {} };
  const event = { key: "Escape", defaultPrevented: false, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false };
  return { f, event };
}

function element(kind, props = {}) {
  return { kind, isContentEditable: false, shadowRoot: null, readOnly: false, disabled: false,
    mozIsTextField: () => kind === "input-text", closest: () => null, ...props };
}

for (const [name, focused, opts, confirm] of [
  ["the page body", element("body"), {}, false],
  ["the Shift-clicked link", element("a"), {}, false],
  ["a button", element("button"), {}, false],
  ["a checkbox", element("input-checkbox"), {}, false],
  ["a read-only text field", element("input-text", { readOnly: true }), {}, false],
  ["a text field", element("input-text"), {}, true],
  ["a textarea", element("textarea"), {}, true],
  ["a contenteditable editor", element("div", { isContentEditable: true }), {}, true],
  ["a designMode document", element("body"), { designMode: "on" }, true],
]) {
  test(`Escape with focus on ${name} ${confirm ? "asks to confirm" : "closes Peek at once"}`, () => {
    const { f, event } = escapeFixture(focused, opts);
    f.actor.on_keydown(event);
    const sent = f.messages.find(m => m.name === "ZenContentHandler:CloseGlance");
    assert.ok(sent);
    assert.equal(sent.data.hasFocused, confirm);
  });
}

test("Escape the page already handled does not touch Peek", () => {
  const { f, event } = escapeFixture(element("a"));
  f.actor.on_keydown({ ...event, defaultPrevented: true });
  assert.equal(f.messages.some(m => m.name === "ZenContentHandler:CloseGlance"), false);
});
