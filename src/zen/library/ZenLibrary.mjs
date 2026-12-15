/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import {
  html,
  nothing,
  repeat,
} from "chrome://global/content/vendor/lit.all.mjs";
import { MozLitElement } from "chrome://global/content/lit-utils.mjs";

const { ZenLibraryWidget } = ChromeUtils.importESModule(
  "moz-src:///zen/library/ZenLibraryWidget.sys.mjs"
);

let lazy = {};

ChromeUtils.defineESModuleGetters(
  lazy,
  {
    ZenLibraryEaselsSection:
      "chrome://browser/content/zen-easels/ZenLibraryEaselsSection.mjs",
    ZenLibraryHistorySection:
      "moz-src:///zen/library/sections/ZenLibraryHistorySection.mjs",
    ZenLibraryDownloadsSection:
      "moz-src:///zen/library/sections/ZenLibraryDownloadsSection.mjs",
    ZenLibraryBoostsSection:
      "moz-src:///zen/library/sections/ZenLibraryBoostsSection.mjs",
    ZenLibraryMediaSection:
      "moz-src:///zen/library/sections/ZenLibraryMediaSection.mjs",
    ZenLibrarySpacesSection:
      "moz-src:///zen/library/sections/ZenLibrarySpacesSection.mjs",
    ZenLibrarySpaceRoutingSection:
      "moz-src:///zen/library/sections/ZenLibrarySpaceRoutingSection.mjs",
  },
  { global: "current" }
);

const LAST_TAB_PREF = "zen.library.last-tab";
// Space Routing lives in the Library (upstream removed its dialog) but is
// opened from settings only; the fork's rail keeps Arc's set of tabs.
const RAIL_HIDDEN_SECTIONS = new Set(["space-routing"]);
const CLEANUP_DELAY_MS = 30000;
const IDLE_CLEANUP_TIMEOUT_MS = 2000;

ChromeUtils.defineLazyGetter(lazy, "appContentWrapper", function () {
  return document.getElementById("zen-appcontent-wrapper");
});

ChromeUtils.defineLazyGetter(lazy, "toastContainer", function () {
  return document.getElementById("zen-toast-container");
});

export class ZenLibrary extends MozLitElement {
  static instance = null;
  static getInstance() {
    this.instance ??= document.querySelector("zen-library");
    return this.instance;
  }

  #contentMounted = false;
  #mounted = new Set();

  #springControls = null;

  #toolboxWidth = 0;

  #originalButtonsNextSibling = null;

  #shouldUnfreezeSwipe = false;
  #canSwipe = false;
  #beforeSwipeState = 0;

  #progress = 0;
  #isOpen = false;
  // Where the last request to open or close is heading, which #isOpen only
  // catches up with once that request has waited for styles and a flush.
  #target = 0;
  // Bumped by every request, so one that has been overtaken by a newer one,
  // or a spring that has been replaced, no longer touches the library.
  #animation = 0;
  #initialized = false;

  #wrapperSwipeAttached = false;
  #tabMenu = null;
  #tabMenuItems = [];

