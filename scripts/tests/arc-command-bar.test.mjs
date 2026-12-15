/* Any copyright is dedicated to the Public Domain.
 * https://creativecommons.org/publicdomain/zero/1.0/ */
import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFileSync } from "node:fs";
import { HistoryURLPresentation } from "../../src/zen/urlbar/ZenUrlbarHistoryValue.mjs";
import { SavedSitePresentation } from "../../src/zen/urlbar/ZenUrlbarSavedSite.mjs";
import { SiteSearchColors, SiteSearchLabel, SiteSearchMenu, siteSearchEngine, siteSearchPresentation } from "../../src/zen/urlbar/ZenUrlbarSiteSearch.mjs";

// Exercise the real controller with deterministic browser events and frames.
const source = readFileSync(
  new URL("../../src/zen/urlbar/ZenUrlbarController.mjs", import.meta.url),
  "utf8",
)
  .replace(/^import .*;$/gm, "")
  .replace(
    "export class nsZenUrlbarController",
    "globalThis.Controller = class nsZenUrlbarController",
  );
function fixture(dismissed = false, modeEvents = false, little = {}) {
  const prefs = new Map([["zen.urlbar.search-info.dismissed", dismissed]]);
  const elements = [];
  const loadedModules = [];
  const clearedPrefixOwners = [];
  const windowEvents = new Map();
  let motionCalls = 0;
  const events = new Map(),
    frames = new Map(),
    timers = [];
  const attrs = new Map();
  const newtabAttrs = new Map();
  let id = 0,
    listener,
    queries = 0,
    selections = 0;
  const view = {
    isOpen: true,
    visibleRowCount: 3,
    queryContext: { searchString: "" },
    index: -1,
    zenSelectDefaultResult() {
      this.selectedRowIndex = 0;
    },
    get selectedRowIndex() {
      return this.index;
    },
    set selectedRowIndex(value) {
      this.index = value;
      selections++;
    },
  };
  const element = () => {
    const handlers = new Map();
    const node = {
      append() {},
      setAttribute() {},
      contains: () => false,
      addEventListener(name, fn) {
        handlers.set(name, fn);
      },
      click() {
        handlers.get("click")?.();
      },
    };
    elements.push(node);
    return node;
  };
  const urlbar = {
    value: "",
    view,
    searchMode: null,
    style: { removeProperty() {}, setProperty() {} },
    inputField: { focus() {} },
    append() {},
    toggleAttribute(k, value) {
      if (value === undefined) value = !attrs.has(k);
      if (value) attrs.set(k, "");
      else attrs.delete(k);
    },
    controller: {
      addListener(l) {
        listener = l;
      },
    },
    _setPlaceholder() {},
    search(value) { this.value = value; },
    handleRevert() {},
    setURI() {},
    updateTextOverflow() {},
    setPageProxyState() {},
    setAttribute(k, v) {
      attrs.set(k, v);
    },
    removeAttribute(k) {
      attrs.delete(k);
    },
    getAttribute(k) {
      return attrs.get(k);
    },
    hasAttribute(k) {
      return attrs.has(k);
    },
    addEventListener(k, f) {
      const list = events.get(k) || [];
      list.push(f);
      events.set(k, list);
    },
    startQuery() {
      queries++;
    },
  };
  // Chrome-window DOM pieces used by setup outside the command bar itself
  // (upstream's acrylic underlay behind the expanded URL bar).
  const xulElement = (tag) => {
    const attributes = new Map();
    return {
      tagName: tag,
      id: "",
      style: {},
      setAttribute: (k, v) => attributes.set(k, String(v)),
      removeAttribute: (k) => attributes.delete(k),
      hasAttribute: (k) => attributes.has(k),
      getAttribute: (k) => attributes.get(k) ?? null,
      append() {},
      remove() {},
      addEventListener() {},
    };
  };
  class Observer {
    constructor(callback) {
      this.callback = callback;
    }
    observe() {}
    disconnect() {}
  }
  const context = vm.createContext({
    MutationObserver: Observer,
    ResizeObserver: Observer,
    HistoryURLPresentation,
    SavedSitePresentation,
    SiteSearchMenu,
    SiteSearchColors,
    SiteSearchLabel,
    siteSearchEngine,
    siteSearchPresentation,
    Services: {
      prefs: {
        getBoolPref: (key, fallback) => prefs.get(key) ?? fallback,
        getStringPref: (key, fallback) => prefs.get(key) ?? fallback,
        setBoolPref: (key, value) => prefs.set(key, value),
      },
    },
    UrlbarShared: { RESULT_SOURCE: { TABS: 4 } },
    gURLBar: urlbar,
    gBrowser: { selectedTab: { image: "https://fixture.invalid/favicon.ico", hasAttribute: () => false,
      documentGlobal: { closed: false }, _visuallySelected: true } },
    gNavToolbox: { querySelectorAll: () => [{
      setAttribute: (name, value) => newtabAttrs.set(name, value),
      removeAttribute: name => newtabAttrs.delete(name),
    }] },
    gReduceMotion: false,
    gZenUIManager: { motion: { animate() { motionCalls++; return Promise.resolve(); } } },
    gZenVerticalTabsManager: { _hasSetSingleToolbar: true },
    document: {
      documentElement: {
        hasAttribute: name => name === "zen-little-window" && !!little.attribute,
      },
      getElementById: () => ({ hidden: false, prepend() {}, append() {}, addEventListener() {}, setAttribute() {}, doCommand() {},
        style: { removeProperty() {}, setProperty() {} } }),
      createElementNS: element,
      createXULElement: xulElement,
      l10n: {
        setAttributes(input) {
          input.placeholder = "Search or Enter URL…";
        },
      },
    },
    XPCOMUtils: { defineLazyPreferenceGetter() {} },
    ChromeUtils: {
      importESModule(uri) {
        loadedModules.push(uri);
        return {
          registerZenUrlbarProviders() {},
          clearCommandPrefixSession(owner) { clearedPrefixOwners.push(owner); },
          nsZenSiteDataPanel: class {},
          ZenDeveloperMode: class { addressEditorAnchor() { return null; } },
        };
      },
    },
    window: {
      devicePixelRatio: 2,
      MutationObserver: Observer,
      ResizeObserver: Observer,
      windowUtils: {
        getBoundsWithoutFlushing: () => ({ top: 0, left: 0, width: 0, height: 0 }),
      },
      _zenLittleWindow: !!little.startup,
      _zenLittleWindowInput: !!little.input,
      addEventListener(name, callback) { windowEvents.set(name, callback); },
      requestAnimationFrame(fn) {
        frames.set(++id, fn);
        return id;
      },
      cancelAnimationFrame(i) {
        frames.delete(i);
      },
    },
    setTimeout(fn) {
      timers.push(fn);
    },
    console,
  });
  context.window.document = context.document;
  if (modeEvents) {
    let mode = null;
    Object.defineProperty(urlbar, "searchMode", {
      get() { return mode; },
      set(value) {
        mode = value;
        windowEvents.get("Zen:UrlbarSearchModeChanged")?.({ detail: { searchMode: value } });
      },
    });
    attrs.set("breakout-extend", "true");
  }
  vm.runInContext(source, context);
  const controller = new context.Controller();
  controller.init();
  const flushFrames = () => {
    const queue = [...frames.values()];
    frames.clear();
    queue.forEach((f) => f());
  };
  return {
    controller,
    window: context.window,
    loadedModules,
    clearedPrefixOwners,
    prefs,
    elements,
    urlbar,
    view,
    frames,
    attrs,
    newtabAttrs,
    tab: context.gBrowser.selectedTab,
    browser: context.gBrowser,
    flushTimers() { while (timers.length) timers.shift()(); },
    open() {
      controller.onUrlbarOpen();
      while (timers.length) timers.shift()();
    },
    input(value) {
      urlbar.value = value;
      urlbar.valueIsTyped = true;
      (events.get("input") || []).forEach((f) => f({}));
    },
    blur() { (events.get("blur") || []).forEach(f => f({})); },
    key(key, properties = {}) {
      const event = { key, target: urlbar.inputField, prevented: false, stopped: false,
        preventDefault() { this.prevented = true; },
        stopImmediatePropagation() { this.stopped = true; }, ...properties };
      for (const handler of events.get("keydown") || []) {
        handler(event);
        if (event.stopped) break;
      }
      return event;
    },
    results(context = view.queryContext) {
      listener.onQueryResults(context);
      listener.onQueryFinished(context);
    },
    flushFrames,
    get motionCalls() { return motionCalls; },
    get queries() {
      return queries;
    },
    get selections() {
      return selections;
    },
  };
}
test("reverse focus targets only an empty Space's available dock after closing", () => {
  for (const { empty, little, available, accepts, expected } of [
    { empty: true, available: true, accepts: true, expected: "dock" },
    { empty: true, available: true, accepts: false, expected: "browser" },
    { empty: true, available: false, expected: "browser" },
    { empty: false, available: true, accepts: true, expected: "browser" },
    { empty: true, little: true, available: true, accepts: true, expected: "browser" },
  ]) {
    const f = fixture(false, false, { startup: little });
    const calls = [];
    f.attrs.set("breakout-extend", "true");
    f.tab.hasAttribute = name => empty && name === "zen-empty-tab";
    f.urlbar.handleRevert = () => calls.push("revert");
    f.view.close = () => { calls.push("close"); f.view.isOpen = false; };
    f.browser.selectedBrowser = { focus: () => calls.push("browser") };
    if (available) f.window.gZenWorkspaces = { workspaceIcons: { focusCollection() {
      calls.push("dock"); return accepts;
    } } };
    const event = f.key("Tab", { shiftKey: true });
    assert.ok(event.prevented && event.stopped);
    assert.deepEqual(calls.slice(0, 2), ["revert", "close"]);
    assert.equal(calls.at(-1), expected);
    if (!empty || little) assert.ok(!calls.includes("dock"));
  }
});

