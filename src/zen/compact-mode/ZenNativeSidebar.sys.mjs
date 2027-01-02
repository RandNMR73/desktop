/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { createNativeSidebarSurface } from "resource:///modules/zen/ZenNativeTheme.sys.mjs";
import { ZenUrlbarNativeHost } from "resource:///modules/ZenUrlbarNativeHost.sys.mjs";

const SHOW_ATTRIBUTES = ["zen-has-hover", "zen-user-show", "zen-has-empty-tab",
  "flash-popup", "has-popup-menu", "movingtab", "zen-compact-mode-active"];
const ROOT_ATTRIBUTES = ["zen-compact-mode", "zen-compact-animating", "zen-single-toolbar",
  "zen-sidebar-expanded", "zen-right-side", "zen-no-padding", "customizing", "inDOMFullscreen",
  "supress-primary-adjustment", "zen-renaming-tab", "zen-native-theme", "style"];
const EVENTS = ["resize", "sizemodechange", "fullscreen", "activate", "ZenCompactMode:LayoutUpdate",
  "ZenCompactMode:Toggled", "ZenWorkspaceDataChanged", "ZenWorkspacesUIUpdate", "ZenNativeThemeChanged",
  "ZenNativeThemeReady"];
const glyph = shape => "data:image/svg+xml," + encodeURIComponent(
  `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 12 12' fill='none' stroke='#000' stroke-width='1.1' stroke-linecap='round' opacity='.55'>${shape}</svg>`);
const CSS = `
:root[zen-native-moving] zen-workspace:not([active]) {
  display: none !important;
}
/* Hidden at 0.001, not 0: Stylo flags every element under opacity 0
 * (IS_IN_OPACITY_ZERO_SUBTREE), so crossing exactly 0 re-cascades the whole
 * toolbox, ~2200 elements and ~15 ms, on every reveal and hide. 0.001 is
 * below one 8-bit step: nothing shows either way. */
:root[zen-native-sidebar-slide][zen-compact-mode="true"] #navigator-toolbox {
  opacity: 0.001 !important; transition: none !important;
}
:root[zen-native-sidebar-slide] #zen-native-sidebar-layout {
  translate: none !important; transition: none !important;
}
:root[zen-compact-mode="true"][zen-single-toolbar="true"][zen-sidebar-expanded="true"]
  :is(#navigator-toolbox, #zen-native-sidebar-layout) {
  /* Arc's floating frame is inset 5pt on each outer edge. The shared compact
     layout uses half this value for the inset and the full value for height. */
  --zen-compact-float: 10px !important;
}
#zen-native-sidebar-layout {
  display: flex; flex-direction: column; box-sizing: border-box;
  min-width: var(--zen-toolbox-min-width); flex: none;
  visibility: hidden !important; pointer-events: none !important;
}
#zen-native-sidebar-titlebar-layout {
  display: flex; flex: 1; min-height: 0; box-sizing: border-box;
  visibility: hidden !important; pointer-events: none !important;
}
#zen-native-sidebar-layout[native-pinning] {
  position: relative !important; inset: auto !important;
  padding: 0 !important; margin: 0 !important; min-width: 0 !important;
  max-width: none !important; translate: none !important; transition: none !important;
  order: 0 !important;
}
:root[zen-right-side="true"] #zen-native-sidebar-layout[native-pinning] { order: 10 !important; }
#zen-native-sidebar-panel {
  appearance: none !important; background: transparent !important;
  /* This hosts toolbar controls, not menu content. A generic panel widens
     color-scheme to light dark and introduces MenuText through its shadow
     content, changing the same controls' palette when they move here. */
  color-scheme: var(--toolbar-color-scheme) !important;
  --panel-text-color: var(--toolbar-text-color);
  border: 0 !important; margin: 0 !important; padding: 0 !important;
  min-width: var(--zen-native-sidebar-width) !important;
  max-width: var(--zen-native-sidebar-width) !important;
  --panel-background: transparent; --panel-border-color: transparent;
  -moz-window-shadow: none !important;
}
#zen-native-sidebar-panel::part(content) {
  min-width: var(--zen-native-sidebar-width) !important;
  max-width: var(--zen-native-sidebar-width) !important;
  height: var(--zen-native-sidebar-height) !important;
  overflow: visible !important; margin: 0 !important; padding: 0 !important;
  background: transparent !important; border: 0 !important;
}
#zen-native-sidebar-panel #navigator-toolbox {
  position: relative !important;
  color: var(--toolbar-text-color) !important;
  flex: none !important;
  left: var(--zen-native-toolbox-left) !important; top: var(--zen-native-toolbox-top) !important;
  right: auto !important; bottom: auto !important;
  width: var(--zen-native-toolbox-width) !important;
  height: var(--zen-native-toolbox-height) !important;
  translate: none !important; transform: none !important; transition: none !important;
  visibility: visible !important;
  opacity: 1 !important;
  /* Parking sets pointer-events: none on the panel, which makes its native
     window click-through. Inherited, that change re-cascaded the whole
     toolbox (~2400 elements, 17-27 ms) on every park and unpark; the toolbox
     stops the inheritance here. While parked the window takes no mouse
     events, so nothing inside it can be hit either way. */
  pointer-events: auto;
}
#zen-native-sidebar-panel[native-preparing] #navigator-toolbox { opacity: 0.001 !important; }
#zen-native-sidebar-panel #titlebar {
  visibility: visible !important;
  /* The slide animates translate here. Going from none to a transform makes
     the titlebar a containing block, which rebuilt the frames of its ~4300
     descendants (~10 ms) at the start and end of every slide; resting at an
     identity translate keeps that change out of the reveal. */
  translate: 0px 0px;
  /* Its own layer: without it WebRender re-rasterized the sidebar's tiles
     while the slide moved them, freezing the rows for ~3 frames mid-slide. */
  will-change: translate;
}
/* macOS draws the red, yellow and green buttons only in the browser window, so
   the panel draws its own, with AppKit's sizes: 12pt dots, 20pt apart, in a
   54x16 box. They are the titlebar's own buttons, which macOS otherwise hides. */
#zen-native-sidebar-panel .titlebar-buttonbox {
  appearance: none !important; display: flex !important;
  width: 54px; height: 16px; gap: 6px; align-items: center;
}
#zen-native-sidebar-panel .titlebar-button:not(.titlebar-restore) {
  display: block !important; appearance: none !important;
  box-sizing: border-box; flex: none; order: 1;
  width: 14px !important; height: 14px !important; min-width: 0 !important; min-height: 0 !important;
  margin: 0 !important; padding: 1px !important; border: 0 !important; border-radius: 50% !important;
  background: var(--zen-traffic-light) content-box !important;
  outline: .5px solid rgb(0 0 0 / .12); outline-offset: -1.5px;
  & > * { display: none !important; }
}
#zen-native-sidebar-panel .titlebar-close { --zen-traffic-light: #ff5f57; order: 0 !important; }
#zen-native-sidebar-panel .titlebar-min { --zen-traffic-light: #febc2e; }
#zen-native-sidebar-panel .titlebar-max { --zen-traffic-light: #28c840; order: 2 !important; }
#zen-native-sidebar-panel .titlebar-buttonbox:not(:hover) > .titlebar-button:-moz-window-inactive {
  --zen-traffic-light: color-mix(in srgb, currentColor 20%, transparent);
}
#zen-native-sidebar-panel .titlebar-buttonbox:hover > .titlebar-button {
  background: var(--zen-traffic-light-glyph) center / 12px no-repeat, var(--zen-traffic-light) content-box !important;
}
#zen-native-sidebar-panel .titlebar-buttonbox > .titlebar-button:active { filter: brightness(.8); }
#zen-native-sidebar-panel .titlebar-close { --zen-traffic-light-glyph: url("${glyph("<path d='M3.5 3.5l5 5m0-5l-5 5'/>")}"); }
#zen-native-sidebar-panel .titlebar-min { --zen-traffic-light-glyph: url("${glyph("<path d='M2.75 6h6.5'/>")}"); }
#zen-native-sidebar-panel .titlebar-max { --zen-traffic-light-glyph: url("${glyph("<path stroke='none' fill='#000' d='M3.5 4.9v3.6h3.6zM8.5 7.1V3.5H4.9z'/>")}"); }
#zen-native-sidebar-panel[native-ready] #zen-toolbar-background { visibility: hidden !important; }
#zen-native-sidebar-panel[native-ready] :is(#navigator-toolbox, #titlebar) {
  background: transparent !important; box-shadow: none !important;
}`;