  #resizeObserver = new ResizeObserver(() => {
    this.openProgress = this.#progress;
  });

  static queries = {
    _content: "#zen-library-content",
    _header: "#zen-library-header",
    _footer: "#zen-library-footer",
  };

  static properties = {
    _activeTab: { type: String },
  };

  constructor() {
    super();
    this.zenLibrarySections = {
      ...(!window.gZenWorkspaces.privateWindowOrDisabled
        ? { "space-routing": lazy.ZenLibrarySpaceRoutingSection }
        : {}),
      media: lazy.ZenLibraryMediaSection,
      downloads: lazy.ZenLibraryDownloadsSection,
      ...(!window.gZenWorkspaces.privateWindowOrDisabled
        ? {
            easels: lazy.ZenLibraryEaselsSection,
            spaces: lazy.ZenLibrarySpacesSection,
          }
        : {}),
      boosts: lazy.ZenLibraryBoostsSection,
      history: lazy.ZenLibraryHistorySection,
    };
    const lastTab = Services.prefs.getStringPref(LAST_TAB_PREF, "history");
    this.activeTab =
      lastTab in this.zenLibrarySections && !RAIL_HIDDEN_SECTIONS.has(lastTab)
        ? lastTab
        : "history";
    this.#mounted.add(this.activeTab);
  }

  /** @returns {object[]} The sections the rail shows */
  get #railSections() {
    return Object.values(this.zenLibrarySections).filter(
      Section => !RAIL_HIDDEN_SECTIONS.has(Section.id)
    );
  }

  static get isLibraryOpen() {
    const lib = this.getInstance();
    return lib ? lib.#isOpen : undefined;
  }

  static get isLibrarySlightlyOpen() {
    const lib = this.getInstance();
    return lib?.openProgress > 0.001;
  }

  static get libraryProgress() {
    return this.getInstance()?.openProgress;
  }

  static get libraryOnRight() {
    const lib = this.getInstance();
    return lib ? lib.#libraryOnRight : undefined;
  }

  connectedCallback() {
    super.connectedCallback();
    // The Library can be created after the current Space was activated.
    const background = document.getElementById("zen-browser-background");
    for (const name of ["zen-space", "zen-space-name"]) {
      if (background?.hasAttribute(name)) {
        this.setAttribute(name, background.getAttribute(name));
      }
    }
    window.addEventListener("unload", this, { once: true });
  }

  // Closed, the Library keeps its frames (content-visibility: hidden in
  // zen-library.css) instead of `hidden`, so reopening does not rebuild them:
  // longest frame on open 63 -> 18 ms, 3,388 -> 18 frames constructed, for
  // ~1.4 MB of retained layout. It is not painted, hit-tested or exposed.
  set isHidden(value) {
    this.requestUpdate();
    this.toggleAttribute("zen-closed", value);
  }

  set activeTab(value) {
    if (this._activeTab === value) {
      return;
    }

    this._activeTab = value;
    this.#mounted.add(value);
    Services.prefs.setStringPref(LAST_TAB_PREF, value);
  }

  get activeTab() {
    return this._activeTab;
  }

  get activeSection() {
    return this.zenLibrarySections[this.activeTab];
  }

  get openProgress() {
    return this.#compositedValue ? this.#compositedValue() : this.#progress;
  }

  set openProgress(value) {
    let p = value;

    const stealWindowButtonsPastPoint = 0.6;
    this.#progress = p;
    const isPastWindowButtonSwitchPoint = p > stealWindowButtonsPastPoint;

    if (this.#stylesLoaded && p !== 0) {
      this.#applyFrameStyles(this.#frameStyles(value, this.#frameGeometry()));
    }

    if (isPastWindowButtonSwitchPoint && this.#coversWindowButtons) {
      this.#adoptWindowButtons();
    } else if (!isPastWindowButtonSwitchPoint) {
      this.#restoreWindowButtons();
    }
  }

  // Geometry the slide depends on, read once without flushing layout.
  #frameGeometry() {
    const libraryWidth = window.windowUtils.getBoundsWithoutFlushing(this).width;
    const compactModeOffsetDirection = this.#libraryOnRight
      ? -this.#toolboxWidth + ZenThemeModifier.elementSeparation
      : this.#toolboxWidth - ZenThemeModifier.elementSeparation;
    const compactModeOffset = this.#isCompactMode ? compactModeOffsetDirection : 0;
    const leftAligned = this.#libraryOnRight ? -1 : 1;
    return {
      leftAligned,
      webOffset: leftAligned * (libraryWidth - this.#toolboxWidth) + compactModeOffset,
      compact: this.#isCompactMode,
      onRight: this.#libraryOnRight,
    };
  }

  // The styles of every moving element at open progress `value`; shared by
  // the per-frame setter (swipes) and the composited slide.
  #frameStyles(value, g) {
    const toolboxProgress = Math.min(1, value * 3);
    const toolbox = g.compact
      ? { transform: `translateX(calc(${g.onRight ? "" : "-"}100% * ${toolboxProgress}))` }
      // Faded to 0.001, not 0: crossing opacity 0 re-cascades the whole
      // toolbox (Stylo's IS_IN_OPACITY_ZERO_SUBTREE flag), ~15 ms each way.
      : { transform: `scale(${1 - toolboxProgress * 0.04})`, opacity: `${Math.max(0.001, 1 - toolboxProgress)}` };
    return {
      library: { transform: `translateX(calc(${g.leftAligned} * -100% * (1 - ${value})))` },
      content: { transform: `translateX(${value * g.webOffset}px)` },
      toast: { transform: `translateX(${-(value * g.webOffset)}px)` },
      toolbox,
    };
  }

  #applyFrameStyles(f) {
    this.style.setProperty("transform", f.library.transform);
    lazy.appContentWrapper.style.setProperty("transform", f.content.transform);
    lazy.toastContainer.style.setProperty("transform", f.toast.transform);
    gNavToolbox?.style.setProperty("transform", f.toolbox.transform);
    if (f.toolbox.opacity === undefined) {
      gNavToolbox?.style.removeProperty("opacity");
    } else {
      gNavToolbox?.style.setProperty("opacity", f.toolbox.opacity);
    }
  }

  // The Library's spring (stiffness 720, damping 47, mass 1.2, as before),
  // sampled once and played as Web Animations of transform/opacity, which
  // Gecko runs on the compositor. Driving the same spring from script set
  // inline transforms every frame and re-styled and re-painted the window on
  // the main thread (open/close longest frame ~60-70 ms). Returns controls
  // with stop(), like gZenUIManager.motion.animate.
  #compositedSpring(from, to, onComplete) {
    const k = 720, c = 47, m = 1.2, dt = 1 / 240;
    let x = from, v = 0, t = 0;
    const samples = [[0, from]];
    while (t < 2) {
      const a = (-k * (x - to) - c * v) / m;
      v += a * dt;
      x += v * dt;
      t += dt;
      samples.push([t, x]);
      if (Math.abs(x - to) < 0.0005 && Math.abs(v) < 0.01) {
        break;
      }
    }
    samples[samples.length - 1][1] = to;
    const duration = t * 1000;
    const g = this.#frameGeometry();
    const step = Math.max(1, Math.floor(samples.length / 36));
    const picked = samples.filter((_, i) => i % step === 0 || i === samples.length - 1);
    const frames = { library: [], content: [], toast: [], toolbox: [] };
    for (const [time, value] of picked) {
      const f = this.#frameStyles(value, g);
      const offset = Math.min(1, time / t);
      for (const key in frames) {
        frames[key].push({ offset, ...f[key] });
      }
    }
    const targets = {
      library: this, content: lazy.appContentWrapper, toast: lazy.toastContainer, toolbox: gNavToolbox,
    };
    const animations = Object.entries(targets)
      .filter(([, el]) => el)
      .map(([key, el]) => el.animate(frames[key], { duration, fill: "forwards", easing: "linear" }));
    const valueAt = () => {
      const ms = animations[0]?.currentTime ?? duration;
      const time = Math.min(t, Math.max(0, ms / 1000));
      const i = Math.min(samples.length - 1, Math.round(time / dt));
      return samples[i][1];
    };
    this.#compositedValue = valueAt;
    // Hand the window buttons over when progress crosses 0.6, as the
    // per-frame setter did.
    const crossing = samples.find(([, value]) => (to > from ? value > 0.6 : value <= 0.6));
    const buttonsTimer = crossing ? setTimeout(() => this.#syncWindowButtons(to > from ? 1 : 0), crossing[0] * 1000) : 0;
    let done = false;
    const settle = value => {
      if (done) return;
      done = true;
      clearTimeout(buttonsTimer);
      this.#compositedValue = null;
      // Commit the final inline styles before removing the animations so no
      // frame shows the un-animated state.
      this.#progress = value;
      if (value === 0) {
        // Closed pose: the Library off-screen, everything else without the
        // slide's styles (what #cleanup leaves), written once. Committing
        // rest values first and removing them in #cleanup restyled the whole
        // content area twice as the slide ended.
        this.style.setProperty("transform", this.#frameStyles(0, g).library.transform);
        this.#clearStyleProperties();
      } else if (this.#stylesLoaded) {
        this.#applyFrameStyles(this.#frameStyles(value, g));
      }
      this.#syncWindowButtons(value);
      for (const animation of animations) {
        animation.cancel();
      }
    };
    animations[0]?.finished.then(() => {
      settle(to);
      onComplete();
    }, () => {});
    return { stop: () => settle(valueAt()) };
  }

  #compositedValue = null;
  #iconAnimations = new Set();

  #syncWindowButtons(value) {
    if (value > 0.6 && this.#coversWindowButtons) {
      this.#adoptWindowButtons();
    } else if (value <= 0.6) {
      this.#restoreWindowButtons();
    }
  }

  get #hasAdoptedButtons() {
    return this.#originalButtonsNextSibling !== null;
  }

  get #libraryOnRight() {
    return gZenVerticalTabsManager._prefsRightSide;
  }

  get #isCompactMode() {
    return (
      window.gZenCompactModeManager.preference &&
      (Services.prefs.getBoolPref("zen.view.compact.hide-tabbar") ||
        Services.prefs.getBoolPref("zen.view.use-single-toolbar"))
    );
  }

  /**
   * Whether the window buttons sit in the sidebar column the library covers.
   */
  get #coversWindowButtons() {
    if (!gZenVerticalTabsManager.isWindowsStyledButtons) {
      return !this.#libraryOnRight;
    }
    return this.#libraryOnRight && !this.#isCompactMode;
  }

  /**
   * Right clicking a tab offers what that section has for the whole of what it
   * lists, as its static `tabMenu` says, and the way back to the library window
   * Firefox came with.
   *
   * @param {MouseEvent} event - The right click on a tab
   * @param {object} Section - The section the tab stands for
   */
  #openTabMenu(event, Section) {
    const offered = Section.tabMenu ?? [];
    if (!offered.length) {
      return;
    }
    event.preventDefault();
    const items = [...offered];
    if (Section.legacyLibraryView) {
      items.push({
        l10nId: "library-open-legacy",
        separatorBefore: true,
        command: () =>
          window.PlacesCommandHook.showPlacesOrganizer(
            Section.legacyLibraryView
          ),
      });
    }
    if (!this.#tabMenu) {
      this.#tabMenu = window.MozXULElement.parseXULToFragment(
        `<menupopup class="zen-library-tab-menu"/>`
      ).firstElementChild;
      this.#tabMenu.addEventListener("command", menuEvent => {
        const item = this.#tabMenuItems[menuEvent.target.dataset.index];
        if (item && !item.disabled) {
          item.command();
        }
      });
      document.getElementById("mainPopupSet").appendChild(this.#tabMenu);
    }
    this.#tabMenuItems = [];
    this.#tabMenu.replaceChildren(...this.#buildTabMenuItems(items));
    this.#tabMenu.openPopupAtScreen(event.screenX, event.screenY, true);
  }

  /**
   * Turns what a section offers into menu nodes, an item carrying `items`
   * becoming a submenu. Each command keeps its own index in `#tabMenuItems`,
   * which is what the popup's single command listener looks it up by.
   *
   * @param {object[]} items - What the menu, or one of its submenus, offers
   * @returns {Element[]} The nodes for it
   */
  #buildTabMenuItems(items) {
    const nodes = [];
    for (const item of items) {
      if (item.separatorBefore && nodes.length) {
        nodes.push(document.createXULElement("menuseparator"));
      }
      if (item.items) {
        const menu = document.createXULElement("menu");
        menu.setAttribute("data-l10n-id", item.l10nId);
        const popup = document.createXULElement("menupopup");
        popup.append(...this.#buildTabMenuItems(item.items));
        menu.appendChild(popup);
        nodes.push(menu);
        continue;
      }
      const menuitem = document.createXULElement("menuitem");
      menuitem.dataset.index = this.#tabMenuItems.push(item) - 1;
      menuitem.setAttribute("data-l10n-id", item.l10nId);
      if (item.disabled) {
        menuitem.setAttribute("disabled", "true");
      }
      nodes.push(menuitem);
    }
    return nodes;
  }

  #clearStyleProperties() {
    lazy.appContentWrapper.style.removeProperty("transform");
    lazy.toastContainer.style.removeProperty("transform");
    gNavToolbox.style.removeProperty("transform");
    gNavToolbox.style.removeProperty("opacity");
  }

  /**
   * Clones the window button element to avoid layout issues
   * and moves the original to the library sidebar.
   */
  #adoptWindowButtons() {
    if (this.#hasAdoptedButtons) {
      return;
    }

    const realButtons = gZenVerticalTabsManager.actualWindowButtons;
    if (!this.#originalButtonsNextSibling) {
      this.#originalButtonsNextSibling = {
        isNext: realButtons.nextSibling,
        sibling: realButtons.nextSibling || realButtons.previousSibling,
        clone: realButtons.cloneNode(true),
      };

      this.#originalButtonsNextSibling.clone.classList.add(
        "zen-library-window-buttons-clone"
      );
      if (this.#originalButtonsNextSibling.isNext) {
        this.#originalButtonsNextSibling.sibling.before(
          this.#originalButtonsNextSibling.clone
        );
      } else {
        this.#originalButtonsNextSibling.sibling.after(
          this.#originalButtonsNextSibling.clone
        );
      }

      this._header.appendChild(realButtons);
    }
  }

  #restoreWindowButtons() {
    if (!this.#hasAdoptedButtons) {
      return;
    }

    const realButtons = gZenVerticalTabsManager.actualWindowButtons;
    if (this.#originalButtonsNextSibling) {
      this.#originalButtonsNextSibling.clone.remove();
      if (this.#originalButtonsNextSibling.isNext) {
        this.#originalButtonsNextSibling.sibling.before(realButtons);
      } else {
        this.#originalButtonsNextSibling.sibling.after(realButtons);
      }
      this.#originalButtonsNextSibling = null;
    }
  }

  #stylesLoaded = null;

  /**
   * @returns {Promise} A promise that is resolved once the styles have been loaded
   */
  #whenStylesLoaded() {
    this.#stylesLoaded ??= this.updateComplete.then(() => {
      const link = this.querySelector("link[rel='stylesheet']");
      if (!link || link.sheet) {
        return undefined;
      }
      return new Promise(resolve => {
        link.addEventListener("load", resolve, { once: true });
        link.addEventListener("error", resolve, { once: true });
      });
    });
    return this.#stylesLoaded;
  }

  #cleanupTimer = null;
  #idleCleanup = null;

  #scheduleIdleCleanup() {
    this.#cancelIdleCleanup();
    // A section that is costly to build (Spaces) stays mounted while it is
    // the one the library opens on, so opening never waits on building it.
    if (this.activeSection?.keepMountedWhenClosed) {
      return;
    }
    this.#cleanupTimer = window.setTimeout(() => {
      this.#cleanupTimer = null;
      this.#idleCleanup = window.requestIdleCallback(
        () => {
          this.#idleCleanup = null;
          this.#stylesLoaded = null;

          this.#contentMounted = false;
          this.#mounted = new Set([this.activeTab]);
          this.requestUpdate();
        },
        { timeout: IDLE_CLEANUP_TIMEOUT_MS }
      );
    }, CLEANUP_DELAY_MS);
  }

  #cancelIdleCleanup() {
    if (this.#cleanupTimer) {
      window.clearTimeout(this.#cleanupTimer);
      this.#cleanupTimer = null;
    }
    if (this.#idleCleanup) {
      window.cancelIdleCallback(this.#idleCleanup);
      this.#idleCleanup = null;
    }
  }

  static get isAvailable() {
    return (
      Services.prefs.getBoolPref("zen.library.enabled") &&
      !gZenVerticalTabsManager.hidesTabsToolbar
    );
  }

  /**
   * Opens or closes the library. With a tab id, opens the library on that
   * tab, switches to it if already open on another, or closes if it is
   * already the open one. Without one, plainly toggles open and closed.
   *
   * @param {string?} [tab] - A section id to open on
   */
  static toggle(tab = undefined) {
    if (!this.isAvailable) {
      return;
    }

    const lib = this.getInstance();
    const opening = lib.#target === 1;
    if (tab && tab in lib.zenLibrarySections) {
      if (opening && lib.activeTab === tab) {
        this.animateProgress(0);
      } else if (opening) {
        lib.activeTab = tab;
      } else {
        lib.activeTab = tab;
        this.animateProgress(1);
      }
      return;
    }
    this.animateProgress(opening ? 0 : 1);
  }

  /**
   * Animates the openProgress value of the
   * library using a spring based animation.
   * Handles initialization and cleanup.
   *
   * @param {number} target - The target end value
   */
  static async animateProgress(target) {
    const lib = this.getInstance();

    const settled =
      target === lib.#target &&
      target === lib.openProgress &&
      lib.#isOpen === (target === 1) &&
      !lib.#springControls;
    if (settled) {
      return;
    }

    const animation = ++lib.#animation;
    lib.#target = target;
    lib.#cancelIdleCleanup();
    // Opening needs up-to-date geometry. Closing reuses the current geometry
    // and must start immediately, even if an idle/background window has no
    // layout refresh pending. A rapid close also cancels an opening request
    // that is still waiting for its styles or first layout.
    if (target === 1) {
      await lib.#whenStylesLoaded();
      await window.promiseDocumentFlushed(() => {});
    }
    if (animation !== lib.#animation) {
      return;
    }

    if (lib.#springControls) {
      lib.#springControls.stop();
      lib.#springControls = null;
    }

    if (target === 1) {
      lib.#onOpenInit();
      lib.#isOpen = true;
    } else if (target === 0) {
      lib.#isOpen = false;
      lib.#canSwipe = false;
      lib.#tellSection("onLibraryClosing");
    }

    const finish = () => {
      if (animation !== lib.#animation) {
        return;
      }
      if (target === 0) {
        lib.#cleanup();
      }

      lib.openProgress = target;
      lib.#springControls = null;
      lib.removeAttribute("transitioning");
    };

    lib.setAttribute("transitioning", "true");
    if (lib.openProgress === target) {
      finish();
      return;
    }
    lib.#springControls = lib.#compositedSpring(lib.openProgress, target, () => {
      if (animation === lib.#animation) {
        finish();
      }
    });
  }

  static close() {
    let lib = this.getInstance();
    if (lib) {
      this.animateProgress(0);
    }
  }

  /**
   * Checks if the library can be opened
   * if a swipe would happen right now.
   *
   * @returns {boolean} True if library can be swiped
   */
  static readySwipeOpenLibrary() {
    const spaces = gZenWorkspaces.getWorkspaces();
    const current = gZenWorkspaces.getActiveWorkspaceFromCache();
    const libraryEnabled = this.isAvailable;
    const libraryOnRight = this.libraryOnRight;

    return (
      spaces.indexOf(current) === (libraryOnRight ? spaces.length - 1 : 0) &&
      libraryEnabled &&
      gZenWorkspaces.shouldSwipeEdgeActions
    );
  }

  /**
   * Resets the swipe which avoids the library getting
   * stuck after a swipe is interrupted by another swipe.
   */
  static async swipeReset() {
    const lib = this.getInstance();
    if (!lib.#shouldUnfreezeSwipe) {
      return;
    }
    lib.#shouldUnfreezeSwipe = false;

    // If a swipe is cancelled and instantly interrupted by a new swipe
    // that doesn't involve library (space switch),
    // which will cancel but not reset the ongoing revert animation,
    // the library will end up stuck.
    // To counteract this, we set the progress manually.
    this.animateProgress(lib.openProgress > 0.5 ? 1 : 0);
  }

  /**
   * Callback for when a swipe action is started.
   */
  static async startSwipe() {
    const lib = this.getInstance();
    const animation = ++lib.#animation;
    lib.#cancelIdleCleanup();
    lib.#canSwipe = true;
    lib.#beforeSwipeState = this.isLibraryOpen ? 1 : 0;

    await lib.#whenStylesLoaded();
    await window.promiseDocumentFlushed(() => {});
    // The swipe may already have ended, its own animation taking over.
    if (animation !== lib.#animation) {
      return;
    }

    lib.#onOpenInit();

    if (lib.#springControls) {
      lib.#springControls.stop();
      lib.#springControls = null;
    }

    lib.setAttribute("transitioning", "true");
    lib.style.pointerEvents = "none";
    lib.#shouldUnfreezeSwipe = true;
  }

  /**
   * Helper function to create an overshoot /
   * rubber band effect for the swipe interaction.
   *
   * @param {number} offset - The amount that overshot
   * @param {number} dimension - Reference scale
   * @param {number} constant - Rubber constant
   * @returns {number} The damped value
   */
  static #rubberBand(offset, dimension, constant = 0.55) {
    if (offset === 0 || dimension === 0) {
      return 0;
    }
    return (
      dimension *
      (1 - Math.exp(-(Math.abs(offset) * constant) / dimension)) *
      Math.sign(offset)
    );
  }

  /**
   * Calculates the correct progress based on the
   * normalized swipe translation and updates the
   * swipe progress with additional rubber banding.
   *
   * @param {number} rawProgress - The swipe translation
   */
  static swipeProgress(rawProgress) {
    const lib = this.getInstance();
    if (!lib.#canSwipe) {
      return;
    }

    const DAMPING_DIMENSION = 0.2;
    const RUBBER_BAND_CONSTANT = 0.08;
    const LIBRARY_SWIPE_FULL = 0.8;

    const translation = lib.#libraryOnRight ? -rawProgress : rawProgress;
    const deltaProgress = translation * LIBRARY_SWIPE_FULL;
    const progress = lib.#beforeSwipeState + deltaProgress;

    let progressDamped;
    if (progress < 0) {
      progressDamped =
        0 + this.#rubberBand(progress, DAMPING_DIMENSION, RUBBER_BAND_CONSTANT);
    } else if (progress > 1) {
      progressDamped =
        1 +
        this.#rubberBand(progress - 1, DAMPING_DIMENSION, RUBBER_BAND_CONSTANT);
    } else {
      progressDamped = progress;
    }

    lib.openProgress = progressDamped;
  }

  /**
   * Callback for when a swipe is
   * successfully stopped.
   *
   * @param {number} direction - The swipe direction
   * @returns {boolean} True if the new library state is open
   */
  static stopSwipe(direction) {
    const lib = this.getInstance();

    if (lib.#libraryOnRight) {
      direction = direction * -1;
    }

    const target = Math.max(-direction, 0);
    this.animateProgress(target);
    lib.#endSwipeAction();

    lib.#shouldUnfreezeSwipe = false;

    return lib.#isOpen;
  }

  /**
   * Callback for whenever the cancel
   * swipe animation is completed.
   */
  static swipeAnimationEnd() {
    const lib = this.getInstance();
    // A native cancellation can end at any progress, without the return
    // animation or successful-release callback. Restore the state from before
    // the swipe, and invalidate setup still waiting for styles or layout.
    const restore = lib.#canSwipe ? lib.#beforeSwipeState : null;
    if (restore !== null) {
      ++lib.#animation;
      lib.#shouldUnfreezeSwipe = false;
    }
    lib.#endSwipeAction();
    if (restore !== null) {
      this.animateProgress(restore);
    }
  }

  /**
   * Callback for whenever the swipe ends, called
   * either after a successful swipe (instantly),
   * cancelled swipe (after the cancel animation ends)
   * or when the swipe is interrupted (instant)
   */
  #endSwipeAction() {
    this.style.pointerEvents = "";
    this.#canSwipe = false;
    this.#beforeSwipeState = null;
    this.removeAttribute("transitioning");

    // This will only run if the swipe was
    // cancelled, otherwise cleanup will happen
    // in animateProgress (onComplete). A spring still running may dip
    // below zero on its way closed, and stopping it there would strand it.
    if (!ZenLibrary.isLibrarySlightlyOpen && !this.#springControls) {
      this.#cleanup();
    }
  }

  /**
   * Attaches the swipe callbacks to the
   * main app wrapper to avoid the swipe
   * ending unexpectedly mid-swipe.
   */
  #attachWrapperToSwipe() {
    if (this.#wrapperSwipeAttached) {
      return;
    }
    const appWrapper = document.getElementById("zen-main-app-wrapper");
    window.gZenWorkspaces._swipeManager?.attachWorkspaceSwipeGestures(
      appWrapper
    );
    this.#wrapperSwipeAttached = true;
  }

  /**
   * Detaches the swipe callbacks from
   * the main app wrapper.
   */
  #detachWrapperOfSwipe() {
    if (!this.#wrapperSwipeAttached) {
      return;
    }
    const appWrapper = document.getElementById("zen-main-app-wrapper");
    window.gZenWorkspaces._swipeManager?.detachWorkspaceSwipeGestures(
      appWrapper
    );
    this.#wrapperSwipeAttached = false;
  }

  /**
   * Fetches the actual width of the
   * navigator-toolbox and caches it.
   */
  #refreshToolboxWidth() {
    this.#toolboxWidth =
      window.windowUtils.getBoundsWithoutFlushing(gNavToolbox).width;
  }

  createRenderRoot() {
    return this;
  }

  static SIDEBAR_COMMANDS = [
    "cmd_zenToggleSidebar",
    "cmd_zenToggleTabsOnRight",
  ];

  #disabledCommands = [];

  /** Turns those commands off for as long as the library is up. */
  #holdSidebarCommands() {
    this.#disabledCommands = [];
    for (const id of ZenLibrary.SIDEBAR_COMMANDS) {
      const command = document.getElementById(id);
      if (command && !command.hasAttribute("disabled")) {
        command.setAttribute("disabled", "true");
        this.#disabledCommands.push(command);
      }
    }
  }

  /** Hands them back once the library is out of the way. */
  #releaseSidebarCommands() {
    for (const command of this.#disabledCommands) {
      command.removeAttribute("disabled");
    }
    this.#disabledCommands = [];
  }

  /**
   * Internal callback for whenever the
   * library is about to be opened.
   */
  #onOpenInit() {
    this.#tellSection("onLibraryOpening");
    if (!this.#initialized) {
      this.#initialized = true;
      this.isHidden = false;

      gURLBar.view.close();

      this.#cancelIdleCleanup();
      if (!this.#contentMounted) {
        this.#contentMounted = true;
        this.requestUpdate();
      }

      this.setAttribute("open", "true");
      this.#holdSidebarCommands();
      document.addEventListener("keydown", this, true);
      window.addEventListener("TabOpen", this);

      this.#attachWrapperToSwipe();
      window.gZenWorkspaces._swipeManager?.attachWorkspaceSwipeGestures(this);
      this.#resizeObserver.observe(this);
      ZenLibraryWidget.attachLibrary(this);
      this.#refreshToolboxWidth();
    }
    this.#focusActiveSection();
  }

  async #focusActiveSection() {
    // On the first open the sections are only being mounted now.
    await this.updateComplete;
    this.#tellSection("onLibraryOpened");
  }

  /**
   * Internal callback for cleaning up the library
   * after the library was just closed.
   */
  #cleanup() {
    // Even an already cleaned up library may have been restyled since, by the
    // last frames of a spring that outlived a swipe.
    this.#clearStyleProperties();
    if (!this.#initialized) {
      return;
    }
    this.#initialized = false;
    this.removeAttribute("open");
    this.#releaseSidebarCommands();
    // Cancel the icon animations this Library started (tracked as they are
    // created). Asking elements for their animations flushes style, which
    // on close forced a full restyle right after the slide ended.
    for (const animation of this.#iconAnimations) {
      animation.cancel();
    }
    this.#iconAnimations.clear();
    this.#mounted = new Set([this.activeTab]);
    this.requestUpdate();

    if (this.#springControls) {
      this.#springControls.stop();
      this.#springControls = null;
    }
    this.removeAttribute("transitioning");

    this.#detachWrapperOfSwipe();
    window.gZenWorkspaces._swipeManager?.detachWorkspaceSwipeGestures(this);

    this.#restoreWindowButtons();
    ZenLibraryWidget.detachLibrary(this);
    this.#resizeObserver.disconnect();
    document.removeEventListener("keydown", this, true);
    window.removeEventListener("TabOpen", this);
    this.isHidden = true;
    this.#scheduleIdleCleanup();
  }

  handleEvent(e) {
    switch (e.type) {
      case "TabOpen":
        this.onTabOpen();
        break;
      case "unload":
        this.#teardown();
        break;
      case "keydown":
        this.onKeyDown(e);
        break;
    }
  }

  #teardown() {
    this.#cleanup();
    this.#cancelIdleCleanup();
    this.#contentMounted = false;
    this.#mounted = new Set([this.activeTab]);
    this._content?.replaceChildren();
  }

  onTabOpen() {
    if (this.#isOpen && !this.#keepingOpen) {
      ZenLibrary.animateProgress(0);
    }
  }

  #keepingOpen = false;

  /**
   * Opens something in a tab without the library taking that as a reason to
   * close itself, for a tab asked for from inside it that stays in the
   * background.
   *
   * @param {function()} openTab - Opens the tab
   */
  keepOpenWhile(openTab) {
    this.#keepingOpen = true;
    try {
      openTab();
    } finally {
      this.#keepingOpen = false;
    }
  }

  onKeyDown(e) {
    if (
      !this.hasAttribute("open") ||
      e.key !== "Escape" ||
      e.ctrlKey ||
      e.altKey ||
      e.metaKey ||
      e.shiftKey
    ) {
      return;
    }
    for (const section of this._content?.children ?? []) {
      if (section.dataset?.section === this.activeTab && section.onEscape?.()) {
        e.preventDefault();
        return;
      }
    }
    const focused = document.activeElement;
    // Easel previews live outside the sidebar. Their canvas owns Escape for
    // finishing text edits and clearing selection; closing Library here would
    // destroy that editor before its key handler can run.
    if (focused?.closest(".zen-easel-preview-overlay")) {
      return;
    }
    if (
      focused?.closest("zen-library") === this &&
      !focused.closest(".zen-library-search-box")
    ) {
      return;
    }
    ZenLibrary.animateProgress(0);
  }

  firstUpdated() {
    if (super.firstUpdated) {
      super.firstUpdated();
    }
    this.#buildFooterButtons();
  }

  /**
   * Helper for preparing the XUL buttons
   * at the bottom of the Library sidebar.
   */
  #buildFooterButtons() {
    const footer = this.querySelector("#zen-library-footer");

    // Arc's Library footer: SF Symbols arrow.left and gift at 16 pt medium.
    const buttons = [
      {
        name: "close",
        image: "chrome://browser/skin/zen-icons/library/footer-back.svg",
        l10nId: "library-footer-close-button",
        command: () => ZenLibrary.animateProgress(0),
      },
      {
        name: "donate",
        image: "chrome://browser/skin/zen-icons/library/footer-gift.svg",
        l10nId: "library-footer-donate-button",
        command: () => {
          window.openTrustedLinkIn("https://www.zen-browser.app/donate", "tab");
          ZenLibrary.animateProgress(0);
        },
      },
    ];

    this.#ensureFooterTooltip();
    for (const { name, image, l10nId, command } of buttons) {
      const button = document.createXULElement("toolbarbutton");
      button.className = "toolbarbutton-1";
      button.setAttribute("data-zen-library-footer", name);
      button.setAttribute("image", image);
      button.setAttribute("data-l10n-id", l10nId);
      button.setAttribute("tooltip", "zen-library-tooltip");
      button.addEventListener("command", command);
      footer.appendChild(button);
    }
  }

  // Arc shows its tooltip pill (the Space tooltip's palette, without keys)
  // beside the footer buttons. The label is the button's
  // localized accessible name: Gecko shows its default tooltip for any
  // element with tooltiptext and ignores the tooltip attribute.
  #ensureFooterTooltip() {
    if (document.getElementById("zen-library-tooltip")) {
      return;
    }
    const html = name => document.createElementNS("http://www.w3.org/1999/xhtml", name);
    const tooltip = document.createXULElement("tooltip");
    tooltip.id = "zen-library-tooltip";
    // Arc's pill may cover the Dock, which Gecko keeps popups out of unless
    // they are unconstrained; it is placed by the button, not the pointer.
    tooltip.setAttribute("flip", "none");
    const pill = html("div");
    pill.className = "zen-space-tooltip-pill";
    const label = html("span");
    label.className = "zen-space-tooltip-name";
    pill.append(label);
    tooltip.append(pill);
    document.getElementById("mainPopupSet").append(tooltip);
    tooltip.addEventListener("popupshowing", event => {
      const button = tooltip.triggerNode?.closest("toolbarbutton[data-zen-library-footer]");
      const text = button?.getAttribute("aria-label");
      if (!text) {
        event.preventDefault();
        return;
      }
      label.textContent = text;
      const toolbox = window.getComputedStyle(document.getElementById("navigator-toolbox"));
      const rgba = InspectorUtils.colorToRGBA(toolbox.getPropertyValue("--toolbox-textcolor").trim() || toolbox.color);
      const dark = document.documentElement.getAttribute("zen-should-be-dark-mode") === "true";
      tooltip.style.setProperty("--zen-space-tooltip-background",
        rgba ? `rgb(${rgba.r} ${rgba.g} ${rgba.b})` : (dark ? "white" : "black"));
      tooltip.style.setProperty("--zen-space-tooltip-foreground", dark ? "black" : "white");
      const footer = document.getElementById("zen-sidebar-foot-buttons");
      const style = footer && window.getComputedStyle(footer);
      const palette = ["background", "title"].map(token =>
        [`--arc-tooltip-${token}`, style?.getPropertyValue(`--arc-tooltip-${token}`).trim()]);
      const arc = palette.every(([, value]) => value);
      for (const [property, value] of palette) {
        if (arc) {
          tooltip.style.setProperty(property, value);
        } else {
          tooltip.style.removeProperty(property);
        }
      }
      tooltip.style.colorScheme = arc ? "light dark" : dark ? "light" : "dark";
      tooltip.toggleAttribute("zen-positioning", true);
    });
    // Arc presents the pill for the hovered button rather than the pointer:
    // its top-left corner sits 10 pt right of and 10.7 pt below the button's
    // centre, the same for both footer buttons (measured against Arc).
    tooltip.addEventListener("popupshown", () => {
      const button = tooltip.triggerNode?.closest("toolbarbutton[data-zen-library-footer]");
      if (button) {
        const rect = button.getBoundingClientRect();
        tooltip.moveTo(
          Math.round(window.mozInnerScreenX + rect.left + rect.width / 2 + 10),
          Math.round(window.mozInnerScreenY + rect.top + rect.height / 2 + 10.7));
      }
      tooltip.removeAttribute("zen-positioning");
    });
  }

  updated(changedProperties) {
    super.updated?.(changedProperties);
    this.#updateMountedSections();
    if (changedProperties.has("_activeTab") &&
        changedProperties.get("_activeTab") !== undefined &&
        this.hasAttribute("open") &&
        !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      const icon = this.querySelector(".zen-library-tab[active] .zen-library-tab-icon-image");
      if (icon) {
        // Arc plays hover-start (frame 1) through selection-end, including
        // its final frame. Deselection changes the tint without stopping the
        // previous icon. Keep its final pose until the Library closes.
        for (const animation of this.#iconAnimations) {
          if (animation.effect?.target === icon) {
            animation.cancel();
            this.#iconAnimations.delete(animation);
          }
        }
        const end = this.activeTab === "boosts" ? 45 : 35;
        this.#iconAnimations.add(icon.animate([
          { transform: "translateX(-28px)" },
          { transform: `translateX(${-28 * end}px)` },
        ], { duration: end / 60 * 1000, easing: `steps(${end}, jump-none)`, fill: "forwards" }));
      }
    }
  }

  /**
   * Tells the section being looked at that the library is opening or closing,
   * for one that would rather not be dragged along as it slides.
   *
   * @param {"onLibraryOpening"|"onLibraryClosing"} hook
   */
  #tellSection(hook) {
    for (const section of this._content?.children ?? []) {
      if (section.dataset?.section === this.activeTab) {
        section[hook]?.();
      }
    }
  }

  #updateMountedSections() {
    for (const section of this._content?.children ?? []) {
      const id = section.dataset?.section;
      if (!id) {
        continue;
      }
      const showing = id === this.activeTab;
      const wasShowing = section.hasAttribute("showing");
      section.hidden = !showing;
      section.toggleAttribute("showing", showing);
      if (showing !== wasShowing) {
        (showing ? section.onShown : section.onHidden)?.call(section);
      }
    }
  }

  render() {
    return html`
      <link
        rel="stylesheet"
        href="chrome://browser/content/zen-styles/zen-library.css"
      />
      <link rel="stylesheet" href="chrome://browser/content/zen-easels/easel.css" />
      <hbox id="zen-library-panel">
        <vbox
          id="zen-library-side"
          style=${`--zen-library-tab-count: ${this.#railSections.length}`}
        >
          <vbox id="zen-library-header"></vbox>
          <vbox id="zen-library-sidebar-tabs">
            ${this.#railSections.map(
              Section => html`
                <vbox class="zen-library-tab-slot">
                  <button
                    type="button"
                    class="zen-library-tab"
                    aria-labelledby=${`zen-library-tab-label-${Section.id}`}
                    ?active=${this.activeTab === Section.id}
                    data-section=${Section.id}
                    @contextmenu=${event => this.#openTabMenu(event, Section)}
                    @click=${() => { this.activeTab = Section.id; }}
                  >
                    <div class="zen-library-tab-icon">
                      <div class="zen-library-tab-icon-image"></div>
                    </div>
                    <label
                      id=${`zen-library-tab-label-${Section.id}`}
                      data-l10n-id=${Section.tabLabel ?? Section.label}
                    ></label>
                  </button>
                </vbox>
              `
            )}
          </vbox>
          <toolbar
            id="zen-library-footer"
            class="chromeclass-location"
            mode="icons"
            fullscreentoolbar="true"
          ></toolbar>
        </vbox>
        <vbox id="zen-library-content">
          ${
            this.#contentMounted
              ? repeat(
                  [...this.#mounted],
                  id => id,
                  id => this.zenLibrarySections[id].render(this)
                )
              : nothing
          }
        </vbox>
      </hbox>
    `;
  }
}

customElements.define("zen-library", ZenLibrary);