test("reverse focus retains its composition, modifier, target and popover guards", () => {
  for (const properties of [{ shiftKey: false }, { ctrlKey: true }, { altKey: true },
    { metaKey: true }, { isComposing: true }, { target: {} }, { key: "ArrowLeft" },
    { closed: true }]) {
    const f = fixture();
    if (!properties.closed) f.attrs.set("breakout-extend", "true");
    f.tab.hasAttribute = name => name === "zen-empty-tab";
    let closes = 0, focuses = 0;
    f.view.close = () => closes++;
    f.browser.selectedBrowser = { focus: () => focuses++ };
    f.window.gZenWorkspaces = { workspaceIcons: { focusCollection() { focuses++; return true; } } };
    const event = f.key("Tab", { shiftKey: true, ...properties });
    assert.equal(event.prevented, false);
    assert.equal(event.stopped, false);
    assert.equal(closes, 0);
    assert.equal(focuses, 0);
  }
});

test("closing the command bar releases its window's prefix history", () => {
  const f = fixture();
  f.controller.onUrlbarClose();
  assert.deepEqual(f.clearedPrefixOwners, [f.window]);
});

function immediateSearchFixture() {
  const f = fixture();
  const engines = [{ name: "YouTube", aliases: ["youtube.com"] },
    { name: "Custom Docs", aliases: ["docs", "@docs"] },
    { name: "Hidden", aliases: ["hidden.example"], hidden: true }];
  f.urlbar.controller.engineStore = { initialized: true, getEngines: () => engines };
  return f;
}