// The original toolbox moves into a native popup only while compact mode's
// existing state requests it. An inert box shares the compact layout rules,
// keeping viewport geometry available without moving the live editor to measure.
export class ZenNativeSidebar {
  #window; #root; #toolbox; #layout; #layoutTitlebar; #style; #sheet;
  #surface; #surfacePromise; #attributes; #size; #urlbarHost;
  #frame = 0; #paintFrame = 0; #generation = 0; #ticket = 0;
  #hosted = false; #closing = false; #disposed = false; #failed = false;
  #pin = null;
  #slide = null;
  // Parked: hosted, prepared and slid out. The panel ignores the mouse and a
  // window-edge watcher reveals it, so the next reveal is only the slide.
  #parked = false;
  #edgeWatcher = null;
  // Ticket of a floating surface prepared (invisible) while parked, because
  // the pointer is approaching the edge; the reveal then starts on its first
  // frame instead of waiting a frame for the surface to draw.
  #prewarmTicket = 0;
  #prewarmTimer = 0;
  // The panel's content is offset and slid by the native surface, together
  // with the material behind it, instead of by a Gecko animation.
  #controlsAttached = false;
  // Attached and resting, or heading, past the window edge.
  #controlsHidden = false;
  // Stops waiting for the main window to draw the sidebar it got back.
  #endHold = null;
  #zoomButton = null;

