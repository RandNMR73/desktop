import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import test from "node:test";

const source = readFileSync(new URL("../../src/zen/compact-mode/ZenNativeSidebar.sys.mjs", import.meta.url), "utf8")
  .replace(/^import .*;\n/gm, "").replace("export class ZenNativeSidebar", "class ZenNativeSidebar");
const tick = async () => { for (let i = 0; i < 6; ++i) await Promise.resolve(); };

function fixture({ delayed = false, available = true, status = 1, slideDuration = 0, controls = false } = {}) {
  const frames = new Map(), idles = new Map(), timers = new Map(), observations = [], resize = [], sheets = new Set();
  let now = 0, frameId = 0, idleId = 0, timerId = 0, release;
  class Target {
    listeners = new Map();
    addEventListener(name, listener) {
      if (!this.listeners.has(name)) this.listeners.set(name, new Set());
      this.listeners.get(name).add(listener);
    }
    removeEventListener(name, listener) { this.listeners.get(name)?.delete(listener); }
    emit(type, init) {
      for (const listener of [...this.listeners.get(type) ?? []]) {
        const event = { type, target: this, ...init };
        if (typeof listener === "function") listener(event); else listener.handleEvent(event);
      }
    }
  }
  class Node extends Target {
    children = []; parentNode = null; attributes = new Map(); state = "closed"; animations = [];
    style = { values: new Map(), setProperty(name, value) { this.values.set(name, value); },
      getPropertyValue(name) { return this.values.get(name) ?? ""; },
      removeProperty(name) { this.values.delete(name); },
      get pointerEvents() { return this.values.get("pointer-events") ?? ""; },
      set pointerEvents(value) { this.values.set("pointer-events", value); } };
    constructor(id = "") { super(); this.id = id; }
    get isConnected() { return this === root || !!this.parentNode?.isConnected; }
    getAttribute(name) { return this.attributes.get(name) ?? null; }
    hasAttribute(name) { return this.attributes.has(name); }
    setAttribute(name, value) { this.attributes.set(name, value); this.changed(name); }
    removeAttribute(name) { if (this.attributes.delete(name)) this.changed(name); }
    changed(name) {
      for (const o of observations) if (o.active && o.targets.some(([node, opts]) =>
        node === this && opts.attributeFilter.includes(name))) o.callback();
    }
    contains(node) { return node === this || this.children.some(child => child.contains(node)); }
    append(child) { this.moveBefore(child, null); }
    moveBefore(child, before) {
      child.remove();
      this.children.splice(before ? this.children.indexOf(before) : this.children.length, 0, child);
      child.parentNode = this;
    }
    before(child) { this.parentNode.moveBefore(child, this); }
    remove() {
      if (!this.parentNode) return;
      this.parentNode.children.splice(this.parentNode.children.indexOf(this), 1);
      this.parentNode = null;
    }
    getBoundingClientRect() { return rects[this.id] ?? { x: 0, y: 0, width: 0, height: 0 }; }
    getAnimations() { return this.animations; }
    animate(keyframes, timing) {
      const animation = { keyframes, timing, playState: "running",
        cancel() { this.playState = "idle"; } };
      this.animations.push(animation);
      native.animations.push(animation);
      return animation;
    }
    openPopupAtScreen(x, y) {
      if (native.openError) throw Error("popup failed");
      this.position = [x, y]; this.state = "open";
    }
    moveTo(x, y) { this.position = [x, y]; }
    hidePopup() {
      if (this.state === "closed") return;
      this.state = "closed"; this.emit("popuphidden");
    }
  }
  const root = new Node("root"), browser = new Node("browser"), popupSet = new Node("mainPopupSet");
  const toolbox = new Node("navigator-toolbox"), bar = new Node("urlbar");
  root.append(browser); root.append(popupSet); browser.append(toolbox); toolbox.append(bar);
  for (const id of ["titlebar", "zen-sidebar-top-buttons", "nav-bar", "TabsToolbar", "zen-sidebar-foot-buttons"])
    toolbox.append(new Node(id));
  const zoom = new Node("titlebar-max");
  zoom.attributes.set("command", "cmd_maximizeWindow");
  toolbox.querySelector = selector => { assert.equal(selector, ".titlebar-max"); return zoom; };
  browser.append(new Node("zen-tabbox-wrapper"));
  const library = new Node("zen-library");
  browser.append(library);
  for (const name of ["zen-compact-mode", "zen-single-toolbar", "zen-sidebar-expanded"])
    root.attributes.set(name, "true");
  root.attributes.set("zen-native-theme", "");
  const rects = {
    "zen-native-sidebar-layout": { x: -4, y: 4, width: 246, height: 883 },
    "zen-native-sidebar-titlebar-layout": { x: 4, y: 4, width: 230, height: 883 },
    "titlebar": { x: 4, y: 4, width: 230, height: 883 },
  };
  const native = { status, calls: [], activations: [], clears: 0, destroys: 0, moves: [], applyResult: 0, activateResult: 0,
    animations: [], transitions: [], transitionResult: 0, transitionStatus: 0,
    slides: [], slideResult: 0, slideStatus: 0, attaches: [], attachResult: true, offset: null, drawn: true,
    holds: 0, held: false, holdDrawn: false };
  const surface = {
    canTransition: true,
    slideDuration,
    get controlsDrawn() { return native.drawn; },
    get holdDrawn() { return native.holdDrawn; },
    startSlide: (rect, ticket, reveal, right) => {
      native.slides.push({ rect: Array.from(rect), ticket, reveal, right });
      if (native.offset && native.slideResult === 0) native.offset = reveal ? "visible" : "hidden";
      return native.slideResult;
    },
    slideStatus: () => native.slideStatus,
    ...(controls ? {
      attachControls: (rect, hidden, right) => {
        native.attaches.push({ rect: Array.from(rect), hidden, right });
        if (native.attachResult) native.offset = hidden ? "hidden" : "visible";
        return native.attachResult;
      },
      detachControls: () => { native.offset = null; },
      startHold: () => { native.holds++; native.held = true; return true; },
      endHold: () => { native.held = false; },
    } : {}),
    startTransition: (rect, ticket) => { native.transitions.push({ rect: Array.from(rect), ticket }); return native.transitionResult; },
    transitionStatus: () => native.transitionStatus,
    apply: (rect, ticket) => { native.calls.push({ rect: Array.from(rect), ticket }); return native.applyResult; },
    status: () => native.status,
    activate: ticket => { native.activations.push(ticket); return native.activateResult; },
    clear: () => { native.clears++; }, destroy: () => { native.destroys++; },
  };
  bar.view = { isOpen: false };
  bar.moveToolbarForNativePopover = (parent, before, node) => {
    native.moves.push(node); parent.moveBefore(node, before);
  };
  const document = {
    documentElement: root,
    querySelector(selector) {
      assert.equal(selector, "zen-library:is([open], [transitioning])");
      return library.isConnected && (library.hasAttribute("open") || library.hasAttribute("transitioning"))
        ? library : null;
    },
    querySelectorAll: () => popupSet.children,
    getElementById(id) {
      const find = node => node.id === id ? node : node.children.map(find).find(Boolean);
      return find(root);
    },
    createXULElement: () => new Node(), createElementNS: () => new Node(),
  };
  const window = Object.assign(new Target(), {
    document, gURLBar: bar, innerWidth: 1280, innerHeight: 891, mozInnerScreenX: 100, mozInnerScreenY: 50,
    performance: { now: () => now },
    matchMedia: () => ({ matches: false }),
    getComputedStyle: () => ({ getPropertyValue: () => "8px" }),
    requestAnimationFrame(callback) { frames.set(++frameId, callback); return frameId; },
    cancelAnimationFrame(id) { frames.delete(id); },
    requestIdleCallback(callback) { idles.set(++idleId, callback); return idleId; },
    cancelIdleCallback(id) { idles.delete(id); },
    setTimeout(callback, delay) { timers.set(++timerId, { callback, at: now + delay }); return timerId; },
    clearTimeout(id) { timers.delete(id); },
    MouseEvent: class { constructor(type, init) { Object.assign(this, init, { type }); } },
    windowUtils: { USER_SHEET: 1, lastTransactionId: 7, loadSheetUsingURIString: uri => sheets.add(uri),
      removeSheetUsingURIString: uri => sheets.delete(uri) },
    MutationObserver: class {
      active = true; targets = [];
      constructor(callback) { this.callback = callback; observations.push(this); }
      observe(node, opts) { this.targets.push([node, opts]); }
      disconnect() { this.active = false; }
    },
    ResizeObserver: class {
      constructor(callback) { this.callback = callback; resize.push(this); }
      observe() {} disconnect() { this.disconnected = true; }
    },
  });
  const host = { destroys: 0, anchors: [], moveAnchor(parent, before) {
    if (!this.isOpen) return false;
    this.anchors.push([parent, before]); return true;
  }, destroy() { this.destroys++; } };
  const pending = new Promise(resolve => { release = resolve; });
  const context = vm.createContext({
    createNativeSidebarSurface: () => delayed ? pending : Promise.resolve(available ? surface : null),
    ZenUrlbarNativeHost: class { constructor() { return host; } },
  });
  vm.runInContext(source + "\nglobalThis.Controller = ZenNativeSidebar;", context);
  const controller = new context.Controller(window);
  return {
    controller, window, root, browser, toolbox, zoom, bar, library, native, surface, frames, idles, timers, rects, host, sheets, observations, resize,
    release: () => release(available ? surface : null),
    async frame(delta = 16) {
      await tick(); now += delta;
      const callbacks = [...frames.values()]; frames.clear(); callbacks.forEach(fn => fn());
      await tick();
    },
    show() { toolbox.setAttribute("zen-user-show", "true"); },
    hide() { toolbox.removeAttribute("zen-user-show"); },
  };
}