test("Tab and Space enter a fully typed site alias before query results arrive", () => {
  for (const key of ["Tab", " "]) {
    for (const [alias, engineName] of [["youtube.com", "YouTube"], ["@docs", "Custom Docs"]]) {
      const f = immediateSearchFixture();
      f.input(alias);
      assert.equal(f.view.queryContext.searchString, "", "query still pending");
      const event = f.key(key);
      assert.ok(event.prevented && event.stopped);
      assert.equal(f.urlbar.searchMode.engineName, engineName);
      assert.equal(f.urlbar.searchMode.entry, "tabtosearch");
      assert.equal(f.urlbar.value, "");
      f.key("Backspace");
      assert.equal(f.urlbar.searchMode, null);
      assert.equal(f.urlbar.value, alias + (key === " " ? " " : ""));
    }
  }
});

test("immediate site search does not infer a completion or consume ordinary input", () => {
  for (const value of ["you", "youtube", "youtube.com/", "https://youtube.com",
    "youtube.com query", "youtube.com ", "unknown.example", "hidden.example"]) {
    const f = immediateSearchFixture(); f.input(value);
    assert.equal(f.key("Tab").prevented, false, value);
    assert.equal(f.urlbar.searchMode, null);
    assert.equal(f.urlbar.value, value);
  }
});