  constructor(window) {
    this.#window = window;
    const document = window.document;
    this.#root = document.documentElement;
    this.#toolbox = document.getElementById("navigator-toolbox");
    this.panel = document.createXULElement("panel");
    this.panel.id = "zen-native-sidebar-panel";
    // Cocoa draws ordinary popups on the main thread, without APZ. This panel
    // hosts the browser's scrollable sidebar, so opt into a compositor just as
    // content-hosting panels do. This retains native scrolling and overscroll
    // when the toolbox moves out of the main browser window.
    this.panel.setAttribute("remote", "true");
    for (const name of ["noautofocus", "noautohide", "ignorekeys"]) this.panel.setAttribute(name, "true");
    this.panel.setAttribute("consumeoutsideclicks", "false");
    this.panel.setAttribute("role", "region");
    this.panel.setAttribute("aria-label", "Sidebar");
    this.panel.addEventListener("popuphidden", this);
    document.getElementById("mainPopupSet").append(this.panel);
    this.#layout = document.createElementNS("http://www.w3.org/1999/xhtml", "div");
    this.#layout.id = "zen-native-sidebar-layout";
    this.#layout.inert = true;
    this.#layout.setAttribute("aria-hidden", "true");
    this.#layoutTitlebar = document.createElementNS("http://www.w3.org/1999/xhtml", "div");
    this.#layoutTitlebar.id = "zen-native-sidebar-titlebar-layout";
    this.#layout.append(this.#layoutTitlebar);
    this.#style = document.createElementNS("http://www.w3.org/1999/xhtml", "style");
    this.#style.textContent = CSS;
    this.#root.append(this.#style);
    this.#sheet = "data:text/css;charset=utf-8," + encodeURIComponent(CSS);
    window.windowUtils.loadSheetUsingURIString(this.#sheet, window.windowUtils.USER_SHEET);
    this.#urlbarHost = new ZenUrlbarNativeHost(window);
    this.#attributes = new window.MutationObserver(() => {
      // The command bar must open in the window, not inside a parked panel.
      const bar = window.gURLBar;
      if (this.#parked && (bar.hasAttribute("breakout-extend") || bar.hasAttribute("zen-floating-urlbar") ||
          bar.hasAttribute("open"))) this.#hide();
      this.#queue();
    });
    this.#attributes.observe(this.#root, { attributes: true, attributeFilter: ROOT_ATTRIBUTES });
    this.#attributes.observe(this.#toolbox, { attributes: true,
      attributeFilter: [...SHOW_ATTRIBUTES, "style", "zen-right-side", "animate"] });
    this.#attributes.observe(window.gURLBar, { attributes: true,
      attributeFilter: ["open", "breakout-extend", "zen-floating-urlbar"] });
    this.#size = new window.ResizeObserver(() => { if (this.#parked) this.#hide(); this.#queue(); });
    this.#size.observe(this.#layout);
    // macOS's green button enters full screen, and zooms with Option held. The
    // shared titlebar command always zooms.
    this.#zoomButton = this.#toolbox.querySelector(".titlebar-max");
    this.#zoomButton?.removeAttribute("command");
    this.#zoomButton?.addEventListener("command", this);
    for (const event of EVENTS) window.addEventListener(event, this);
    window.addEventListener("deactivate", this);
    window.addEventListener("unload", this, { once: true });
    this.#surfacePromise = createNativeSidebarSurface(window).then(surface => {
      if (this.#disposed) { surface?.destroy(); return null; }
      this.#surface = surface;
      this.#queue();
      return surface;
    }).catch(() => null);
    this.#queue();
  }

  // zen.urlbar.native-command-window=false draws the command bar in the main
  // window (Cmd+T ~13 ms sooner on screen) instead of a native popup, at the
  // cost of Arc's blurred material over web pages. A hosted sidebar still
  // needs the popup: the bar must sit above the native sidebar surface.
  get urlbarHost() {
    if (this.#hosted) return this.#urlbarHost;
    return this.#urlbarHost.canPaintColors &&
      Services.prefs.getBoolPref("zen.urlbar.native-command-window", true) ? this.#urlbarHost : null;
  }
  get isOpen() { return this.#hosted; }
  get isPinning() { return !!this.#pin; }
  get isSliding() { return !!this.#slide; }
  get hasOpenEditor() { return this.#urlbarHost.isOpen; }

  moveNavbar(parent, before = null) {
    if (this.#urlbarHost.moveAnchor(parent, before)) return true;
    if (!this.#hosted) return false;
    this.#window.gURLBar.moveToolbarForNativePopover(parent, before);
    return true;
  }

  // The compact-mode manager supplies the synchronous layout commit. Keep the
  // real controls in their transparent window until both renderers finish;
  // returning them to Gecko early would put them underneath the native material.
  pin(commitLayout) {
    const window = this.#window;
    // Leave a parked panel the ordinary way; Cmd+S then behaves as from hidden.
    if (this.#parked) { this.#hide(); return null; }
    if (!this.#eligible() || !this.#hosted || this.#pin || this.#slide || !this.#surface?.canTransition ||
        !this.panel.hasAttribute("native-ready") || this.panel.state !== "open" ||
        this.#toolbox.hasAttribute("movingtab") || window.fullScreen ||
        window.matchMedia("(prefers-reduced-motion: reduce)").matches ||
        window.gURLBar.view.isOpen || this.#urlbarHost.isOpen) return null;
    const document = window.document;
    if ([...document.querySelectorAll("panel, menupopup")].some(popup =>
      popup !== this.panel && (popup.state === "open" || popup.state === "showing"))) return null;
    const page = document.getElementById("zen-tabbox-wrapper");
    const controls = ["zen-sidebar-top-buttons", "nav-bar", "TabsToolbar", "zen-sidebar-foot-buttons"]
      .map(id => document.getElementById(id));
    if (!page || controls.some(node => !node)) return null;
    const source = this.#layoutTitlebar.getBoundingClientRect();
    const width = source.width, height = window.innerHeight;
    const right = this.#root.getAttribute("zen-right-side") === "true";
    const x = right ? window.innerWidth - width : 0;
    const ticket = this.#ticket;
    const beforePage = page.getBoundingClientRect();
    const before = controls.map(node => node.getBoundingClientRect());
    let resolve;
    const result = new Promise(done => { resolve = done; });
    const state = this.#pin = { resolve, animations: [], frame: 0, preparing: true,
      width: window.innerWidth, height, right };
    ++this.#generation;
    window.cancelAnimationFrame(this.#paintFrame);
    this.#paintFrame = 0;
    let committed = false;
    try {
      this.#layout.setAttribute("native-pinning", "");
      this.#layout.style.width = `${width}px`;
      this.#root.setAttribute("zen-compact-animating", "true");
      for (const [name, value] of Object.entries({
        "--zen-native-sidebar-width": width, "--zen-native-sidebar-height": height,
        "--zen-native-toolbox-width": width, "--zen-native-toolbox-height": height,
        "--zen-native-toolbox-left": 0, "--zen-native-toolbox-top": 0,
      })) this.panel.style.setProperty(name, `${value}px`);
      this.panel.moveTo(window.mozInnerScreenX + x, window.mozInnerScreenY);
      committed = true;
      commitLayout();
      const afterPage = page.getBoundingClientRect();
      const after = controls.map(node => node.getBoundingClientRect());
      const timing = { duration: 80, easing: "cubic-bezier(.25,.46,.45,.94)", fill: "both" };
      const offsets = before.map((rect, index) => [rect.x - after[index].x, rect.y - after[index].y]);
      controls.forEach((node, index) => {
        // The footer is nested inside TabsToolbar, so subtract its parent's
        // movement rather than translating it twice.
        const parent = index === 3 ? offsets[2] : [0, 0];
        const delta = offsets[index].map((value, axis) => value - parent[axis]);
        state.animations.push(node.animate({ translate: [`${delta[0]}px ${delta[1]}px`, "0px 0px"] }, timing));
      });
      const initialWidth = Math.max(0, width - (beforePage.width - afterPage.width));
      state.animations.push(this.#layout.animate({ width: [`${initialWidth}px`, `${width}px`] }, timing));
      // Start the native transaction in the same task as the finite DOM
      // animations. No timers or rendering callbacks remain after completion.
      const started = this.#surface.startTransition([x, 0, width, height, window.innerWidth, height], ticket);
      // A layout commit can span a refresh tick. Default pending play tasks may
      // backdate to that older tick, putting the controls ahead of AppKit. Both
      // timelines use this document's time origin; explicitly start at submission.
      const startTime = window.performance.now();
      for (const animation of state.animations) animation.startTime = startTime;
      state.preparing = false;
      if (started !== 0) { this.#finishPin(); return result; }
      const deadline = window.performance.now() + 2000;
      const check = () => {
        state.frame = 0;
        if (this.#pin !== state) return;
        try {
          const status = this.#surface.transitionStatus(ticket);
          if (!this.#pinContextValid(state) || status < 0 || window.performance.now() >= deadline ||
              (status === 1 && state.animations.every(animation => animation.playState === "finished"))) {
            this.#finishPin(); return;
          }
          state.frame = window.requestAnimationFrame(check);
        } catch { this.#finishPin(); }
      };
      state.frame = window.requestAnimationFrame(check);
    } catch {
      // Once the layout has committed, failure must still leave one usable,
      // pinned toolbox. Never retry the layout callback or toggle the pref back.
      state.preparing = false;
      this.#finishPin();
      if (!committed) commitLayout();
    }
    return result;
  }

  #pinContextValid(state) {
    return !this.#disposed && !this.#window.closed && !this.#window.fullScreen &&
      !this.#window.gURLBar.view.isOpen && !this.#urlbarHost.isOpen &&
      this.#window.innerWidth === state.width && this.#window.innerHeight === state.height &&
      (this.#root.getAttribute("zen-right-side") === "true") === state.right &&
      this.#root.getAttribute("zen-compact-mode") === "false" &&
      this.#root.getAttribute("zen-single-toolbar") === "true" &&
      this.#root.getAttribute("zen-sidebar-expanded") === "true" &&
      this.#root.getAttribute("inDOMFullscreen") !== "true" &&
      !this.#root.hasAttribute("customizing") && this.#root.hasAttribute("zen-native-theme");
  }

  #finishPin() {
    const state = this.#pin;
    if (!state) return;
    this.#pin = null;
    this.#window.cancelAnimationFrame(state.frame);
    for (const animation of state.animations) animation.cancel();
    this.#layout.removeAttribute("native-pinning");
    this.#layout.style.removeProperty("width");
    this.#root.removeAttribute("zen-compact-animating");
    this.#hide();
    state.resolve(true);
  }

  #eligible() {
    return !this.#disposed && !this.#window.closed &&
      this.#root.getAttribute("zen-compact-mode") === "true" &&
      this.#root.getAttribute("zen-single-toolbar") === "true" &&
      this.#root.getAttribute("zen-sidebar-expanded") === "true" &&
      this.#root.getAttribute("inDOMFullscreen") !== "true" &&
      !this.#root.hasAttribute("customizing") && !this.#root.hasAttribute("zen-compact-animating") &&
      this.#root.getAttribute("supress-primary-adjustment") !== "true" &&
      !this.#toolbox.hasAttribute("animate") && this.#root.hasAttribute("zen-native-theme") &&
      !this.#libraryCovers();
  }

  // The Library slides over the sidebar and restyles the toolbox on every
  // frame of its animation. Hosting the sidebar natively meanwhile re-measured
  // it each frame (a forced style and layout flush); it is covered anyway.
  #libraryCovers() {
    return !!this.#window.document.querySelector("zen-library:is([open], [transitioning])");
  }

  #wanted() {
    return SHOW_ATTRIBUTES.some(name => this.#toolbox.hasAttribute(name)) ||
      this.#root.getAttribute("zen-renaming-tab") === "true";
  }

  #queue() {
    if (this.#disposed || this.#frame) return;
    if (this.#parked && !this.#pin && this.#surface && this.#wanted()) {
      // A parked reveal only re-applies the native surface and starts the
      // slide (no toolbox move, no window open). Start it now: waiting for
      // the next animation frame costs a vsync between hover and motion.
      this.#refresh().catch(() => this.#fallback());
      return;
    }
    this.#frame = this.#window.requestAnimationFrame(() => {
      this.#frame = 0;
      this.#refresh().catch(() => this.#fallback());
    });
  }

  #copyLayout() {
    for (const name of [...SHOW_ATTRIBUTES, "style", "zen-right-side", "animate"]) {
      if (this.#toolbox.hasAttribute(name)) this.#layout.setAttribute(name, this.#toolbox.getAttribute(name));
      else this.#layout.removeAttribute(name);
    }
  }

  #moveIdle = 0;

  // Moving the toolbox between the window and the native panel restyles its
  // whole subtree. Inactive Spaces' tab lists are most of it and are not on
  // screen, so skip them for the move and style them when the window is idle.
  #skipInactiveSpacesForMove() {
    const window = this.#window;
    this.#root.setAttribute("zen-native-moving", "");
    if (this.#moveIdle) window.cancelIdleCallback(this.#moveIdle);
    this.#moveIdle = window.requestIdleCallback(() => {
      this.#moveIdle = 0;
      this.#root.removeAttribute("zen-native-moving");
    }, { timeout: 300 });
  }

  #moveToolbox(parent, before = null) {
    this.#skipInactiveSpacesForMove();
    const bar = this.#window.gURLBar;
    if (this.#toolbox.contains(bar)) bar.moveToolbarForNativePopover(parent, before, this.#toolbox);
    else parent.moveBefore(this.#toolbox, before);
  }

  #park() {
    const window = this.#window;
    this.#parked = true;
    // Release the native material's GPU surface (~110 MB) while hidden; the
    // reveal re-applies it, still skipping the toolbox move and window open.
    this.#prewarmTicket = 0;
    this.#surface?.clear();
    // Attached controls rest past the window edge, already drawn, so the next
    // reveal needs nothing from Gecko's compositor.
    if (!this.#controlsAttached) {
      this.panel.removeAttribute("native-ready");
      this.panel.setAttribute("native-preparing", "");
    }
    this.panel.style.pointerEvents = "none";
    this.#root.setAttribute("zen-native-sidebar-parked", "");
    if (!this.#edgeWatcher) {
      // The hidden sidebar's visible sliver at the window edge (same width as
      // the in-window sliver the hover reveal uses when not parked).
      this.#edgeWatcher = event => {
        if (!this.#parked || this.#wanted()) return;
        const right = this.#root.getAttribute("zen-right-side") === "true";
        const distance = right ? window.innerWidth - event.clientX : event.clientX;
        if (distance > 6) {
          if (distance <= 64) this.#prewarm();
          else if (distance > 160) this.#releasePrewarm();
          return;
        }
        this.#toolbox.dispatchEvent(new window.MouseEvent("mouseover",
          { bubbles: true, clientX: event.clientX, clientY: event.clientY }));
      };
      window.addEventListener("mousemove", this.#edgeWatcher, true);
    }
  }

  #prewarm() {
    if (this.#prewarmTicket || !this.#surface || !this.#eligible() || this.#failed) return;
    const rect = this.#layoutTitlebar.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const ticket = this.#ticket = (this.#ticket + 1) >>> 0 || 1;
    if (this.#surface.apply([rect.x, rect.y, rect.width, rect.height,
      this.#window.innerWidth, this.#window.innerHeight], ticket) !== 0) return;
    this.#prewarmTicket = ticket;
    // A pointer resting near the edge without revealing must not keep the
    // surface's GPU memory alive.
    this.#window.clearTimeout(this.#prewarmTimer);
    this.#prewarmTimer = this.#window.setTimeout(() => {
      if (this.#prewarmTicket === ticket) this.#releasePrewarm();
    }, 1000);
  }

  // The prepared surface holds GPU memory; drop it once the pointer leaves.
  #releasePrewarm() {
    if (!this.#prewarmTicket) return;
    this.#prewarmTicket = 0;
    if (this.#parked) this.#surface?.clear();
  }

  #unpark() {
    if (!this.#parked) return;
    this.#parked = false;
    this.panel.style.removeProperty("pointer-events");
    this.#root.removeAttribute("zen-native-sidebar-parked");
    if (this.#edgeWatcher) {
      this.#window.removeEventListener("mousemove", this.#edgeWatcher, true);
      this.#edgeWatcher = null;
    }
  }

  #canSlide() {
    return this.#surface?.slideDuration > 0 && this.#eligible() && !this.#failed &&
      !this.#window.matchMedia("(prefers-reduced-motion: reduce)").matches &&
      !this.#toolbox.hasAttribute("movingtab") && !this.#window.gURLBar.view.isOpen &&
      !this.#urlbarHost.isOpen;
  }

  #syncSlideOwnership() {
    if (this.#canSlide()) this.#root.setAttribute("zen-native-sidebar-slide", "");
    else this.#root.removeAttribute("zen-native-sidebar-slide");
  }

  #stopSlide() {
    const state = this.#slide;
    if (!state) return;
    this.#slide = null;
    this.#window.cancelAnimationFrame(state.frame);
    state.animation?.cancel();
  }

  #attachControls(rect, hidden, right) {
    this.#controlsAttached = this.#surface?.attachControls?.(rect, hidden, right) === true;
    this.#controlsHidden = this.#controlsAttached && hidden;
    return this.#controlsAttached;
  }

  #detachControls() {
    if (!this.#controlsAttached) return;
    this.#controlsAttached = this.#controlsHidden = false;
    this.#surface?.detachControls();
  }

  #slideRect() {
    const { x, y, width, height } = this.#layoutTitlebar.getBoundingClientRect();
    return [x, y, width, height, this.#window.innerWidth, this.#window.innerHeight];
  }

  #slideContextValid(state) {
    return this.#canSlide() && this.#hosted && this.panel.state === "open" &&
      this.#window.innerWidth === state.rect[4] && this.#window.innerHeight === state.rect[5] &&
      (this.#root.getAttribute("zen-right-side") === "true") === state.right &&
      this.#surface.slideStatus(state.ticket) >= 0;
  }

  #startSlide(reveal) {
    if (!this.#canSlide() || !this.#hosted) return false;
    const window = this.#window;
    const rect = this.#slideRect();
    const right = this.#root.getAttribute("zen-right-side") === "true";
    if (this.#controlsAttached || (!this.#slide && this.#attachControls(rect, reveal, right))) {
      // The native spring replaces a running one from where it is displayed.
      this.#stopSlide();
      const ticket = this.#ticket;
      if (this.#surface.startSlide(rect, ticket, reveal, right) === 0) {
        this.#controlsHidden = !reveal;
        this.panel.removeAttribute("native-preparing");
        this.#watchSlide({ animation: null, frame: 0, rect, right, reveal, ticket });
        return true;
      }
      this.#detachControls();
      return false;
    }
    const titlebar = window.document.getElementById("titlebar");
    const visible = { x: rect[0], width: rect[2] };
    const hidden = right ? window.innerWidth + 10 - visible.x : -visible.width - 10 - visible.x;
    // A reversal starts from the displayed controls, matching the native
    // presentation frame used when replacing the AppKit spring.
    const from = this.#slide ? titlebar.getBoundingClientRect().x - visible.x : (reveal ? hidden : 0);
    this.#stopSlide();
    const to = reveal ? 0 : hidden;
    const duration = this.#surface.slideDuration * 1000;
    // Sample the same damped spring at 1ms intervals. These finite keyframes
    // run on the compositor and leave no timer or draw loop when settled.
    const omega = 2 * Math.PI / .18, damping = .8, frequency = omega * Math.sqrt(1 - damping ** 2);
    const count = Math.ceil(duration);
    const keyframes = Array.from({ length: count + 1 }, (_, index) => {
      const offset = index / count, time = offset * duration / 1000;
      const progress = 1 - Math.exp(-damping * omega * time) *
        (Math.cos(frequency * time) + damping * omega / frequency * Math.sin(frequency * time));
      const x = index === count ? to : from + (to - from) * progress;
      return { translate: `${x}px 0px`, offset };
    });
    const animation = titlebar.animate(keyframes, { duration, easing: "linear", fill: "both" });
    const ticket = this.#ticket;
    if (this.#surface.startSlide(rect, ticket, reveal, right) !== 0) { animation.cancel(); return false; }
    // The material is moved by Core Animation inside the window server; the
    // rows reach the screen through Gecko's compositor about two frames later.
    // Start their timeline that much earlier so both land on the same frame
    // (240 Hz capture on a 60 Hz display: rows trailed the frame by two
    // frames; 40 ms keeps them within ~5 pt of it for the whole hide and reveal).
    animation.startTime = window.performance.now() -
      (globalThis.Services?.prefs.getIntPref("zen.view.compact.native-slide-lead-ms", 40) ?? 40);
    this.panel.removeAttribute("native-preparing");
    this.#watchSlide({ animation, frame: 0, rect, right, reveal, ticket });
    return true;
  }

  #watchSlide(state) {
    const window = this.#window;
    const { animation, reveal, ticket } = state;
    this.#slide = state;
    const deadline = window.performance.now() + 2000;
    const check = () => {
      state.frame = 0;
      if (this.#slide !== state) return;
      if (!this.#slideContextValid(state) || this.#wanted() !== reveal) { this.#queue(); return; }
      if (window.performance.now() >= deadline) { this.#fallback(); return; }
      if (this.#surface.slideStatus(ticket) === 1 && (!animation || animation.playState === "finished")) {
        this.#stopSlide();
        if (!reveal) {
          if (this.#eligible() && !this.#failed) this.#park();
          else this.#hide();
        }
        return;
      }
      state.frame = window.requestAnimationFrame(check);
    };
    state.frame = window.requestAnimationFrame(check);
  }

  async #refresh() {
    if (this.#pin) return;
    this.#syncSlideOwnership();
    if (this.#slide) {
      if (this.#slideContextValid(this.#slide)) {
        if (this.#wanted() === this.#slide.reveal) return;
        if (this.#startSlide(this.#wanted())) return;
      }
      this.#stopSlide();
    }
    const generation = ++this.#generation;
    this.#window.cancelAnimationFrame(this.#paintFrame);
    this.#paintFrame = 0;
    if (!this.#wanted()) {
      if (this.#parked) {
        if (!this.#eligible()) this.#hide();
        return;
      }
      this.#failed = false;
      if (this.#hosted && this.panel.hasAttribute("native-ready") && this.#startSlide(false)) return;
      this.#hide(); this.#syncSlideOwnership(); return;
    }
    if (!this.#eligible()) { this.#hide(); return; }
    if (this.#parked) {
      // Still hosted in the open panel: re-apply the native surface and slide,
      // without moving the toolbox or opening the window again.
      this.#unpark();
      if (this.panel.state !== "open") { this.#hide(); this.#queue(); return; }
    }
    const surface = this.#surface ?? await this.#surfacePromise;
    if (generation !== this.#generation || this.#disposed || !surface || this.#failed) return;
    if (!this.#eligible() || !this.#wanted()) { this.#hide(); return; }

    const revealing = this.#canSlide() && (!this.#hosted || this.panel.hasAttribute("native-preparing") || this.#controlsHidden);
    if (!this.#hosted) {
      // Keep the current editor and the finite CSS reveal animation in place.
      if (this.#window.gURLBar.view.isOpen) return;
      if (!revealing && this.#toolbox.getAnimations().some(animation => animation.playState === "running" || animation.pending)) {
        this.#queue(); return;
      }
      this.#copyLayout();
      this.#toolbox.before(this.#layout);
      if (revealing) this.panel.setAttribute("native-preparing", "");
      this.#hosted = true;
      // Move before anything reads style or layout. A read first styled the
      // whole toolbox in place with the new compact state (~4000 elements),
      // and the move then styled it again inside the panel. The layout twin
      // now holds the toolbox's slot, so it inherits the same padding
      // variables (set on #browser and :root) and gives the same placement.
      this.#moveToolbox(this.panel);
      const inherited = this.#window.getComputedStyle(this.#layout);
      for (const name of ["--zen-toolbox-padding", "--zen-min-toolbox-padding"])
        this.panel.style.setProperty(name, inherited.getPropertyValue(name));
      this.#placement();
      const rect = this.#popupRect();
      this.panel.openPopupAtScreen(this.#window.mozInnerScreenX + rect.x,
        this.#window.mozInnerScreenY + rect.y, false);
    }
    this.#copyLayout();
    this.#placement();
    // Adopt the surface prepared while the pointer approached the edge.
    const ticket = this.#prewarmTicket || (this.#ticket = (this.#ticket + 1) >>> 0 || 1);
    this.#prewarmTicket = 0;
    const deadline = this.#window.performance.now() + 2000;
    let submitted = false;
    let drawnBy = 0;
    const check = () => {
      this.#paintFrame = 0;
      if (this.#disposed || generation !== this.#generation || !this.#hosted) return;
      if (!this.#eligible() || !this.#wanted()) { this.#hide(); return; }
      try {
        if (!submitted) {
          const rect = this.#layoutTitlebar.getBoundingClientRect();
          submitted = surface.apply([rect.x, rect.y, rect.width, rect.height,
            this.#window.innerWidth, this.#window.innerHeight], ticket) === 0;
        }
        const status = submitted ? surface.status(ticket) : 0;
        // GPU readiness can precede the popup's first presentation. Starting
        // then would immediately fail the active-slide context check.
        if (status === 1 && this.panel.state === "open") {
          this.panel.setAttribute("native-ready", "");
          // First reveal of a new panel: hold the rows past the edge and let
          // Gecko draw them there, so they do not pop in part-way.
          if (revealing && !this.#controlsAttached && this.#attachControls(this.#slideRect(), true,
              this.#root.getAttribute("zen-right-side") === "true")) {
            this.panel.removeAttribute("native-preparing");
            drawnBy = this.#window.performance.now() + 300;
          }
          if (this.#window.performance.now() < drawnBy && !surface.controlsDrawn) {
            this.#paintFrame = this.#window.requestAnimationFrame(check);
            return;
          }
          if (revealing && this.#startSlide(true)) return;
          // Shown without a slide: the rows must not stay past the edge.
          if (this.#controlsHidden) this.#detachControls();
          if (surface.activate(ticket) === 0) { this.panel.removeAttribute("native-preparing"); return; }
          this.panel.removeAttribute("native-ready");
        }
        if (this.#window.performance.now() >= deadline || (status < 0 && !surface.isUpdating)) {
          this.#fallback(); return;
        }
        if (status < 0) submitted = false;
        this.#paintFrame = this.#window.requestAnimationFrame(check);
      } catch { this.#fallback(); }
    };
    check();
  }

  #placement() {
    const box = this.#layout.getBoundingClientRect();
    const rect = this.#layoutTitlebar.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) throw new Error("Empty sidebar layout");
    const popup = this.#popupRect();
    for (const [name, value] of Object.entries({
      "--zen-native-sidebar-width": popup.width, "--zen-native-sidebar-height": rect.height,
      "--zen-native-toolbox-width": box.width, "--zen-native-toolbox-height": box.height,
      "--zen-native-toolbox-left": box.x - popup.x, "--zen-native-toolbox-top": box.y - rect.y,
    })) {
      const css = `${value}px`;
      if (this.panel.style.getPropertyValue(name) !== css) this.panel.style.setProperty(name, css);
    }
    if (this.#hosted && this.panel.state === "open")
      this.panel.moveTo(this.#window.mozInnerScreenX + popup.x, this.#window.mozInnerScreenY + popup.y);
  }

  #popupRect() {
    const rect = this.#layoutTitlebar.getBoundingClientRect();
    if (!(this.#surface?.slideDuration > 0)) return rect;
    // Include the five-point outer inset in the transparent host. Moving
    // controls then clip at the owning window edge, like the native material.
    const right = this.#root.getAttribute("zen-right-side") === "true";
    return { x: right ? rect.x : 0, y: rect.y,
      width: right ? this.#window.innerWidth - rect.x : rect.x + rect.width };
  }

  #fallback() { this.#failed = true; this.#hide(); this.#syncSlideOwnership(); }

  // Docking: the main window draws the sidebar some frames after the panel is
  // gone. The last floating frame stays until then, or the page would show.
  #startHold() {
    const window = this.#window, utils = window.windowUtils;
    if (!this.#surface?.startHold || this.#disposed || window.closed || !this.#hosted ||
        this.#root.getAttribute("zen-compact-mode") !== "false" ||
        !this.panel.hasAttribute("native-ready") || this.panel.state !== "open") return;
    // First: both holds are the surface's one hold, so ending the old after
    // starting the new would drop the frame just taken.
    this.#endHold?.();
    if (!this.#surface.startHold()) return;
    // Every later transaction contains the docked layout.
    const before = utils.lastTransactionId;
    let frame = 0;
    const painted = event => {
      if (event.target !== window || event.transactionId <= before) return;
      window.removeEventListener("MozAfterPaint", painted);
      check();
    };
    const check = () => {
      if (this.#surface.holdDrawn) end();
      else frame = window.requestAnimationFrame(check);
    };
    const end = this.#endHold = () => {
      this.#endHold = null;
      window.removeEventListener("MozAfterPaint", painted);
      window.cancelAnimationFrame(frame);
      window.clearTimeout(timer);
      this.#surface.endHold();
    };
    const timer = window.setTimeout(end, 500);
    window.addEventListener("MozAfterPaint", painted);
  }

  #hide() {
    const parked = this.#parked;
    this.#unpark();
    if (this.#pin) { this.#finishPin(); return; }
    if (!parked && !this.#slide) this.#startHold();
    this.#stopSlide();
    ++this.#generation;
    this.#window.cancelAnimationFrame(this.#paintFrame);
    this.#paintFrame = 0;
    this.panel.removeAttribute("native-ready");
    this.panel.removeAttribute("native-preparing");
    this.#prewarmTicket = 0;
    this.#surface?.clear();
    this.#closing = true;
    this.#hosted = false;
    this.panel.hidePopup();
    this.#detachControls();
    if (this.#layout.isConnected) {
      this.#moveToolbox(this.#layout.parentNode, this.#layout);
      this.#layout.remove();
    }
    this.#closing = false;
  }

  handleEvent(event) {
    if (event.type === "command") {
      const window = this.#window;
      if (!event.altKey) window.BrowserCommands.fullScreen();
      else if (window.windowState === window.STATE_MAXIMIZED) window.restore();
      else window.maximize();
      return;
    }
    if (event.type === "unload") { this.destroy(); return; }
    // A new completed main frame can recover a stale-theme handoff. This
    // event is emitted once per successful request, never by idle polling.
    if (event.type === "ZenNativeThemeReady") this.#failed = false;
    if (event.type === "popuphidden") {
      if (event.target === this.panel && this.#hosted && !this.#closing) this.#fallback();
      return;
    }
    if (this.#parked && event.type !== "ZenNativeThemeReady" && event.type !== "activate") {
      // Size, Space, theme and focus changes invalidate the prepared panel.
      this.#hide();
    }
    if (event.type === "deactivate") return;
    if (this.#pin) {
      if (!this.#pin.preparing && (event.type === "ZenNativeThemeChanged" ||
          event.type === "ZenWorkspaceDataChanged" || event.type === "ZenWorkspacesUIUpdate" ||
          !this.#pinContextValid(this.#pin))) this.#finishPin();
      return;
    }
    this.#queue();
  }

  destroy() {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#urlbarHost.destroy();
    this.#hide();
    this.#endHold?.();
    this.#surface?.destroy();
    this.#attributes.disconnect();
    this.#size.disconnect();
    this.#window.cancelAnimationFrame(this.#frame);
    this.#frame = 0;
    this.#window.clearTimeout(this.#prewarmTimer);
    for (const event of EVENTS) this.#window.removeEventListener(event, this);
    this.#window.removeEventListener("deactivate", this);
    this.#window.removeEventListener("unload", this);
    this.panel.removeEventListener("popuphidden", this);
    this.#zoomButton?.removeEventListener("command", this);
    this.panel.remove(); this.#style.remove();
    this.#root.removeAttribute("zen-native-sidebar-slide");
    if (this.#moveIdle) this.#window.cancelIdleCallback(this.#moveIdle);
    this.#root.removeAttribute("zen-native-moving");
    this.#window.windowUtils.removeSheetUsingURIString(this.#sheet, this.#window.windowUtils.USER_SHEET);
  }
}