test("compact reveal preserves original controls, applies measured geometry, and becomes idle", async () => {
  const f = fixture(); await f.frame();
  assert.equal(f.controller.isOpen, false);
  f.show(); await f.frame();
  assert.equal(f.toolbox.parentNode, f.controller.panel);
  assert.equal(f.toolbox.children[0], f.bar);
  assert.deepEqual(f.native.moves, [f.toolbox]);
  assert.deepEqual(f.native.calls[0].rect, [4, 4, 230, 883, 1280, 891]);
  assert.deepEqual(f.controller.panel.position, [104, 54]);
  assert.equal(f.controller.panel.hasAttribute("native-ready"), true);
  assert.equal(f.controller.urlbarHost, f.host);
  assert.equal(f.frames.size, 0, "ready surface does not poll");
  f.hide(); await f.frame();
  assert.equal(f.toolbox.parentNode, f.browser);
  assert.equal(f.bar.parentNode, f.toolbox);
  assert.equal(f.controller.panel.state, "closed");
  assert.equal(f.controller.urlbarHost, null);
  assert.equal(f.window.document.getElementById("zen-native-sidebar-layout"), undefined);
});

test("the floating sidebar draws the window buttons macOS only draws in the browser window", async () => {
  const f = fixture(); await f.frame();
  const css = decodeURIComponent([...f.sheets][0]);
  const rule = name => css.match(new RegExp(`#zen-native-sidebar-panel \\.${name} \\{([^}]*)\\}`))?.[1] ?? "";
  assert.match(rule("titlebar-buttonbox"), /appearance: none !important; display: flex !important;/);
  for (const [name, color] of [["close", "#ff5f57"], ["min", "#febc2e"], ["max", "#28c840"]])
    assert.match(rule(`titlebar-${name}`), new RegExp(`--zen-traffic-light: ${color}`));
  assert.match(css, /\.titlebar-button:not\(\.titlebar-restore\) \{\s*display: block !important/);

  const calls = [];
  Object.assign(f.window, { STATE_MAXIMIZED: 1, windowState: 3,
    BrowserCommands: { fullScreen: () => calls.push("fullscreen") },
    maximize: () => calls.push("zoom"), restore: () => calls.push("restore") });
  assert.equal(f.zoom.hasAttribute("command"), false, "the shared command would zoom as well");
  f.zoom.emit("command", { altKey: false });
  f.zoom.emit("command", { altKey: true });
  f.window.windowState = 1;
  f.zoom.emit("command", { altKey: true });
  assert.deepEqual(calls, ["fullscreen", "zoom", "restore"]);
  f.controller.destroy();
  f.zoom.emit("command", { altKey: false });
  assert.equal(calls.length, 3);
});

test("unsupported native bundles keep the original sidebar in place", async () => {
  const f = fixture({ available: false }); f.show(); await f.frame();
  assert.equal(f.controller.isOpen, false);
  assert.equal(f.toolbox.parentNode, f.browser);
  assert.equal(f.native.moves.length, 0);
  assert.equal(f.frames.size, 0);
});

test("an open or transitioning Library keeps the covered sidebar in its original window", async () => {
  for (const attribute of ["open", "transitioning"]) {
    const f = fixture();
    f.library.setAttribute(attribute, "true");
    f.show(); await f.frame();
    assert.equal(f.controller.isOpen, false);
    assert.equal(f.toolbox.parentNode, f.browser);
    assert.equal(f.native.calls.length, 0);
    assert.equal(f.frames.size, 0, "covered controls do not poll for native placement");
    f.library.removeAttribute(attribute);
    f.window.emit("ZenCompactMode:LayoutUpdate"); await f.frame();
    assert.equal(f.controller.isOpen, true, "the normal reveal resumes once the Library closes");
    f.controller.destroy();
  }
});

test("hide or destruction during native loading cannot attach a late popup", async () => {
  for (const destroy of [false, true]) {
    const f = fixture({ delayed: true }); f.show(); await f.frame();
    if (destroy) f.controller.destroy(); else { f.hide(); await f.frame(); }
    f.release(); await f.frame();
    assert.equal(f.toolbox.parentNode, f.browser);
    assert.equal(f.controller.isOpen, false);
    assert.equal(f.native.calls.length, 0);
    assert.equal(f.native.destroys, destroy ? 1 : 0);
    assert.equal(f.frames.size, 0);
  }
});

test("late readiness reveals only the current request and stops waiting", async () => {
  const f = fixture({ status: 0 }); f.show(); await f.frame();
  assert.equal(f.controller.panel.hasAttribute("native-ready"), false);
  const oldTicket = f.native.calls[0].ticket;
  f.window.emit("ZenWorkspaceDataChanged"); await f.frame();
  const newTicket = f.native.calls.at(-1).ticket;
  assert.notEqual(oldTicket, newTicket);
  f.native.status = 1; await f.frame();
  assert.deepEqual(f.native.activations, [newTicket]);
  assert.equal(f.frames.size, 0);
});

test("timeout restores controls and retries only after a fresh reveal", async () => {
  const f = fixture({ status: 0 }); f.show(); await f.frame(); await f.frame(2001);
  assert.equal(f.controller.isOpen, false);
  assert.equal(f.toolbox.parentNode, f.browser);
  assert.equal(f.frames.size, 0);
  f.native.status = 1; f.window.emit("resize"); await f.frame();
  assert.equal(f.controller.isOpen, false);
  f.hide(); await f.frame(); f.show(); await f.frame();
  assert.equal(f.controller.isOpen, true);
  assert.equal(f.controller.panel.hasAttribute("native-ready"), true);
});

test("failed status, popup opening, or unexpected closure restores original controls", async () => {
  for (const failure of ["status", "open", "hidden"]) {
    const f = fixture();
    if (failure === "status") f.native.status = -1;
    if (failure === "open") f.native.openError = true;
    f.show(); await f.frame();
    if (failure === "hidden") f.controller.panel.hidePopup();
    assert.equal(f.toolbox.parentNode, f.browser, failure);
    assert.equal(f.controller.isOpen, false, failure);
    assert.equal(f.controller.panel.hasAttribute("native-ready"), false, failure);
    assert.equal(f.frames.size, 0, failure);
  }
});

test("native fallback, fullscreen, and pinned mode release the popup", async () => {
  for (const change of [
    f => f.root.removeAttribute("zen-native-theme"),
    f => f.root.setAttribute("inDOMFullscreen", "true"),
    f => f.root.setAttribute("zen-compact-mode", "false"),
    f => f.root.setAttribute("customizing", "true"),
  ]) {
    const f = fixture(); f.show(); await f.frame(); change(f); await f.frame();
    assert.equal(f.toolbox.parentNode, f.browser);
    assert.equal(f.controller.isOpen, false);
    assert.equal(f.frames.size, 0);
  }
});

test("hover, popup hold, drag, and rename preserve the existing show policy", async () => {
  for (const name of ["zen-has-hover", "has-popup-menu", "movingtab", "zen-has-empty-tab"]) {
    const f = fixture(); f.toolbox.setAttribute(name, "true"); await f.frame();
    assert.equal(f.controller.isOpen, true, name);
    f.toolbox.removeAttribute(name); await f.frame();
    assert.equal(f.controller.isOpen, false, name);
  }
  const f = fixture(); f.root.setAttribute("zen-renaming-tab", "true"); await f.frame();
  assert.equal(f.controller.isOpen, true);
  f.root.setAttribute("zen-renaming-tab", "false"); await f.frame();
  assert.equal(f.controller.isOpen, false);
});

test("an open editor delays the first move until it closes", async () => {
  const f = fixture(); f.bar.view.isOpen = true; f.show(); await f.frame();
  assert.equal(f.native.moves.length, 0);
  assert.equal(f.frames.size, 0);
  f.bar.view.isOpen = false; f.bar.setAttribute("open", "false"); await f.frame();
  assert.equal(f.controller.isOpen, true);
});

test("finite reveal animation finishes before the original controls move", async () => {
  const f = fixture(); f.toolbox.animations = [{ playState: "running" }];
  f.show(); await f.frame(); assert.equal(f.native.moves.length, 0);
  f.toolbox.animations[0].playState = "finished"; await f.frame();
  assert.equal(f.controller.isOpen, true);
  assert.equal(f.frames.size, 0);
});

test("resize coalesces and updates geometry without moving the live editor", async () => {
  const f = fixture(); f.show(); await f.frame();
  f.rects["zen-native-sidebar-layout"].height = 700;
  f.rects["zen-native-sidebar-titlebar-layout"].height = 700;
  f.window.innerHeight = 708;
  for (let i = 0; i < 20; ++i) f.window.emit("resize");
  assert.equal(f.frames.size, 1);
  await f.frame();
  assert.deepEqual(f.native.calls.at(-1).rect, [4, 4, 230, 700, 1280, 708]);
  assert.equal(f.controller.panel.style.getPropertyValue("--zen-native-sidebar-height"), "700px");
  assert.equal(f.native.moves.length, 1, "resize never detaches the editor");
  assert.equal(f.frames.size, 0);
});

test("destroy cancels readiness and removes listeners, sheets, and temporary nodes once", async () => {
  const f = fixture({ status: 0 }); f.show(); await f.frame();
  f.controller.destroy(); f.controller.destroy(); await f.frame();
  assert.equal(f.toolbox.parentNode, f.browser);
  assert.equal(f.native.destroys, 1);
  assert.equal(f.host.destroys, 1);
  assert.equal(f.sheets.size, 0);
  assert.equal(f.frames.size, 0);
  assert.equal(f.idles.size, 0, "the deferred inactive-Space restyle is cancelled");
  assert.equal(f.root.hasAttribute("zen-native-moving"), false);
  assert.equal(f.controller.panel.isConnected, false);
  assert.ok(f.observations.every(o => !o.active));
  assert.ok(f.resize.every(o => o.disconnected));
  assert.ok([...f.window.listeners.values()].every(listeners => !listeners.size));
});

test("unavailable apply or activation is bounded and restores the original sidebar", async () => {
  for (const result of ["applyResult", "activateResult"]) {
    const f = fixture(); f.native[result] = 1; f.show(); await f.frame();
    assert.equal(f.controller.panel.hasAttribute("native-ready"), false);
    await f.frame(2001);
    assert.equal(f.controller.isOpen, false);
    assert.equal(f.toolbox.parentNode, f.browser);
    assert.equal(f.frames.size, 0);
  }
});

function commitPin(f) {
  f.root.setAttribute("zen-compact-mode", "false");
  f.hide();
  f.window.emit("ZenCompactMode:LayoutUpdate");
  f.window.emit("resize");
}

test("pin keeps original controls hosted until both native and DOM animations finish", async () => {
  const f = fixture(); f.show(); await f.frame();
  const readyTicket = f.native.calls.at(-1).ticket;
  const start = f.surface.startTransition;
  f.surface.startTransition = (...args) => {
    f.window.performance.now = () => 42; // Layout/native submission crossed a refresh tick.
    return start(...args);
  };
  const result = f.controller.pin(() => commitPin(f));
  assert.ok(result);
  assert.equal(f.controller.isPinning, true);
  assert.equal(f.toolbox.parentNode, f.controller.panel);
  assert.deepEqual(f.native.transitions, [{ rect: [0, 0, 230, 891, 1280, 891], ticket: readyTicket }]);
  assert.equal(f.native.animations.length, 5);
  for (const animation of f.native.animations) {
    assert.equal(animation.timing.duration, 80);
    assert.equal(animation.timing.easing, "cubic-bezier(.25,.46,.45,.94)");
    assert.equal(animation.startTime, 42);
  }
  f.native.transitionStatus = 1; await f.frame();
  assert.equal(f.controller.isPinning, true, "native readiness alone cannot detach moving controls");
  f.native.animations.forEach(a => a.playState = "finished"); await f.frame();
  assert.equal(await result, true);
  assert.equal(f.controller.isPinning, false);
  assert.equal(f.toolbox.parentNode, f.browser);
  assert.equal(f.root.hasAttribute("zen-compact-animating"), false);
  await f.frame(); assert.equal(f.frames.size, 0);
  assert.ok(f.native.animations.every(a => a.playState === "idle"));
});

test("pin skips unavailable capability, open editors, reduced motion, fullscreen, and drag", async () => {
  for (const change of [
    f => f.surface.canTransition = false,
    f => f.window.document.querySelectorAll = () => [{ state: "open" }],
    f => f.bar.view.isOpen = true,
    f => f.host.isOpen = true,
    f => f.window.matchMedia = () => ({ matches: true }),
    f => f.window.fullScreen = true,
    f => f.toolbox.setAttribute("movingtab", "true"),
  ]) {
    const f = fixture(); f.show(); await f.frame(); change(f);
    assert.equal(f.controller.pin(() => assert.fail("unsupported animation committed")), null);
    assert.equal(f.native.transitions.length, 0);
  }
});

test("pin cancellation and failures restore one pinned toolbox with no late callbacks", async () => {
  for (const change of [
    f => { f.native.transitionStatus = -1; },
    f => { f.window.innerWidth = 1000; f.window.emit("resize"); },
    f => f.window.emit("ZenWorkspaceDataChanged"),
    f => { f.bar.view.isOpen = true; },
    f => f.root.setAttribute("customizing", "true"),
    f => f.controller.panel.hidePopup(),
    f => f.controller.destroy(),
  ]) {
    const f = fixture(); f.show(); await f.frame();
    const result = f.controller.pin(() => commitPin(f));
    change(f); await f.frame();
    assert.equal(await result, true);
    assert.equal(f.toolbox.parentNode, f.browser);
    assert.equal(f.controller.isPinning, false);
    f.native.transitionStatus = 1; await f.frame(2001);
    assert.equal(f.toolbox.parentNode, f.browser);
    assert.equal(f.frames.size, 0);
  }
});

test("declined native start and timeout finish the committed pin without retrying it", async () => {
  for (const code of [0, 2, 3, 4]) {
    const f = fixture(); f.show(); await f.frame(); f.native.transitionResult = code;
    let commits = 0;
    const result = f.controller.pin(() => { commits++; commitPin(f); });
    if (code === 0) await f.frame(2001);
    assert.equal(await result, true);
    assert.equal(commits, 1);
    assert.equal(f.toolbox.parentNode, f.browser);
    assert.equal(f.root.getAttribute("zen-compact-mode"), "false");
    await f.frame(); assert.equal(f.frames.size, 0);
  }
});

test("open editor changes its return anchor even after the sidebar host closes", async () => {
  const f = fixture(); f.show(); await f.frame(); f.host.isOpen = true;
  f.root.setAttribute("zen-compact-mode", "false"); await f.frame();
  const moves = f.native.moves.length;
  assert.equal(f.controller.moveNavbar(f.browser, f.toolbox), true);
  assert.deepEqual(f.host.anchors, [[f.browser, f.toolbox]]);
  assert.equal(f.native.moves.length, moves, "live editor does not move during toolbar reconstruction");
  f.host.isOpen = false;
  assert.equal(f.controller.moveNavbar(f.browser), false, "normal layout resumes after closing the editor");
});

test("native spring replaces the CSS-first reveal and keeps original controls until hide settles", async () => {
  const f = fixture({ slideDuration: .27770738424096414 }); await f.frame();
  assert.equal(f.root.hasAttribute("zen-native-sidebar-slide"), true);
  f.toolbox.animations = [{ playState: "running" }];
  f.show(); await f.frame();
  assert.equal(f.controller.isSliding, true);
  assert.equal(f.toolbox.parentNode, f.controller.panel);
  assert.equal(f.controller.panel.hasAttribute("native-preparing"), false);
  assert.deepEqual(f.controller.panel.position, [100, 54], "host clips controls at the window edge");
  assert.equal(f.controller.panel.style.getPropertyValue("--zen-native-sidebar-width"), "234px");
  assert.equal(f.native.activations.length, 0, "spring activates atomically from its hidden position");
  assert.equal(f.native.slides[0].reveal, true);
  assert.equal(f.native.animations[0].keyframes[0].translate, "-244px 0px");
  assert.equal(f.native.animations[0].keyframes.at(-1).translate, "0px 0px");
  assert.ok(f.native.animations[0].keyframes.some(k => Number.parseFloat(k.translate) > 0), "underdamped spring overshoots");
  assert.equal(f.native.animations[0].startTime, f.window.performance.now() - 40,
    "controls lead the native frame by Gecko's presentation latency");
  f.native.slideStatus = 1; await f.frame();
  assert.equal(f.controller.isSliding, true, "wait for controls as well as native completion");
  f.native.animations.at(-1).playState = "finished"; await f.frame();
  assert.equal(f.controller.isSliding, false); assert.equal(f.frames.size, 0);
  f.hide(); f.native.slideStatus = 0; await f.frame();
  assert.equal(f.controller.isSliding, true); assert.equal(f.controller.isOpen, true);
  assert.equal(f.native.slides.at(-1).reveal, false);
  const clears = f.native.clears;
  f.native.slideStatus = 1; f.native.animations.at(-1).playState = "finished"; await f.frame();
  // A settled hide parks: the controls stay hosted in the open, click-through
  // panel while the native material's GPU surface is released.
  assert.equal(f.controller.isSliding, false);
  assert.equal(f.controller.isOpen, true); assert.equal(f.toolbox.parentNode, f.controller.panel);
  assert.equal(f.controller.panel.state, "open");
  assert.equal(f.root.hasAttribute("zen-native-sidebar-parked"), true);
  assert.equal(f.controller.panel.style.getPropertyValue("pointer-events"), "none");
  assert.equal(f.controller.panel.hasAttribute("native-ready"), false);
  assert.equal(f.controller.panel.hasAttribute("native-preparing"), true);
  assert.equal(f.native.clears, clears + 1, "parking releases the native surface");
  assert.equal(f.window.listeners.get("mousemove")?.size, 1, "an edge watcher replaces the in-window sliver");
  assert.equal(f.frames.size, 0);
  // A parked reveal starts in the same task, without moving the toolbox again.
  const moves = f.native.moves.length, slides = f.native.slides.length;
  f.native.slideStatus = 0; f.show(); await Promise.resolve();
  assert.equal(f.native.slides.length, slides + 1); assert.equal(f.native.slides.at(-1).reveal, true);
  assert.equal(f.native.moves.length, moves, "parked controls are not moved for the reveal");
  assert.equal(f.root.hasAttribute("zen-native-sidebar-parked"), false);
  assert.equal(f.controller.panel.style.getPropertyValue("pointer-events"), "");
  assert.equal(f.window.listeners.get("mousemove").size, 0);
  // Leaving compact mode releases the panel and returns the controls.
  f.native.slideStatus = 1; f.native.animations.at(-1).playState = "finished"; await f.frame();
  f.root.setAttribute("zen-compact-mode", "false"); await f.frame();
  assert.equal(f.controller.isOpen, false); assert.equal(f.toolbox.parentNode, f.browser);
  assert.equal(f.frames.size, 0);
});

test("reversal replaces one spring without detaching the editor or accepting old completion", async () => {
  const f = fixture({ slideDuration: .28 }); f.show(); await f.frame();
  const first = f.native.animations[0];
  f.rects.titlebar.x = -60;
  f.hide(); await f.frame();
  assert.equal(first.playState, "idle");
  assert.equal(f.native.slides.length, 2); assert.equal(f.native.slides[1].reveal, false);
  assert.equal(f.native.animations[1].keyframes[0].translate, "-64px 0px");
  assert.equal(f.native.moves.length, 1);
  f.show(); await f.frame();
  assert.equal(f.native.slides.length, 3); assert.equal(f.native.slides[2].reveal, true);
  f.native.slideStatus = 1; f.native.animations[2].playState = "finished"; await f.frame();
  assert.equal(f.controller.isSliding, false); assert.equal(f.controller.isOpen, true);
  assert.equal(f.frames.size, 0);
});

test("slide cancellation, timeout and teardown leave one usable toolbox and no recurring callbacks", async () => {
  for (const change of [
    f => { f.native.slideStatus = -1; f.native.status = -1; },
    f => f.controller.destroy(),
    f => f.controller.panel.hidePopup(),
    f => f.root.setAttribute("zen-compact-mode", "false"),
  ]) {
    const f = fixture({ slideDuration: .28 }); f.show(); await f.frame(); change(f); await f.frame(); await f.frame();
    assert.equal(f.controller.isSliding, false); assert.equal(f.controller.isOpen, false);
    assert.equal(f.toolbox.parentNode, f.browser);
    await f.frame(2001); assert.equal(f.frames.size, 0);
  }
  const f = fixture({ slideDuration: .28 }); f.show(); await f.frame(); await f.frame(2001);
  assert.equal(f.controller.isOpen, false); assert.equal(f.root.hasAttribute("zen-native-sidebar-slide"), false);
  assert.equal(f.frames.size, 0);
});

test("reduced motion, editor state and declined spring retain an immediate usable sidebar", async () => {
  for (const change of [
    f => { f.window.matchMedia = () => ({ matches: true }); },
    f => { f.native.slideResult = 2; },
  ]) {
    const f = fixture({ slideDuration: .28 }); change(f); f.show(); await f.frame();
    assert.equal(f.controller.isOpen, true); assert.equal(f.controller.isSliding, false);
    assert.equal(f.controller.panel.hasAttribute("native-preparing"), false);
    assert.equal(f.native.activations.length, 1); assert.equal(f.frames.size, 0);
  }
  const f = fixture({ slideDuration: .28 }); f.bar.view.isOpen = true; f.show(); await f.frame();
  assert.equal(f.controller.isOpen, false); assert.equal(f.root.hasAttribute("zen-native-sidebar-slide"), false);
  f.bar.view.isOpen = false; f.bar.setAttribute("open", "false"); await f.frame();
  assert.equal(f.controller.isSliding, true);
});

test("the rows and the frame behind them slide as one native animation", async () => {
  const f = fixture({ slideDuration: .28, controls: true }); f.native.drawn = false; f.show(); await f.frame();
  const panel = f.controller.panel;
  // A new panel is drawn past the window edge before anything moves.
  assert.equal(f.native.offset, "hidden");
  assert.equal(panel.hasAttribute("native-preparing"), false);
  for (let i = 0; i < 4; ++i) await f.frame();
  assert.equal(f.native.slides.length, 0, "an undrawn sidebar never slides in empty");
  f.native.drawn = true; await f.frame();
  assert.equal(f.native.slides.length, 1); assert.equal(f.native.offset, "visible");
  f.native.slideStatus = 1; await f.frame();
  assert.equal(f.controller.isSliding, false);
  f.hide(); f.native.slideStatus = 0; await f.frame();
  assert.equal(f.native.offset, "hidden");
  f.native.slideStatus = 1; await f.frame();
  assert.equal(f.root.hasAttribute("zen-native-sidebar-parked"), true);
  // Parked rows stay drawn, so a reveal waits for no Gecko repaint.
  assert.equal(panel.hasAttribute("native-ready"), true);
  assert.equal(panel.hasAttribute("native-preparing"), false);
  f.native.slideStatus = 0; f.show(); await Promise.resolve();
  assert.equal(f.native.slides.length, 3); assert.equal(f.native.offset, "visible");
  // A reversal reuses the same attachment.
  f.hide(); await f.frame();
  assert.equal(f.native.slides.at(-1).reveal, false); assert.equal(f.native.attaches.length, 1);
  assert.equal(f.native.animations.length, 0, "Gecko never moves the rows itself");
  f.root.setAttribute("zen-compact-mode", "false"); await f.frame();
  assert.equal(f.native.offset, null, "the docked sidebar gets its rows back in place");
  assert.equal(f.toolbox.parentNode, f.browser); assert.equal(f.frames.size, 0);
});

test("docking keeps the floating frame until the main window has drawn the sidebar", async () => {
  const docked = async () => {
    const f = fixture({ slideDuration: .28, controls: true }); f.show(); await f.frame(); await f.frame();
    f.native.slideStatus = 1; await f.frame();
    f.root.setAttribute("zen-compact-mode", "false"); await f.frame();
    assert.equal(f.controller.panel.state, "closed"); assert.equal(f.toolbox.parentNode, f.browser);
    assert.deepEqual([f.native.holds, f.native.held], [1, true], "held while nothing is drawn yet");
    return f;
  };
  let f = await docked();
  f.window.emit("MozAfterPaint", { transactionId: 7 }); f.native.holdDrawn = true; await f.frame();
  assert.equal(f.native.held, true, "a frame from before docking does not count");
  f.native.holdDrawn = false; f.window.emit("MozAfterPaint", { transactionId: 8 }); await f.frame();
  assert.equal(f.native.held, true, "drawn, not yet on screen");
  f.native.holdDrawn = true; await f.frame();
  assert.equal(f.native.held, false); assert.equal(f.frames.size, 0);
  // No paint ever reported: never leave a stale picture behind.
  f = await docked(); [...f.timers.values()].at(-1).callback();
  assert.equal(f.native.held, false);
  f.window.emit("MozAfterPaint", { transactionId: 9 }); await f.frame(); assert.equal(f.frames.size, 0);
  f = await docked(); f.controller.destroy(); assert.equal(f.native.held, false);
  // Docked again before the first hold ended: the new frame must survive the old one's end.
  f = await docked(); f.native.slideStatus = 0; f.hide(); f.root.setAttribute("zen-compact-mode", "true"); await f.frame();
  f.show(); await f.frame(); await f.frame(); f.native.slideStatus = 1; await f.frame();
  f.root.setAttribute("zen-compact-mode", "false"); await f.frame();
  assert.deepEqual([f.native.holds, f.native.held], [2, true]);
  // Hiding a floating sidebar is not docking.
  f = fixture({ slideDuration: .28, controls: true }); f.show(); await f.frame(); await f.frame();
  f.native.slideStatus = 1; await f.frame(); f.hide(); await f.frame(); await f.frame();
  assert.equal(f.native.holds, 0);
});

test("rows held past the edge always come back when the slide cannot run", async () => {
  // Gecko never reports a new frame: reveal anyway, soon.
  let f = fixture({ slideDuration: .28, controls: true }); f.native.drawn = false; f.show(); await f.frame();
  await f.frame(301); assert.equal(f.native.slides.length, 1);
  // Resized between holding the rows and starting the slide.
  f = fixture({ slideDuration: .28, controls: true }); f.native.drawn = false; f.show(); await f.frame();
  f.window.emit("resize"); await f.frame(); await f.frame(); await f.frame();
  assert.equal(f.native.slides.at(-1)?.reveal, true); assert.equal(f.native.offset, "visible");
  // Reduced motion turned on in the same gap.
  f = fixture({ slideDuration: .28, controls: true }); f.native.drawn = false; f.show(); await f.frame();
  f.window.matchMedia = () => ({ matches: true }); f.window.emit("resize"); await f.frame(); await f.frame();
  assert.equal(f.native.offset, null); assert.equal(f.native.activations.length, 1);
  // The native slide is declined.
  f = fixture({ slideDuration: .28, controls: true }); f.native.slideResult = 5; f.show();
  await f.frame(); await f.frame(); await f.frame();
  assert.equal(f.native.offset, null); assert.equal(f.native.activations.length, 1);
  // The popup cannot be attached: Gecko's own slide still runs.
  f = fixture({ slideDuration: .28, controls: true }); f.native.attachResult = false; f.show(); await f.frame();
  assert.equal(f.native.animations.length, 1); assert.equal(f.controller.isSliding, true);
});

test("a geometry refresh while preparing preserves the first reveal intent", async () => {
  const f = fixture({ slideDuration: .28, status: 0 }); f.show(); await f.frame();
  assert.equal(f.controller.panel.hasAttribute("native-preparing"), true);
  f.window.emit("resize"); await f.frame();
  f.native.status = 1; await f.frame();
  assert.equal(f.controller.isSliding, true);
  assert.equal(f.native.slides.length, 1);
  assert.equal(f.native.slides[0].reveal, true);
  assert.equal(f.native.activations.length, 0);
});

test("a ready renderer waits for the controls popup to finish opening", async () => {
  const f = fixture({ slideDuration: .28, status: 0 }); f.show(); await f.frame();
  f.controller.panel.state = "showing";
  f.native.status = 1; await f.frame();
  assert.equal(f.native.slides.length, 0);
  assert.equal(f.controller.panel.hasAttribute("native-preparing"), true);
  f.controller.panel.state = "open"; await f.frame();
  assert.equal(f.controller.isSliding, true);
  assert.equal(f.native.slides.length, 1);
});

test('completed theme refreshes visible material and recovers stale ownership without polling', async () => {
  const f = fixture(); f.show(); await f.frame();
  const moves = f.native.moves.length, first = f.native.calls.at(-1).ticket;
  f.window.emit('ZenNativeThemeReady'); await f.frame();
  assert.equal(f.controller.isOpen, true);
  assert.ok(f.native.calls.at(-1).ticket > first);
  assert.equal(f.native.moves.length, moves, 'same original controls remain hosted');
  assert.equal(f.frames.size, 0);
  f.native.status = -1;
  f.window.emit('ZenNativeThemeChanged'); await f.frame();
  assert.equal(f.controller.isOpen, false, 'stale request restores usable controls');
  f.native.status = 1;
  f.window.emit('ZenNativeThemeReady'); await f.frame();
  assert.equal(f.controller.isOpen, true, 'new completed theme recovers without closing sidebar');
  assert.equal(f.toolbox.children[0], f.bar);
  assert.equal(f.frames.size, 0);
  f.controller.destroy();
  assert.equal(f.window.listeners.get('ZenNativeThemeReady').size, 0);
  f.window.emit('ZenNativeThemeReady'); await f.frame();
  assert.equal(f.controller.isOpen, false);
});


test("Space render handoffs retain the hosted controls and never replay the reveal", async () => {
  const f = fixture(); f.show(); await f.frame();
  const moves = f.native.moves.length, clears = f.native.clears;
  f.surface.isUpdating = true;
  f.native.status = -1;
  f.window.emit("ZenNativeThemeChanged"); await f.frame();
  assert.equal(f.controller.isOpen, true);
  assert.equal(f.controller.panel.hasAttribute("native-ready"), true);
  f.native.applyResult = 1;
  for (let i = 0; i < 4; i++) await f.frame();
  assert.equal(f.native.moves.length, moves);
  assert.equal(f.native.clears, clears);
  f.native.applyResult = 0; f.native.status = 1; f.surface.isUpdating = false;
  await f.frame();
  assert.equal(f.controller.isOpen, true);
  assert.equal(f.native.moves.length, moves);
  assert.equal(f.native.clears, clears);
  assert.equal(f.frames.size, 0);
});

test("a stalled Space handoff still reaches the bounded fallback", async () => {
  const f = fixture(); f.show(); await f.frame();
  f.surface.isUpdating = true; f.native.status = -1;
  f.window.emit("ZenNativeThemeChanged"); await f.frame();
  f.native.applyResult = 1;
  await f.frame(2100);
  assert.equal(f.controller.isOpen, false);
  assert.equal(f.toolbox.parentNode, f.browser);
  assert.equal(f.frames.size, 0);
});