test("immediate shortcut respects preferences, focus, composition and existing scopes", () => {
  for (const change of [
    f => f.prefs.set("zen.urlbar.tab-to-search", false),
    f => f.urlbar.controller.engineStore.initialized = false,
    f => f.urlbar.valueIsTyped = false,
  ]) {
    const f = immediateSearchFixture(); f.input("youtube.com"); change(f);
    assert.equal(f.key("Tab").prevented, false);
    assert.equal(f.urlbar.value, "youtube.com");
  }
  const scoped = immediateSearchFixture();
  scoped.input("youtube.com");
  scoped.urlbar.searchMode = { engineName: "Other", isPreview: false };
  let selection;
  scoped.urlbar.setSelectionRange = (start, end) => { selection = [start, end]; };
  assert.equal(scoped.key("Tab").prevented, true);
  assert.equal(scoped.urlbar.searchMode.engineName, "Other", "Tab does not enter the typed alias inside a scope");
  assert.equal(scoped.urlbar.value, "youtube.com");
  assert.deepEqual(selection, [11, 11], "Tab accepts the existing field text");
  for (const properties of [{ shiftKey: true }, { ctrlKey: true }, { altKey: true },
    { metaKey: true }, { isComposing: true }, { target: {} }]) {
    const f = immediateSearchFixture(); f.input("youtube.com");
    assert.equal(f.key("Tab", properties).prevented, false);
    assert.equal(f.urlbar.searchMode, null);
  }
  const f = immediateSearchFixture(); f.input("youtube.com");
  f.prefs.set("zen.urlbar.space-to-search", false);
  assert.equal(f.key(" ").prevented, false);
  assert.equal(f.key("Tab").prevented, true);
});

test("dismissing a site scope keeps its restored alias as text through late results", () => {
  const f = immediateSearchFixture();
  assert.equal(f.urlbar._zenShouldSuppressSearchMode("typed", undefined), false);
  f.input("youtube.com"); f.key(" "); f.key("Backspace");
  assert.equal(f.urlbar.value, "youtube.com ");
  assert.equal(f.urlbar._zenShouldSuppressSearchMode("typed", "YouTube"), true);
  assert.equal(f.urlbar._zenShouldSuppressSearchMode("typed", "Other"), false);
  assert.equal(f.urlbar._zenShouldSuppressSearchMode("keywordoffer", "YouTube"), false);
  f.input("youtube.com query");
  assert.equal(f.urlbar._zenShouldSuppressSearchMode("typed", "YouTube"), true);
  f.input("docs");
  assert.equal(f.urlbar._zenShouldSuppressSearchMode("typed", "YouTube"), false);
  f.key("Tab");
  assert.equal(f.urlbar.searchMode.engineName, "Custom Docs");
});

test("a typed site shortcut works before the command popup has opened", () => {
  for (const key of ["Tab", " "]) {
    const f = immediateSearchFixture();
    f.view.isOpen = false;
    f.input("youtube.com");
    assert.equal(f.key(key).prevented, true);
    assert.equal(f.urlbar.searchMode.entry, "tabtosearch");
    assert.equal(f.urlbar.searchMode.engineName, "YouTube");
    f.key("Backspace");
    assert.equal(f.urlbar.searchMode, null);
    assert.equal(f.urlbar.value, "youtube.com" + (key === " " ? " " : ""));
  }
});

test("restored-site suppression ends when the bar closes or a scope is entered again", () => {
  for (const reset of [f => f.controller.onUrlbarClose(), f => f.key("Tab")]) {
    const f = immediateSearchFixture();
    f.input("youtube.com"); f.key("Tab"); f.key("Backspace");
    assert.equal(f.urlbar._zenShouldSuppressSearchMode("typed", "YouTube"), true);
    reset(f);
    assert.equal(f.urlbar._zenShouldSuppressSearchMode("typed", "YouTube"), false);
  }
});

test("Little windows retain URL and site controls without loading the full Developer Mode toolbar", () => {
  for (const little of [{}, { startup: true }, { attribute: true }]) {
    const f = fixture(false, false, little);
    const expected = !little.startup && !little.attribute;
    assert.equal(!!f.window.gZenDeveloperMode, expected);
    assert.equal(f.loadedModules.some(uri => uri.endsWith("/ZenDeveloperMode.sys.mjs")), expected);
    assert.ok(f.window.gZenSiteDataPanel);
    f.open();
    assert.equal(f.queries, 1);
  }
});

test("empty opening queries once and coalesces selection into one frame", () => {
  const f = fixture();
  f.open();
  f.open();
  assert.equal(f.queries, 1);
  assert.equal(f.urlbar.searchMode.source, 4);
  f.view.isOpen = false;
  f.results();
  assert.equal(f.frames.size, 1);
  f.view.isOpen = true;
  f.flushFrames();
  assert.equal(f.view.selectedRowIndex, 0);
  assert.equal(f.selections, 1);
  f.results();
  f.flushFrames();
  assert.equal(f.selections, 1);
});
test("typing leaves the hidden tabs restriction before the native input query", () => {
  const f = fixture();
  f.open();
  f.view.isOpen = false;
  f.results();
  f.input("a web search");
  f.view.isOpen = true;
  f.flushFrames();
  assert.equal(f.urlbar.searchMode, null);
  assert.equal(f.selections, 0);
  assert.equal(f.attrs.has("zen-arc-open-tabs"), false);
  assert.equal(f.queries, 1, "no duplicate input query");
  f.input("");
  assert.equal(f.urlbar.searchMode.source, 4);
  assert.equal(f.queries, 1);
});
test("explicit engine/history/bookmark modes survive empty input and close", () => {
  for (const mode of [
    { engineName: "YouTube", isPreview: false },
    { source: 1, isPreview: false },
    { source: 2, isPreview: true },
  ]) {
    const f = fixture();
    f.urlbar.searchMode = mode;
    f.open();
    f.input("");
    f.controller.onUrlbarClose();
    assert.equal(f.urlbar.searchMode, mode);
    assert.equal(f.queries, 0);
  }
});
test("a site mode replacing the preview is never cleared by its old owner", () => {
  const f = fixture();
  f.open();
  const mode = { engineName: "YouTube", isPreview: false };
  f.urlbar.searchMode = mode;
  f.input("cats");
  assert.equal(f.urlbar.searchMode, mode);
});
test("arrow, Tab, Enter, and Escape cancel pending preselection", () => {
  for (const key of ["ArrowDown", "ArrowUp", "Tab", "Enter", "Escape"]) {
    const f = fixture();
    f.open();
    f.view.isOpen = false;
    f.results();
    f.key(key);
    f.view.isOpen = true;
    f.view.index = 1;
    f.flushFrames();
    f.results();
    f.flushFrames();
    assert.equal(f.view.index, 1, key);
    assert.equal(f.selections, 0, key);
  }
});
test("closing cancels pending work and reopening starts a fresh preview", () => {
  const f = fixture();
  f.open();
  f.view.isOpen = false;
  f.results();
  f.controller.onUrlbarClose();
  f.view.isOpen = false;
  f.flushFrames();
  assert.equal(f.urlbar.searchMode, null);
  assert.equal(f.selections, 0);
  f.open();
  assert.equal(f.queries, 1);
  f.view.isOpen = true;
  f.open();
  assert.equal(f.queries, 2);
});
test("stale query callbacks and empty/closed views cannot select a row", () => {
  const f = fixture();
  f.open();
  f.results({ searchString: "" });
  f.flushFrames();
  assert.equal(f.selections, 0);
  f.view.isOpen = false;
  f.results();
  f.flushFrames();
  assert.equal(f.selections, 0);
  f.view.isOpen = true;
  f.view.visibleRowCount = 0;
  f.results();
  f.flushFrames();
  assert.equal(f.selections, 0);
  f.view.visibleRowCount = 3;
  f.results();
  f.flushFrames();
  assert.equal(f.selections, 1);
});
test("an existing keyboard selection is not overwritten", () => {
  const f = fixture();
  f.open();
  f.view.index = 2;
  f.results();
  f.flushFrames();
  assert.equal(f.view.index, 2);
  assert.equal(f.selections, 0);
});

test("Firefox confirming a preview on query start does not lose ownership", () => {
  const f = fixture();
  f.open();
  f.urlbar.searchMode.isPreview = false;
  f.results();
  f.flushFrames();
  assert.equal(f.selections, 1);
  f.input("search the web");
  assert.equal(f.urlbar.searchMode, null);
});

test("a final result batch may rebuild the default selected row", () => {
  const f = fixture();
  f.open();
  f.results();
  f.flushFrames();
  f.view.index = -1;
  f.results();
  f.flushFrames();
  assert.equal(f.view.index, 0);
  f.key("ArrowDown");
  f.view.index = -1;
  f.results();
  f.flushFrames();
  assert.equal(f.view.index, -1);
});

test("dismissed search education does not allocate or expose its controls", () => {
  const f = fixture(true);
  f.open();
  assert.equal(f.attrs.has("zen-search-info-dismissed"), true);
  assert.equal(f.elements.length, 0);
  assert.equal(f.queries, 1);
});

test("Dismiss persists across reopen and a fresh controller", () => {
  const f = fixture();
  f.open();
  f.elements.find((x) => x.id === "zen-urlbar-search-info-dismiss").click();
  assert.equal(f.prefs.get("zen.urlbar.search-info.dismissed"), true);
  assert.equal(f.attrs.has("zen-search-info-dismissed"), true);
  const count = f.elements.length;
  f.controller.onUrlbarClose();
  f.open();
  assert.equal(f.elements.length, count);
  const restarted = fixture(f.prefs.get("zen.urlbar.search-info.dismissed"));
  restarted.open();
  assert.equal(restarted.elements.length, 0);
});


test("ordinary typing exits the automatic tabs preview without pulsing the panel", () => {
  const f = fixture(false, true);
  f.open();
  assert.equal(f.motionCalls, 0, "automatic preview entry is quiet");
  f.input("ordinary query");
  assert.equal(f.urlbar.searchMode, null);
  assert.equal(f.motionCalls, 0, "automatic preview exit is quiet");
  f.input("");
  f.input("second query");
  assert.equal(f.motionCalls, 0, "repeated empty/query transitions stay quiet");
});

test("a deliberate mode change after automatic preview cleanup still animates", async () => {
  const f = fixture(false, true);
  f.open();
  f.input("query");
  f.urlbar.searchMode = { source: 1, isPreview: false };
  assert.equal(f.motionCalls, 1);
  await Promise.resolve();
  f.urlbar.searchMode = null;
  assert.equal(f.motionCalls, 2, "deliberate mode exit retains its feedback");
});


test("Little empty search retains normal navigation sources rather than Tabs search mode", () => {
  const f = fixture(false, false, {startup:true, input:true});
  f.open();
  assert.equal(f.urlbar.searchMode, null);
  assert.equal(f.queries, 1);
  assert.equal(f.urlbar.hasAttribute("zen-arc-open-tabs"), true);
  assert.equal(f.urlbar.hasAttribute("zen-little-url-editor"), false);
});

test("loaded Little editor preserves its address while querying its preview", () => {
  const f = fixture(false, false, {startup:true});
  f.urlbar.value = "https://fixture.invalid/current";
  f.open();
  assert.equal(f.urlbar.value, "https://fixture.invalid/current");
  assert.equal(f.urlbar.hasAttribute("zen-little-url-editor"), true);
  assert.equal(f.urlbar.hasAttribute("zen-arc-url-editor"), false);
  assert.equal(f.queries, 1);
  assert.equal(f.urlbar.searchMode, null);
});

test("keyboard address preview preserves the selected URL and preselects a real result", () => {
  const f = fixture();
  f.urlbar.value = "https://fixture.invalid/current";
  f.attrs.set("pageproxystate", "valid");
  f.open();
  assert.equal(f.urlbar.value, "https://fixture.invalid/current");
  assert.equal(f.urlbar.hasAttribute("zen-arc-address-preview"), true);
  assert.equal(f.urlbar.hasAttribute("zen-arc-url-editor"), false, "centered geometry stays independent");
  assert.equal(f.urlbar.searchMode, null);
  assert.equal(f.queries, 1);
  f.results();
  assert.equal(f.view.selectedRowIndex, 0);
  f.input("changed query");
  assert.equal(f.urlbar.hasAttribute("zen-arc-address-preview"), false);
  assert.equal(f.urlbar.hasAttribute("zen-arc-open-tabs"), false);
  f.view.index = -1;
  f.results();
  assert.equal(f.view.selectedRowIndex, -1, "late preview results do not override a typed search");
});

test("typed URLs and explicit search modes never enter current-address preview", () => {
  for (const kind of ["typed", "search-mode", "new-tab"]) {
    const f = fixture();
    f.urlbar.value = "https://fixture.invalid/current";
    f.attrs.set("pageproxystate", "valid");
    if (kind === "typed") f.urlbar.valueIsTyped = true;
    if (kind === "search-mode") f.urlbar.searchMode = { engineName: "Chosen engine" };
    if (kind === "new-tab") f.attrs.set("zen-newtab", "true");
    f.open();
    assert.equal(f.urlbar.hasAttribute("zen-arc-address-preview"), false, kind);
  }
});

test("closing the address preview clears its mode before a blank new-tab query", () => {
  const f = fixture();
  f.urlbar.value = "https://fixture.invalid/current";
  f.attrs.set("pageproxystate", "valid");
  f.open();
  f.controller.onUrlbarClose();
  assert.equal(f.urlbar.hasAttribute("zen-arc-address-preview"), false);
  assert.equal(f.urlbar.hasAttribute("zen-arc-open-tabs"), false);
  f.attrs.set("zen-newtab", "true");
  f.urlbar.value = "";
  f.open();
  assert.equal(f.urlbar.searchMode.source, 4);
  assert.equal(f.urlbar.hasAttribute("zen-arc-address-preview"), false);
});

test("an address preview replaces cached startup-tab results even after external focus cleanup", () => {
  const f = fixture();
  delete f.window._zenLittleWindow;
  f.open();
  assert.equal(f.urlbar.hasAttribute("zen-little-url-editor"), false);
  assert.equal(f.queries, 1);
  f.urlbar.searchMode = null;
  f.urlbar.value = "https://fixture.invalid/current";
  f.attrs.set("pageproxystate", "valid");
  f.open();
  assert.equal(f.queries, 2, "address destinations get a fresh query");
  assert.equal(f.urlbar.hasAttribute("zen-arc-address-preview"), true);
  assert.equal(f.urlbar.hasAttribute("zen-little-url-editor"), false);
  f.results();
  assert.equal(f.view.selectedRowIndex, 0);
});

test("Escape and blur clear a prepared preview before its popover opens", () => {
  for (const cancel of [f => f.key("Escape"), f => f.blur()]) {
    const f = fixture(); f.view.isOpen = false;
    f.attrs.set("zen-arc-address-preview", ""); f.attrs.set("zen-arc-open-tabs", "");
    cancel(f);
    assert.ok(!f.attrs.has("zen-arc-address-preview"));
    assert.ok(!f.attrs.has("zen-arc-open-tabs"));
    assert.equal(f.view.isOpen, false);
  }
});

test("Escape and blur release new-tab selection when results never opened the popover", () => {
  for (const cancel of [f => f.key("Escape"), f => f.blur()]) {
    const f = fixture(); f.view.isOpen = false;
    const token = {};
    assert.ok(f.controller.handleNewTab(false, false, "tab", true, token));
    assert.ok(f.newtabAttrs.has("in-urlbar"));
    assert.equal(f.tab._visuallySelected, false);
    cancel(f);
    assert.equal(f.urlbar._zenHandleUrlbarClose, null);
    f.flushTimers();
    assert.ok(!f.attrs.has("zen-newtab"));
    assert.ok(!f.attrs.has("zen-arc-open-tabs"));
    assert.ok(!f.newtabAttrs.has("in-urlbar"));
    assert.ok(f.tab._visuallySelected);
    assert.ok(!f.controller.isOwner(token.id));
  }
});

test("a prepared-session cancellation cannot clear the next new-tab session", () => {
  const f = fixture(); f.view.isOpen = false;
  const first = {}, second = {};
  f.controller.handleNewTab(false, false, "tab", true, first);
  f.blur();
  f.controller.handleNewTab(false, false, "tab", true, second);
  const nextClose = f.urlbar._zenHandleUrlbarClose;
  f.flushTimers();
  assert.ok(f.controller.isOwner(second.id));
  assert.equal(f.urlbar._zenHandleUrlbarClose, nextClose);
  assert.ok(f.attrs.has("zen-newtab"));
  assert.ok(f.attrs.has("zen-arc-open-tabs"));
  assert.ok(f.newtabAttrs.has("in-urlbar"));
  assert.equal(f.tab._visuallySelected, false);
});

test("prepared-session cleanup leaves visible popovers to their normal close path", () => {
  for (const cancel of [f => f.key("Escape"), f => f.blur()]) {
    const f = fixture(), token = {};
    f.controller.handleNewTab(false, false, "tab", true, token);
    const close = f.urlbar._zenHandleUrlbarClose;
    cancel(f); f.flushTimers();
    assert.ok(f.controller.isOwner(token.id));
    assert.equal(f.urlbar._zenHandleUrlbarClose, close);
    assert.ok(f.newtabAttrs.has("in-urlbar"));
  }
});
