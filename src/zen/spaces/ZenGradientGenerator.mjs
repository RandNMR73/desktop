/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { nsZenMultiWindowFeature } from "chrome://browser/content/zen-components/ZenCommonUtils.mjs";
import { colorPadP3, colorPadSRGB, colorPadHSL, colorPadRange,
  colorPadPosition, colorPadColor, COLOR_PAD_PRESET_PAGES, colorPadPresetColors,
  intensitySliderGeometry, intensitySliderValueAt, textureDialValue, textureDialValueAt,
  textureDialGeometry, nextTextureDialState, textureDialCrossesHaptic, ThemeControlHoverMotion, TextureDialProgressMotion, ColorPadPositionMotion } from "resource:///modules/zen/ZenThemeColorPad.mjs";
import { nativeSpaceColorPad } from "resource:///modules/zen/ZenNativeTheme.sys.mjs";
import { ThemeAppearanceIcon, ThemeAppearanceTooltip } from "resource:///modules/zen/ZenThemeAppearance.mjs";

const lazy = {};

// Persist the existing theme opacity representation; the control exposes
// Arc's normalized 0..1 intensity, independent of the CSS fallback's range.
ChromeUtils.defineLazyGetter(lazy, "MAX_OPACITY", () => .8);
ChromeUtils.defineLazyGetter(lazy, "MIN_OPACITY", () =>
  window.matchMedia("(-moz-platform: macos)").matches ? .3 : .25);

ChromeUtils.defineLazyGetter(lazy, "browserBackgroundElement", () => {
  return document.getElementById("zen-browser-background");
});

ChromeUtils.defineLazyGetter(lazy, "toolbarBackgroundElement", () => {
  return document.getElementById("zen-toolbar-background");
});

const EXPLICIT_LIGHTNESS_TYPE = "explicit-lightness";
const EXPLICIT_BLACKWHITE_TYPE = "explicit-black-white";

/**
 * A class that manages the theme picker for Zen Workspaces.
 * It allows users to create and customize gradients for their workspace themes.
 */
export class nsZenThemePicker extends nsZenMultiWindowFeature {
  static MAX_DOTS = 3;

  currentOpacity = 0.5;
  dots = [];
  colorPad = null;
  colorPadGeneration = 0;
  useAlgo = "";
  #lastNoiseTexture = null;
  #currentLightness = 50;

  #allowTransparencyOnSidebar = Services.prefs.getBoolPref(
    "zen.theme.acrylic-sidebar",
    false
  );

  #colorPage = 0;
  #gradientsCache = new Map();
  #mediaQueries = new Map();
  #isPrivateWindow = null;
  #nativeAccentColorCache = null;
  #appliedTheme = {
    primary: null,
    toolbox: null,
    scheme: null,
    background: null,
    toolbar: null,
    defaultTheme: null,
    shouldBeDark: null,
  };

  constructor() {
    super();
    this.#initNativeAccentColorInvalidation();
    if (
      !gZenWorkspaces.shouldHaveWorkspaces ||
      gZenWorkspaces.privateWindowOrDisabled
    ) {
      return;
    }
    this.promiseInitialized = new Promise(resolve => {
      this._resolveInitialized = resolve;
    });
    this.dragStartPosition = null;

    this.isLegacyVersion =
      Services.prefs.getIntPref("zen.theme.gradient-legacy-version", 1) === 0;

    ChromeUtils.defineLazyGetter(this, "panel", () =>
      document.getElementById("PanelUI-zen-gradient-generator")
    );
    ChromeUtils.defineLazyGetter(this, "toolbox", () =>
      document.getElementById("TabsToolbar")
    );
    ChromeUtils.defineLazyGetter(this, "customColorInput", () =>
      document.getElementById("PanelUI-zen-gradient-generator-custom-input")
    );
    ChromeUtils.defineLazyGetter(this, "customColorList", () =>
      document.getElementById("PanelUI-zen-gradient-generator-custom-list")
    );

    this.panel.addEventListener(
      "popupshowing",
      this.handlePanelOpen.bind(this)
    );
    this.panel.addEventListener(
      "popuphidden",
      this.handlePanelClose.bind(this)
    );
    this.panel.addEventListener("command", this.handlePanelCommand.bind(this));

    this.initIntensityInput();

    // Call the rest of the initialization
    this.initContextMenu();
    this.initPredefinedColors();

    this._resolveInitialized();
    delete this._resolveInitialized;

    this.initCustomColorInput();
    this.initTextureInput();
    this.initSchemeButtons();
    this.initColorPages();

    const darkModeChange = this.handleDarkModeChange.bind(this);
    window
      .matchMedia("(prefers-color-scheme: dark)")
      .addEventListener("change", darkModeChange);

    XPCOMUtils.defineLazyPreferenceGetter(
      this,
      "windowSchemeType",
      "zen.view.window.scheme",
      2,
      darkModeChange
    );

    XPCOMUtils.defineLazyPreferenceGetter(
      this,
      "darkModeBias",
      "zen.theme.dark-mode-bias",
      "0.5"
    );
  }

  handleDarkModeChange() {
    this.#nativeAccentColorCache = null;
    this.updateAppearanceButtons();
    // Appearance is a rendering preference, not an edit to the Space. The
    // picker may be closed, or may contain an unfinished edit to another Space.
    for (const workspace of gZenWorkspaces.getWorkspaces()) {
      this.invalidateGradientCache(workspace.uuid);
    }
    this.onWorkspaceChange(gZenWorkspaces.getActiveWorkspace(), true, null, false);
    Services.obs.notifyObservers(null, "zen-space-gradient-update");
    Services.obs.notifyObservers(null, "zen-theme-change");
  }

  get isPrivateWindow() {
    this.#isPrivateWindow ??= PrivateBrowsingUtils.isWindowPrivate(window);
    return this.#isPrivateWindow;
  }

  get isDarkMode() {
    if (this.isPrivateWindow) {
      return true;
    }
    switch (this.windowSchemeType) {
      case 0:
        return true;
      case 1:
        return false;
      default:
    }
    return this.#mediaQuery("(prefers-color-scheme: dark)").matches;
  }

  get colorHarmonies() {
    return [
      { type: "complementary", angles: [180] },
      { type: "singleAnalogous", angles: [40] },
      { type: "splitComplementary", angles: [150, 210] },
      { type: "analogous", angles: [40, 320] },
      { type: "triadic", angles: [120, 240] },
      { type: "floating", angles: [] },
    ];
  }

  initContextMenu() {
    const menu = window.MozXULElement.parseXULToFragment(`
        <menuitem id="zenToolbarThemePicker"
                  data-lazy-l10n-id="zen-workspaces-change-theme"
                  command="cmd_zenOpenZenThemePicker"/>
      `);
    document.getElementById("toolbar-context-customize").before(menu);
  }

  openThemePicker(event) {
    const fromForm = event.explicitOriginalTarget?.classList?.contains(
      "zen-workspace-creation-edit-theme-button"
    );
    const isRightSide = window.gZenVerticalTabsManager._prefsRightSide;
    PanelMultiView.openPopup(this.panel, this.toolbox, {
      position: isRightSide ? "topleft topright" : "topright topleft",
      triggerEvent: event,
      y: fromForm ? -160 : 0,
      x: -10,
    });
  }

  initCustomColorInput() {
    this.customColorInput.addEventListener("change", event => {
      // Prevent the popup from closing when the input is focused
      this.openThemePicker(event);
    });
  }

  initPredefinedColors() {
    const wrapper = document.getElementById("PanelUI-zen-gradient-generator-color-pages");
    const pages = COLOR_PAD_PRESET_PAGES.map(presets => {
      const page = document.createXULElement("hbox");
      for (const preset of presets) {
        const button = document.createXULElement("toolbarbutton");
        button.classList.add("no-squircles", "zen-theme-preset");
        button.setAttribute("data-preset", preset.id);
        button.setAttribute("aria-label", `${preset.group} ${preset.index}${preset.count === 3 ? " gradient" : ""}`);
        const colors = colorPadPresetColors(preset).map(p3 =>
          `color(display-p3 ${p3.join(" ")}${preset.count === 3 ? " / 0.85" : ""})`);
        button.style.background = colors.length === 1 ? colors[0]
          : `linear-gradient(135deg, ${colors.join(", ")})`;
        button.addEventListener("command", () => this.selectColorPreset(preset));
        page.appendChild(button);
      }
      return page;
    });
    wrapper.replaceChildren(...pages);
  }

  selectColorPreset(preset) {
    const rect = window.windowUtils.getBoundsWithoutFlushing(
      this.panel.querySelector(".zen-theme-picker-gradient"));
    if (!(rect.width > 0 && rect.height > 0)) return;
    this.endColorPadDrag();
    this.colorPadGeneration++;
    const workspace = this.workspaceBeingEdited;
    const appearance = this.colorPad?.appearance ?? workspace.theme.colorPadAppearance ?? "automatic";
    const colors = colorPadPresetColors(preset);
    const [, saturation, lightness] = colorPadHSL(colors[0]);
    const prior = workspace.theme.gradientColors.find(color => color.isPrimary) ?? workspace.theme.gradientColors[0];
    const priorP3 = prior && !prior.isCustom && colorPadP3(
      prior.p3 ?? prior.c.map(channel => channel / 255), prior.p3 ? "display-p3" : "srgb");
    // didSelectColorSet changes the primary, count and wheel. Automatic starts
    // a fresh range around the preset; an explicitly forced range is retained.
    this.colorPad = {
      range: appearance === "automatic" ? colorPadRange(lightness)
        : this.colorPad?.range ?? colorPadRange(priorP3 ? colorPadHSL(priorP3)[2] : lightness, appearance),
      saturation: Math.max(.01, saturation), workspace: workspace.uuid, appearance,
      texture: this.colorPad?.texture ?? workspace.theme.colorPadTexture ?? "grain",
    };
    this.useAlgo = preset.wheel;
    this.#currentLightness = lightness * 100;
    this.customColorList.replaceChildren();
    for (const dot of this.dots.slice(colors.length)) {
      this._colorPadPositionMotion?.remove(dot.element);
      dot.element.remove();
    }
    this.dots = this.dots.slice(0, colors.length);
    const positions = colors.map((p3, ID) => {
      const point = colorPadPosition(p3, this.colorPad.range);
      return { ID, type: EXPLICIT_LIGHTNESS_TYPE,
        position: { x: (point.x + 1) * rect.width / 2, y: (point.y + 1) * rect.height / 2 } };
    });
    if (!this.dots.length) this.spawnDot({ ...positions[0].position, type: EXPLICIT_LIGHTNESS_TYPE }, true);
    this.handleColorPositions(positions, true);
    // Keep the asset's exact primary, including pure white/black and colors
    // outside a forced range. Only a subsequent drag clamps it to that range.
    this.dots.forEach((dot, index) => this.paintColorPadDot(dot.element, colors[index]));
    this.updateCurrentWorkspace();
  }

  initColorPages() {
    const leftButton = document.getElementById(
      "PanelUI-zen-gradient-generator-color-page-left"
    );
    const rightButton = document.getElementById(
      "PanelUI-zen-gradient-generator-color-page-right"
    );
    const pagesWrapper = document.getElementById(
      "PanelUI-zen-gradient-generator-color-pages"
    );
    const pages = pagesWrapper.children;
    pagesWrapper.addEventListener("wheel", event => {
      event.preventDefault();
      event.stopPropagation();
    });
    const changePage = direction => {
      this.#colorPage = Math.max(0, Math.min(pages.length - 1, this.#colorPage + direction));
      // The row includes an inter-page gap and extra mask/hover space. Dividing
      // scrollWidth by the page count gives the wrong pitch. Use fractional
      // page origins so the half-point gaps remain aligned at every scale.
      const first = window.windowUtils.getBoundsWithoutFlushing(pages[0]);
      const selected = window.windowUtils.getBoundsWithoutFlushing(pages[this.#colorPage]);
      pagesWrapper.scrollLeft = selected.x - first.x;
      leftButton.disabled = this.#colorPage === 0;
      rightButton.disabled = this.#colorPage === pages.length - 1;
    };
    leftButton.addEventListener("command", () => changePage(-1));
    rightButton.addEventListener("command", () => changePage(1));
  }

  initSchemeButtons() {
    const buttons = document.getElementById(
      "PanelUI-zen-gradient-generator-scheme"
    );
    this.appearanceIcons = Object.entries({ auto: "automatic", light: "sun", dark: "moon" })
      .map(([scheme, animation]) => new ThemeAppearanceIcon(
        document.getElementById(`PanelUI-zen-gradient-generator-scheme-${scheme}`),
        animation, this.panel
      ));
    this.appearanceTooltip = new ThemeAppearanceTooltip(this.panel);
    for (const icon of this.appearanceIcons) this.appearanceTooltip.register(icon.button, icon.name);
    this.updateAppearanceButtons();
    buttons.addEventListener("click", event => {
      const target = event.target.closest(".subviewbutton");
      if (!target) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      const scheme = target.id.replace(
        "PanelUI-zen-gradient-generator-scheme-",
        ""
      );
      if (!scheme) {
        return;
      }
      const themeInt = {
        auto: 2,
        light: 1,
        dark: 0,
      }[scheme];
      if (themeInt === undefined) {
        return;
      }
      Services.prefs.setIntPref("zen.view.window.scheme", themeInt);
      this.updateAppearanceButtons();
    });
  }

  updateAppearanceButtons() {
    const selected = { 0: "moon", 1: "sun", 2: "automatic" }[
      Services.prefs.getIntPref("zen.view.window.scheme", 2)
    ] ?? "automatic";
    for (const icon of this.appearanceIcons ?? []) icon.setSelected(icon.name === selected);
  }

  initTextureInput() {
    const wrapper = document.getElementById("PanelUI-zen-gradient-generator-texture-wrapper");
    const svgNS = "http://www.w3.org/2000/svg";
    const svg = (name, attributes = {}) => {
      const element = document.createElementNS(svgNS, name);
      for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, value);
      return element;
    };
    const drawing = svg("svg", { viewBox: "0 0 80 80", "aria-hidden": "true" });
    const defs = svg("defs"), mask = svg("mask", { id: "zen-texture-progress-mask",
      maskUnits: "userSpaceOnUse", x: 0, y: 0, width: 80, height: 80 });
    this._textureMaskPath = svg("path", { fill: "none", stroke: "white",
      "stroke-width": 6, "stroke-linecap": "square" });
    mask.appendChild(this._textureMaskPath); defs.appendChild(mask); drawing.appendChild(defs);
    for (const active of [false, true]) {
      const group = svg("g", { class: active ? "texture-dots-active" : "texture-dots-base" });
      if (active) group.setAttribute("mask", "url(#zen-texture-progress-mask)");
      for (const { x, y } of textureDialGeometry(0).dots) {
        group.appendChild(svg("circle", { cx: x, cy: y, r: 2.5 }));
      }
      drawing.appendChild(group);
    }
    this._textureInput = document.createElement("input");
    Object.assign(this._textureInput, { type: "range", min: "0", max: "1", step: "any",
      id: "PanelUI-zen-gradient-generator-texture" });
    this._textureInput.setAttribute("aria-label", "Noise amount");
    this._textureInput.addEventListener("input", () => {
      if (!this._textureInput.disabled) this.setTextureValue(Number(this._textureInput.value), "slider");
    });
    this._textureInput.addEventListener("keydown", event => {
      if (this._textureInput.disabled || event.altKey || event.ctrlKey || event.metaKey) return;
      // Keep rotation continuous without Gecko's step="any" arrow default
      // jumping a whole unit. Non-rotation input still uses the 5% reducer.
      const delta = { ArrowLeft: -.05, ArrowDown: -.05, ArrowRight: .05,
        ArrowUp: .05, PageDown: -.1, PageUp: .1 }[event.key];
      const value = event.key === "Home" ? 0 : event.key === "End" ? 1 :
        delta === undefined ? null : this.currentTexture + delta;
      if (value === null) return;
      event.preventDefault(); event.stopPropagation();
      this.setTextureValue(value, "slider");
    });
    this._textureCenter = document.createElement("button");
    this._textureCenter.id = "PanelUI-zen-gradient-generator-texture-center";
    this._textureCenter.type = "button";
    this._textureCenter.setAttribute("aria-label", "Cycle noise texture");
    this._textureCenter.setAttribute("title", "Noise");
    this._textureCenter.addEventListener("click", event => {
      event.preventDefault(); event.stopPropagation();
      if (this._textureCenter.disabled || this._textureSuppressClick) return;
      const next = nextTextureDialState(this.currentTexture, this.colorPad?.texture);
      if (!this.colorPad) return;
      this.currentTexture = next.noise;
      this.colorPad.texture = next.texture;
      this.updateCurrentWorkspace();
    });
    this._textureCenter.addEventListener("MozRotateGestureStart", event => this.onTextureRotationStart(event));
    this._textureCenter.addEventListener("wheel", event => this.onTextureWheel(event), { passive: false });
    this._textureCenter.addEventListener("mouseleave", () => this.endTextureWheel());
    this._textureHandler = document.createElement("div");
    this._textureHandler.id = "PanelUI-zen-gradient-generator-texture-handler";
    this._textureHandler.setAttribute("aria-hidden", "true");
    this._textureHandler.addEventListener("mouseenter", () => {
      if (!this._textureInput.disabled) this.setControlHover(this._textureHandler, true);
    });
    this._textureHandler.addEventListener("mouseleave", () => this.setControlHover(this._textureHandler, false));
    wrapper.append(drawing, this._textureInput, this._textureCenter, this._textureHandler);
    wrapper.addEventListener("mousedown", event => this.onTextureHandlerMouseDown(event));
  }

  updateTextureControl(enabled) {
    const wrapper = document.getElementById("PanelUI-zen-gradient-generator-texture-wrapper");
    const g = textureDialGeometry(this.currentTexture);
    this._textureInput.value = String(g.value);
    this._textureInput.disabled = this._textureCenter.disabled = !enabled;
    this._textureInput.setAttribute("aria-valuetext", `${Math.round(g.value * 100)}%`);
    wrapper.toggleAttribute("disabled", !enabled);
    wrapper.toggleAttribute("noise-off", !g.value);
    wrapper.setAttribute("texture", this.colorPad?.texture ??
      this.workspaceBeingEdited?.theme.colorPadTexture ?? "grain");
    if (!enabled) {
      this.endTextureDrag(); this.endTextureRotation();
      this._controlHoverMotion?.reset(this._textureHandler);
    }
    this._textureProgressMotion ??= new TextureDialProgressMotion(window, value => {
      this._textureMaskPath.setAttribute("d", textureDialGeometry(value).mask);
    });
    const space = this.workspaceBeingEdited?.uuid;
    this._textureProgressMotion.set(g.value, enabled && this.panel?.state === "open" &&
      this._textureProgressSpace === space);
    this._textureProgressSpace = space;
    if (this._textureRenderedValue === g.value) return;
    this._textureRenderedValue = g.value;
    this._textureHandler.style.left = `${g.x}px`;
    this._textureHandler.style.top = `${g.y}px`;
    this._textureHandler.style.rotate = `${g.angle}deg`;
  }

  setTextureValue(value, gesture) {
    const next = textureDialValue(value, gesture), previous = this.currentTexture;
    if (next === null || previous === next || this._textureInput.disabled) return;
    this.currentTexture = next;
    this.updateCurrentWorkspace();
    if (["drag", "rotation"].includes(gesture) && textureDialCrossesHaptic(previous, next)) {
      /* eslint-disable mozilla/valid-services */
      Services.zen.playHapticFeedback();
    }
  }

  onTextureHandlerMouseDown(event) {
    if (event.button !== 0 || this._textureInput.disabled) return;
    const wrapper = document.getElementById("PanelUI-zen-gradient-generator-texture-wrapper");
    const rect = window.windowUtils.getBoundsWithoutFlushing(wrapper);
    // Arc's outer hit region is a circle, not the enclosing square.
    if (Math.hypot(event.clientX - rect.x - 40, event.clientY - rect.y - 40) > 40) return;
    const center = this._textureCenter.contains(event.target);
    if (!center) { event.preventDefault(); this._textureInput.focus({ preventScroll: true }); }
    event.stopPropagation();
    this.endTextureDrag();
    this.endTextureRotation();
    this._textureSuppressClick = false;
    const end = event => {
      const drag = this._textureDrag;
      if (event.type === "mouseup" && event.button === 0 && drag && !drag.center && !drag.moved) {
        this.setTextureValue(textureDialValueAt(event.clientX - rect.x, event.clientY - rect.y), "dialClick");
      }
      this.endTextureDrag();
    };
    const move = event => {
      const drag = this._textureDrag;
      if (!drag || (event.buttons === 0)) { this.endTextureDrag(); return; }
      if (!drag.moved && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 10) return;
      event.preventDefault();
      drag.moved = true;
      this._textureSuppressClick = true;
      wrapper.setAttribute("dragging", "true");
      this.setTextureValue(textureDialValueAt(event.clientX - rect.x, event.clientY - rect.y), "drag");
    };
    this._textureDrag = { x: event.clientX, y: event.clientY, center, moved: false, move, end, wrapper };
    document.addEventListener("mousemove", move);
    document.addEventListener("mouseup", end);
    window.addEventListener("blur", end);
  }

  endTextureDrag() {
    const drag = this._textureDrag;
    if (drag) {
      document.removeEventListener("mousemove", drag.move);
      document.removeEventListener("mouseup", drag.end);
      window.removeEventListener("blur", drag.end);
      drag.wrapper.removeAttribute("dragging");
      this._textureDrag = null;
    }
    this.endTextureWheel();
    // Suppress only the click delivered after the drag's mouseup.
    clearTimeout(this._textureClickTimer);
    this._textureClickTimer = setTimeout(() => { this._textureSuppressClick = false; }, 0);
  }

  onTextureRotationStart(event) {
    if (this._textureInput.disabled || !Number.isFinite(event.delta)) return;
    this.endTextureDrag();
    this.endTextureRotation();
    const wrapper = document.getElementById("PanelUI-zen-gradient-generator-texture-wrapper");
    const end = event => {
      if (event.type === "MozRotateGesture") {
        event.preventDefault(); event.stopPropagation();
      }
      this.endTextureRotation();
    };
    const update = event => {
      const rotation = this._textureRotation;
      if (!rotation || !Number.isFinite(event.delta)) return;
      event.preventDefault(); event.stopPropagation();
      // Gecko start/update deltas are incremental degrees, clockwise positive.
      // Arc's RotationGesture supplies accumulated radians to its handler;
      // that handler adds half a revolution's fraction to the current value.
      rotation.degrees += event.delta;
      if (!rotation.recognized && Math.abs(rotation.degrees) < 1) return;
      rotation.recognized = true;
      wrapper.setAttribute("rotating", "true");
      this.setTextureValue(this.currentTexture + rotation.degrees / 720, "rotation");
    };
    this._textureRotation = { degrees: 0, recognized: false, update, end, wrapper };
    document.addEventListener("MozRotateGestureUpdate", update, true);
    document.addEventListener("MozRotateGesture", end, true);
    window.addEventListener("blur", end);
    update(event);
  }

  endTextureRotation() {
    const rotation = this._textureRotation;
    if (!rotation) return;
    document.removeEventListener("MozRotateGestureUpdate", rotation.update, true);
    document.removeEventListener("MozRotateGesture", rotation.end, true);
    window.removeEventListener("blur", rotation.end);
    rotation.wrapper.removeAttribute("rotating");
    this._textureRotation = null;
  }

  onTextureWheel(event) {
    if (this._textureInput.disabled || !Number.isFinite(event.deltaY) || !event.deltaY) return;
    event.preventDefault(); event.stopPropagation();
    if (!this._textureWheelBlur) {
      this._textureWheelBlur = () => this.endTextureWheel();
      window.addEventListener("blur", this._textureWheelBlur);
    }
    this._textureWheelDelta = event.deltaY < 0 ? .125 : -.125;
    const apply = () => {
      const delta = this._textureWheelDelta;
      this._textureWheelDelta = 0;
      this._textureWheelLast = performance.now();
      this.setTextureValue(this.currentTexture + delta, "scrollWheel");
    };
    const elapsed = performance.now() - (this._textureWheelLast ?? -Infinity);
    if (elapsed >= 200) { apply(); return; }
    if (this._textureWheelTimer) return;
    this._textureWheelTimer = setTimeout(() => {
      this._textureWheelTimer = null;
      apply();
    }, 200 - elapsed);
  }

  endTextureWheel() {
    if (this._textureWheelBlur) window.removeEventListener("blur", this._textureWheelBlur);
    this._textureWheelBlur = null;
    clearTimeout(this._textureWheelTimer);
    this._textureWheelTimer = null;
    this._textureWheelDelta = 0;
    this._textureWheelLast = null;
  }

  setControlHover(control, hovered) {
    this._controlHoverMotion ??= new ThemeControlHoverMotion(window, (element, scale, radius, y) => {
      element.style.setProperty("--zen-control-hover-scale", scale);
      element.style.setProperty("--zen-control-shadow-radius", `${radius}px`);
      element.style.setProperty("--zen-control-shadow-y", `${y}px`);
    });
    this._controlHoverMotion.set(control, hovered);
  }

  initThemePicker() {
    const themePicker = this.panel.querySelector(".zen-theme-picker-gradient");
    this._onDotMouseMove = this.onDotMouseMove.bind(this);
    this._onDotMouseUp = this.onDotMouseUp.bind(this);
    this._onDotMouseDown = this.onDotMouseDown.bind(this);
    this._onThemePickerClick = this.onThemePickerClick.bind(this);
    this._onColorPadBlur = () => {
      this.endColorPadDrag();
      this._controlHoverMotion?.reset(themePicker);
    };
    this._onColorPadHover = event => {
      const from = event.type === "mouseover" ? event.relatedTarget : event.target;
      const to = event.type === "mouseover" ? event.target : event.relatedTarget;
      const isKnob = node => !!node?.closest?.(".zen-theme-picker-dot") && themePicker.contains(node);
      if (isKnob(from) !== isKnob(to)) this.setControlHover(themePicker, isKnob(to));
    };
    themePicker.addEventListener("mouseover", this._onColorPadHover);
    themePicker.addEventListener("mouseout", this._onColorPadHover);
    document.addEventListener("mousemove", this._onDotMouseMove);
    document.addEventListener("mouseup", this._onDotMouseUp);
    themePicker.addEventListener("mousedown", this._onDotMouseDown);
    themePicker.addEventListener("click", this._onThemePickerClick);
    window.addEventListener("blur", this._onColorPadBlur);
  }

  uninitThemePicker() {
    this.endColorPadDrag();
    this.endIntensityDrag();
    this.endTextureDrag();
    this.endTextureRotation();
    this._controlHoverMotion?.clear();
    this._textureProgressMotion?.clear();
    this._textureProgressSpace = null;
    this._colorPadPositionMotion?.clear();
    const themePicker = this.panel.querySelector(".zen-theme-picker-gradient");
    document.removeEventListener("mousemove", this._onDotMouseMove);
    document.removeEventListener("mouseup", this._onDotMouseUp);
    themePicker.removeEventListener("mouseover", this._onColorPadHover);
    themePicker.removeEventListener("mouseout", this._onColorPadHover);
    this._onColorPadHover = null;
    themePicker.removeEventListener("mousedown", this._onDotMouseDown);
    themePicker.removeEventListener("click", this._onThemePickerClick);
    window.removeEventListener("blur", this._onColorPadBlur);
    this._onDotMouseMove = null;
    this._onDotMouseUp = null;
    this._onDotMouseDown = null;
    this._onThemePickerClick = null;
    this._onColorPadBlur = null;
  }

  /**
   * Converts an HSL color value to RGB. Conversion formula
   * adapted from https://en.wikipedia.org/wiki/HSL_color_space.
   * Assumes h, s, and l are contained in the set [0, 1] and
   * returns r, g, and b in the set [0, 255].
   *
   * @param   {number}  h       The hue
   * @param   {number}  s       The saturation
   * @param   {number}  l       The lightness
   * @returns  {Array}           The RGB representation
   */
  hslToRgb(h, s, l) {
    const { round } = Math;
    let r, g, b;

    if (s === 0) {
      r = g = b = l; // achromatic
    } else {
      const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
      const p = 2 * l - q;
      r = this.hueToRgb(p, q, h + 1 / 3);
      g = this.hueToRgb(p, q, h);
      b = this.hueToRgb(p, q, h - 1 / 3);
    }

    return [round(r * 255), round(g * 255), round(b * 255)];
  }

  rgbToHsl(r, g, b) {
    r /= 255;
    g /= 255;
    b /= 255;
    let max = Math.max(r, g, b);
    let min = Math.min(r, g, b);
    let d = max - min;
    let h;
    if (d === 0) {
      h = 0;
    } else if (max === r) {
      h = ((g - b) / d) % 6;
    } else if (max === g) {
      h = (b - r) / d + 2;
    } else if (max === b) {
      h = (r - g) / d + 4;
    }
    let l = (min + max) / 2;
    let s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
    return [h * 60, s, l];
  }

  hueToRgb(p, q, t) {
    if (t < 0) {
      t += 1;
    }
    if (t > 1) {
      t -= 1;
    }
    if (t < 1 / 6) {
      return p + (q - p) * 6 * t;
    }
    if (t < 1 / 2) {
      return q;
    }
    if (t < 2 / 3) {
      return p + (q - p) * (2 / 3 - t) * 6;
    }
    return p;
  }

  async initializeColorPad() {
    const generation = ++this.colorPadGeneration;
    const workspace = this.workspaceBeingEdited;
    // Arc's nil-primary initialization has a full .01...97 range, saturation
    // one, intensity .8 and no noise. Seed synchronously so the very first
    // background gesture uses P3 instead of falling through to legacy RGB.
    if (!workspace.theme.gradientColors.length) {
      this.colorPad = { range: [.01, .97], saturation: 1, workspace: workspace.uuid,
        texture: "grain", appearance: "automatic" };
      this.currentOpacity = .8;
      this.currentTexture = 0;
      this.useAlgo = "complementary";
      this.updateIntensityControl(.8, false);
      this.updateTextureControl(false);
      return;
    }
    const before = JSON.stringify(workspace.theme);
    const imported = await nativeSpaceColorPad(workspace);
    if (generation !== this.colorPadGeneration || this.updated ||
        !["open", "showing"].includes(this.panel.state) ||
        this.workspaceBeingEdited !== workspace || JSON.stringify(workspace.theme) !== before) {
      return;
    }
    const colors = workspace.theme.gradientColors;
    if (!colors.length || colors.length > nsZenThemePicker.MAX_DOTS ||
        colors.some(color => color.isCustom)) return;
    const originals = imported?.version === 1 && imported.colors?.length === colors.length
      ? imported.colors.map(color => colorPadP3(color.rgb, color.space)) : null;
    const p3 = originals ?? colors.map(color => colorPadP3(
      color.p3 ?? color.c.map(channel => channel / 255), color.p3 ? "display-p3" : "srgb"));
    if (p3.some(color => !color)) return;
    const primaryIndex = Math.max(0, colors.findIndex(color => color.isPrimary));
    const [, saturation, lightness] = colorPadHSL(p3[primaryIndex]);
    // Browser chrome appearance is separate from the color pad's range.
    // Imported Arc colors start from the automatic range around their lightness.
    const appearance = workspace.theme.colorPadAppearance ?? "automatic";
    this.colorPad = { range: colorPadRange(lightness, appearance),
      saturation: Math.max(.01, saturation), workspace: workspace.uuid,
      texture: workspace.theme.colorPadTexture ?? imported?.texture ?? "grain", appearance };
    if (originals && ["analogous", "complementary"].includes(imported.wheel)) {
      this.useAlgo = imported.wheel === "analogous"
        ? (colors.length === 2 ? "singleAnalogous" : "analogous")
        : (colors.length === 3 ? "splitComplementary" : "complementary");
    }
    const rect = window.windowUtils.getBoundsWithoutFlushing(
      this.panel.querySelector(".zen-theme-picker-gradient"));
    if (!(rect.width > 0 && rect.height > 0)) { this.colorPad = null; return; }
    this.dots.forEach((dot, i) => {
      const normalized = colorPadPosition(p3[i], this.colorPad.range);
      dot.position = { x: (normalized.x + 1) * rect.width / 2,
        y: (normalized.y + 1) * rect.height / 2 };
      dot.element.style.left = `${dot.position.x}px`;
      dot.element.style.top = `${dot.position.y}px`;
      dot.element.setAttribute("data-position", this.getJSONPos(dot.position.x, dot.position.y));
      this.paintColorPadDot(dot.element, p3[i]);
    });
    this.updateTextureControl(true);
  }

  colorPadAtPosition(x, y) {
    if (!this.colorPad) return null;
    const rect = window.windowUtils.getBoundsWithoutFlushing(
      this.panel.querySelector(".zen-theme-picker-gradient"));
    if (!(rect.width > 0 && rect.height > 0)) return null;
    return colorPadColor({ x: x / (rect.width / 2) - 1,
      y: y / (rect.height / 2) - 1 }, this.colorPad.saturation, this.colorPad.range);
  }

  paintColorPadDot(element, p3) {
    if (!p3) { element.removeAttribute("data-p3-color"); return; }
    element.setAttribute("data-p3-color", JSON.stringify(p3));
    element.style.setProperty("--zen-theme-picker-dot-color", `color(display-p3 ${p3.join(" ")})`);
  }

  calculateInitialPosition([r, g, b]) {
    // This function is called before the picker is even rendered, so we hard code the dimensions
    // important: If any sort of sizing is changed, make sure changes are reflected here
    const padding = 0;
    const rect = {
      width: 340 + padding * 2,
      height: 340 + padding * 2,
    };
    const centerX = rect.width / 2;
    const centerY = rect.height / 2;
    const radius = (rect.width - padding) / 2;
    const [hue, saturation] = this.rgbToHsl(r, g, b);
    const angle = (hue / 360) * 2 * Math.PI; // Convert to radians
    const normalizedSaturation = saturation / 100; // Convert to [0, 1]
    const x =
      centerX + radius * normalizedSaturation * Math.cos(angle) - padding;
    const y =
      centerY + radius * normalizedSaturation * Math.sin(angle) - padding;
    return { x, y };
  }

  getColorFromPosition(x, y, type = undefined) {
    const p3 = this.colorPadAtPosition(x, y);
    if (p3) return colorPadSRGB(p3).map(channel => Math.round(Math.max(0, Math.min(1, channel)) * 255));
    // Legacy preset mapping; the Arc color pad above uses hue and lightness.
    const gradient = this.panel.querySelector(".zen-theme-picker-gradient");
    const rect = window.windowUtils.getBoundsWithoutFlushing(gradient);
    const padding = 30; // each side
    const dotHalfSize = 29; // half the size of the dot. -11 for correct centering
    x += dotHalfSize;
    y += dotHalfSize;
    rect.width += padding * 2; // Adjust width and height for padding
    rect.height += padding * 2; // Adjust width and height for padding
    const centerX = rect.width / 2;
    const centerY = rect.height / 2;
    const radius = (rect.width - padding) / 2;
    const distance = Math.sqrt((x - centerX) ** 2 + (y - centerY) ** 2) - 0.2;
    let angle = Math.atan2(y - centerY, x - centerX);
    angle = (angle * 180) / Math.PI;
    if (angle < 0) {
      angle += 360;
    }
    const normalizedDistance = 1 - Math.min(distance / radius, 1);
    let hue = (angle / 360) * 360;
    let saturation = normalizedDistance * 100;
    if (type !== EXPLICIT_LIGHTNESS_TYPE) {
      saturation = 90 + (1 - normalizedDistance) * 10;
      // Set the current lightness to how far we are from the center of the circle
      // For example, moving the dot outside will have higher lightness, while moving it inside will have lower lightness
      this.#currentLightness = Math.round((1 - normalizedDistance) * 100);
    }
    let lightness = this.#currentLightness;
    if (type === EXPLICIT_BLACKWHITE_TYPE) {
      // We can only get grayscales from white to black
      saturation = 0;
      lightness = Math.round((1 - normalizedDistance) * 100);
    }
    const [r, g, b] = this.hslToRgb(
      hue / 360,
      saturation / 100,
      lightness / 100
    );
    return [
      Math.min(255, Math.max(0, r)),
      Math.min(255, Math.max(0, g)),
      Math.min(255, Math.max(0, b)),
    ];
  }

  getJSONPos(x, y) {
    // Preserve fractional positions. Rounding changes the hue relationship
    // on reopen, especially when the handles are close to the pad's center.
    return JSON.stringify({ x, y });
  }

  createDot(color, fromWorkspace = false) {
    const [r, g, b] = color.c;
    const dot = document.createElement("div");
    if (color.isPrimary) {
      dot.classList.add("primary");
    }
    if (color.isCustom) {
      if (!color.c) {
        return;
      }
      dot.classList.add("custom");
      dot.style.opacity = 0;
      dot.style.setProperty("--zen-theme-picker-dot-color", color.c);
    } else {
      const { x, y } =
        color.position || this.calculateInitialPosition([r, g, b]);
      const dotPad = this.panel.querySelector(".zen-theme-picker-gradient");

      dot.classList.add("zen-theme-picker-dot", "no-squircles");

      dot.style.left = `${x}px`;
      dot.style.top = `${y}px`;

      if (this.dots.length < 1) {
        dot.classList.add("primary");
      }

      dotPad.appendChild(dot);
      let id = this.dots.length;

      dot.style.setProperty(
        "--zen-theme-picker-dot-color",
        `rgb(${r}, ${g}, ${b})`
      );
      dot.setAttribute("data-position", this.getJSONPos(x, y));
      dot.setAttribute("data-type", color.type);
      if (color.p3) this.paintColorPadDot(dot, colorPadP3(color.p3, "display-p3"));

      this.dots.push({
        ID: id,
        element: dot,
        position: { x, y },
        type: color.type,
        lightness: color.lightness,
      });
    }
    if (!fromWorkspace) {
      this.updateCurrentWorkspace(true);
    }
  }

  addColorToCustomList(color) {
    const listItems = window.MozXULElement.parseXULToFragment(`
        <hbox class="zen-theme-picker-custom-list-item">
          <html:div class="zen-theme-picker-dot custom"></html:div>
          <label class="zen-theme-picker-custom-list-item-label"></label>
          <toolbarbutton class="zen-theme-picker-custom-list-item-remove toolbarbutton-1"></toolbarbutton>
        </hbox>
      `);
    listItems
      .querySelector(".zen-theme-picker-custom-list-item")
      .setAttribute("data-color", color);
    listItems
      .querySelector(".zen-theme-picker-dot")
      .style.setProperty("--zen-theme-picker-dot-color", color);
    listItems.querySelector(
      ".zen-theme-picker-custom-list-item-label"
    ).textContent = color;
    listItems
      .querySelector(".zen-theme-picker-custom-list-item-remove")
      .addEventListener("command", this.removeCustomColor.bind(this));

    this.customColorList.appendChild(listItems);
  }

  async addCustomColor() {
    let color = this.customColorInput.value;

    if (!color) {
      return;
    }

    let colorOpacity =
      document.getElementById("PanelUI-zen-gradient-generator-custom-opacity")
        ?.value ?? 1;
    // Convert the opacity into a hex value if it's not already
    if (colorOpacity < 1) {
      // e.g. if opacity is 1, we add to the color FF, if it's 0.5 we add 80, etc.
      const hexOpacity = Math.round(colorOpacity * 255)
        .toString(16)
        .padStart(2, "0")
        .toUpperCase();
      // If the color is in hex format
      if (color.startsWith("#")) {
        // If the color is already in hex format, we just append the opacity
        if (color.length === 7) {
          color += hexOpacity;
        }
      }
    }

    // Add '#' prefix if it's missing and the input appears to be a hex color
    if (!color.startsWith("#") && /^[0-9A-Fa-f]{3,6}$/.test(color)) {
      color = "#" + color;
    }

    // can be any color format, we just add it to the list as a dot, but hidden
    const dot = document.createElement("div");
    dot.classList.add("zen-theme-picker-dot", "hidden", "custom");
    dot.style.opacity = 0;
    dot.style.setProperty("--zen-theme-picker-dot-color", color);
    this.panel
      .querySelector("#PanelUI-zen-gradient-generator-custom-list")
      .prepend(dot);
    this.customColorInput.value = "";
    document.getElementById(
      "PanelUI-zen-gradient-generator-custom-opacity"
    ).value = 1;
    this.updateCurrentWorkspace();
  }

  handlePanelCommand(event) {
    const target = event.target.closest("toolbarbutton");
    if (!target) {
      return;
    }
    switch (target.id) {
      case "PanelUI-zen-gradient-generator-color-custom-add":
        this.addCustomColor();
        break;
    }
  }

  spawnDot(dotData, primary = false) {
    const dotPad = this.panel.querySelector(".zen-theme-picker-gradient");
    const relativePosition = {
      x: dotData.x,
      y: dotData.y,
    };

    const dot = document.createElement("div");
    dot.classList.add("zen-theme-picker-dot", "no-squircles");

    dot.style.left = `${dotData.x}px`;
    dot.style.top = `${dotData.y}px`;

    dotPad.appendChild(dot);

    let id = this.dots.length;

    if (primary) {
      id = 0;
      dot.classList.add("primary");

      const existingPrimaryDot = this.dots.find(d => d.ID === 0);
      if (existingPrimaryDot) {
        existingPrimaryDot.ID = this.dots.length;
        existingPrimaryDot.element.classList.remove("primary");
      }
    }

    const colorFromPos = this.getColorFromPosition(
      relativePosition.x,
      relativePosition.y,
      dotData.type
    );
    dot.style.setProperty(
      "--zen-theme-picker-dot-color",
      `rgb(${colorFromPos[0]}, ${colorFromPos[1]}, ${colorFromPos[2]})`
    );
    dot.setAttribute(
      "data-position",
      this.getJSONPos(relativePosition.x, relativePosition.y)
    );
    dot.setAttribute("data-type", dotData.type);
    this.paintColorPadDot(dot, this.colorPadAtPosition(relativePosition.x, relativePosition.y));

    this.dots.push({
      ID: id,
      element: dot,
      position: { x: relativePosition.x, y: relativePosition.y },
      lightness: this.#currentLightness,
      type: dotData.type,
    });
  }

  calculateCompliments(dots, action = "update", useHarmony = "") {
    const colorHarmonies = this.colorHarmonies;

    if (dots.length === 0) {
      return [];
    }

    // Removal callers have already removed the point. Only addition increases
    // the count here. Retain the current wheel family when crossing 1/2/3 points.
    const count = Math.min(
      nsZenThemePicker.MAX_DOTS,
      dots.length + (action === "add" ? 1 : 0)
    );
    const selected = colorHarmonies.find(
      h => h.type === (useHarmony || this.useAlgo)
    );
    // Imported/free-position colors remain independent until the user chooses
    // a harmony or changes the number of points.
    if (selected?.type === "floating" && action === "update") {
      return dots;
    }
    if (count <= 1) {
      if (selected) {
        this.useAlgo = selected.type;
      }
      return dots;
    }
    const analogous =
      selected?.type === "analogous" || selected?.type === "singleAnalogous";
    let type;
    if (analogous) {
      type = count === 2 ? "singleAnalogous" : "analogous";
    } else if (count === 2) {
      type = "complementary";
    } else {
      type = selected?.type === "triadic" ? "triadic" : "splitComplementary";
    }
    const harmonyAngles = colorHarmonies.find(h => h.type === type);
    this.useAlgo = harmonyAngles.type;

    function getAngleFromPosition(position, centerPosition) {
      let deltaX = position.x - centerPosition.x;
      let deltaY = position.y - centerPosition.y;
      let angle = Math.atan2(deltaY, deltaX) * (180 / Math.PI);
      return (angle + 360) % 360;
    }

    function getDistanceFromCenter(position, centerPosition) {
      const deltaX = position.x - centerPosition.x;
      const deltaY = position.y - centerPosition.y;
      return Math.sqrt(deltaX * deltaX + deltaY * deltaY);
    }

    const dotPad = this.panel.querySelector(".zen-theme-picker-gradient");
    const rect = window.windowUtils.getBoundsWithoutFlushing(dotPad);
    const padding = 0;

    const centerPosition = { x: rect.width / 2, y: rect.height / 2 };

    let primaryDot = dots.find(dot => dot.ID === 0);
    if (!primaryDot) {
      return [];
    }

    const baseAngle = getAngleFromPosition(primaryDot.position, centerPosition);
    let distance = getDistanceFromCenter(primaryDot.position, centerPosition);
    const radius = (rect.width - padding) / 2;
    if (distance > radius) {
      distance = radius;
    }
    const updatedDots = [
      {
        ID: 0,
        position: primaryDot.position,
        type: primaryDot.type,
      },
    ];

    harmonyAngles.angles.forEach((angleOffset, index) => {
      let newAngle = (baseAngle + angleOffset) % 360;
      let radian = (newAngle * Math.PI) / 180;

      let newPosition = {
        x: centerPosition.x + distance * Math.cos(radian),
        y: centerPosition.y + distance * Math.sin(radian),
      };

      updatedDots.push({
        ID: index + 1,
        position: newPosition,
        type: primaryDot.type,
      });
    });

    return updatedDots;
  }

  handleColorPositions(colorPositions, ignoreLegacy = false) {
    colorPositions.sort((a, b) => a.ID - b.ID);

    if (this.isLegacyVersion && !ignoreLegacy) {
      this.isLegacyVersion = false;
      Services.prefs.setIntPref("zen.theme.gradient-legacy-version", 1);
    }

    colorPositions.forEach(dotPosition => {
      const existingDot = this.dots.find(dot => dot.ID === dotPosition.ID);

      if (existingDot) {
        existingDot.type = dotPosition.type;
        existingDot.position = dotPosition.position;
        const colorFromPos = this.getColorFromPosition(
          dotPosition.position.x,
          dotPosition.position.y,
          dotPosition.type
        );
        existingDot.lightness = this.#currentLightness;
        existingDot.element.style.setProperty(
          "--zen-theme-picker-dot-color",
          `rgb(${colorFromPos[0]}, ${colorFromPos[1]}, ${colorFromPos[2]})`
        );
        existingDot.element.setAttribute(
          "data-position",
          this.getJSONPos(dotPosition.position.x, dotPosition.position.y)
        );
        existingDot.element.setAttribute("data-type", dotPosition.type);
        this.paintColorPadDot(existingDot.element, this.colorPadAtPosition(
          dotPosition.position.x, dotPosition.position.y));

        this._colorPadPositionMotion ??= new ColorPadPositionMotion(window, (element, [x, y]) => {
          element.style.left = `${x}px`;
          element.style.top = `${y}px`;
        });
        this._colorPadPositionMotion.set(existingDot.element,
          [dotPosition.position.x, dotPosition.position.y],
          [parseFloat(existingDot.element.style.left), parseFloat(existingDot.element.style.top)],
          !this.dragging && this.panel.state === "open");
      } else {
        this.spawnDot({
          type: dotPosition.type,
          ...dotPosition.position,
        });
      }
    });
  }

  onThemePickerClick(event) {
    if (this._rotating || event.button !== 0) {
      return;
    }
    if (event.target.closest("#PanelUI-zen-gradient-generator-scheme")) {
      return;
    }
    event.preventDefault();
    const target = event.target.closest("button") ?? event.target;
    if (target.id === "PanelUI-zen-gradient-generator-color-add") {
      if (this.dots.length >= nsZenThemePicker.MAX_DOTS) {
        return;
      }
      let colorPositions = this.calculateCompliments(
        this.dots,
        "add",
        this.useAlgo
      );

      this.handleColorPositions(colorPositions);
      this.updateCurrentWorkspace();
      return;
    } else if (target.id === "PanelUI-zen-gradient-generator-color-remove") {
      this.dots.sort((a, b) => a.ID - b.ID);
      if (this.dots.length === 0) {
        return;
      }

      const lastDot = this.dots.pop();
      this._colorPadPositionMotion?.remove(lastDot.element);
      lastDot.element.remove();

      this.dots.forEach((dot, index) => {
        dot.ID = index;
        if (index === 0) {
          dot.element.classList.add("primary");
        } else {
          dot.element.classList.remove("primary");
        }
      });

      let colorPositions = this.calculateCompliments(this.dots, "remove");
      this.handleColorPositions(colorPositions);
      this.updateCurrentWorkspace();
      return;
    } else if (
      target.id === "PanelUI-zen-gradient-generator-color-toggle-algo"
    ) {
      const applicableHarmonies = this.colorHarmonies.filter(
        harmony => harmony.angles.length + 1 === this.dots.length
      );

      let currentIndex = applicableHarmonies.findIndex(
        harmony => harmony.type === this.useAlgo
      );

      const nextIndex =
        currentIndex === -1
          ? 0
          : (currentIndex + 1) % applicableHarmonies.length;
      this.useAlgo = applicableHarmonies[nextIndex].type;

      let colorPositions = this.calculateCompliments(
        this.dots,
        "update",
        this.useAlgo
      );
      this.handleColorPositions(colorPositions);
      this.updateCurrentWorkspace();
      return;
    }

    // The pad's zero-distance drag handles both clicks and movement. Do not
    // apply the subsequent click again or exchange the primary/secondary IDs.
  }

  onDotMouseDown(event) {
    if (event.button !== 0 || this._rotating ||
        event.target.closest("button, #PanelUI-zen-gradient-generator-scheme")) {
      return;
    }
    const pad = this.panel.querySelector(".zen-theme-picker-gradient");
    const rect = window.windowUtils.getBoundsWithoutFlushing(pad);
    if (!(rect.width > 0 && rect.height > 0)) {
      return;
    }
    event.preventDefault();
    this.endColorPadDrag();
    this._colorPadPositionMotion?.clear(true);
    const grabbed = this.dots.find(dot => dot.element === event.target);
    // Arc's per-knob gesture retains its original center plus pointer
    // translation. Every knob sends the same primary-color action; grabbing a
    // secondary therefore adopts that color without swapping model identities.
    this.dragStartDotPosition = grabbed ? { ...grabbed.position } : {
      x: event.clientX - rect.left, y: event.clientY - rect.top,
    };
    this.dragStartPosition = { x: event.clientX, y: event.clientY };
    let primary = this.dots.find(dot => dot.ID === 0);
    if (!primary) {
      this.spawnDot(this.dragStartDotPosition, true);
      primary = this.dots.find(dot => dot.ID === 0);
    }
    for (const dot of this.dots) {
      for (const animation of dot.element.getAnimations()) {
        animation.cancel();
      }
    }
    this.dragging = true;
    this.draggedDot = primary.element;
    this.draggedDot.classList.add("dragging");
    pad.classList.add("dragging");
    this.onDotMouseMove(event);
  }

  onDotMouseUp(event) {
    if (event.button === 0 && this.dragging) {
      event.preventDefault();
      event.stopPropagation();
      this.endColorPadDrag();
    }
  }

  endColorPadDrag() {
    this.dragging = false;
    this.draggedDot?.classList.remove("dragging");
    this.panel.querySelector(".zen-theme-picker-gradient")?.classList.remove("dragging");
    this.draggedDot = null;
    this.dragStartPosition = null;
    this.dragStartDotPosition = null;
  }

  onDotMouseMove(event) {
    if (this.dragging) {
      if (event.buttons === 0) {
        this.endColorPadDrag();
        return;
      }
      event.preventDefault();
      const rect = window.windowUtils.getBoundsWithoutFlushing(
        this.panel.querySelector(".zen-theme-picker-gradient")
      );
      const centerX = rect.width / 2;
      const centerY = rect.height / 2;
      const radius = Math.min(centerX, centerY) * (this.colorPad ? .99 : 1);
      let pixelX = this.dragStartDotPosition.x + event.clientX - this.dragStartPosition.x;
      let pixelY = this.dragStartDotPosition.y + event.clientY - this.dragStartPosition.y;
      const distance = Math.sqrt(
        (pixelX - centerX) ** 2 + (pixelY - centerY) ** 2
      );
      if (distance > radius) {
        const angle = Math.atan2(pixelY - centerY, pixelX - centerX);
        pixelX = centerX + Math.cos(angle) * radius;
        pixelY = centerY + Math.sin(angle) * radius;
      }

      // set the location of the dot in pixels
      const relativeX = pixelX;
      const relativeY = pixelY;

      const draggedDot = this.dots.find(dot => dot.element === this.draggedDot);
      draggedDot.element.style.left = `${relativeX}px`;
      draggedDot.element.style.top = `${relativeY}px`;
      draggedDot.position = {
        x: relativeX,
        y: relativeY,
      };
      let colorPositions = this.calculateCompliments(
        this.dots,
        "update",
        this.useAlgo
      );
      this.handleColorPositions(colorPositions);

      this.updateCurrentWorkspace();
    }
  }

  themedColors(colors) {
    // For non-Mica themes, we return the colors as they are
    return [...colors];
  }

  initIntensityInput() {
    const wrapper = document.getElementById("PanelUI-zen-gradient-opacity-wrapper");
    const input = document.getElementById("PanelUI-zen-gradient-generator-opacity");
    input.addEventListener("input", event => this.onOpacityChange(event));
    input.addEventListener("keydown", event => {
      if (input.disabled || event.altKey || event.ctrlKey || event.metaKey) return;
      // step="any" preserves continuous pointer values, but Gecko's native
      // arrow default is one whole unit. Supply percentage-sized keyboard
      // steps instead of jumping across this normalized 0..1 range.
      const delta = { ArrowLeft: -.01, ArrowDown: -.01, ArrowRight: .01,
        ArrowUp: .01, PageDown: -.1, PageUp: .1 }[event.key];
      const value = event.key === "Home" ? 0 : event.key === "End" ? 1 :
        delta === undefined ? null : Number(input.value) + delta;
      if (value === null) return;
      event.preventDefault();
      event.stopPropagation();
      input.value = String(Math.max(0, Math.min(1, value)));
      this.onOpacityChange({ target: input });
    });
    wrapper.addEventListener("mousedown", event => {
      if (event.button !== 0 || input.disabled) return;
      event.preventDefault();
      event.stopPropagation();
      input.focus({ preventScroll: true });
      this.endIntensityDrag();
      wrapper.setAttribute("dragging", "true");
      this.setControlHover(document.getElementById("PanelUI-zen-gradient-intensity-thumb"), true);
      const move = event => {
        event.preventDefault();
        const rect = window.windowUtils.getBoundsWithoutFlushing(wrapper);
        const value = intensitySliderValueAt(event.clientX - rect.x, rect.width);
        if (value !== null && Math.abs(value - Number(input.value)) >= .001) {
          input.value = String(value);
          this.onOpacityChange({ target: input });
        }
      };
      const end = () => this.endIntensityDrag();
      this._intensityDrag = { move, end, wrapper };
      document.addEventListener("mousemove", move);
      document.addEventListener("mouseup", end);
      window.addEventListener("blur", end);
      move(event);
    });
    wrapper.addEventListener("mousemove", event => {
      if (this._intensityDrag || input.disabled) return;
      const rect = window.windowUtils.getBoundsWithoutFlushing(wrapper);
      const x = event.clientX - rect.x, center = Number(input.value) * rect.width;
      const hovered = x >= Math.max(-12, center - 12) &&
        x <= Math.min(rect.width + 12, center + 12);
      wrapper.toggleAttribute("thumb-hovered", hovered);
      this.setControlHover(document.getElementById("PanelUI-zen-gradient-intensity-thumb"), hovered);
    });
    wrapper.addEventListener("mouseleave", () => {
      wrapper.removeAttribute("thumb-hovered");
      this.setControlHover(document.getElementById("PanelUI-zen-gradient-intensity-thumb"), false);
    });
  }

  endIntensityDrag() {
    const drag = this._intensityDrag;
    if (!drag) return;
    document.removeEventListener("mousemove", drag.move);
    document.removeEventListener("mouseup", drag.end);
    window.removeEventListener("blur", drag.end);
    drag.wrapper.removeAttribute("dragging");
    drag.wrapper.removeAttribute("thumb-hovered");
    this._intensityDrag = null;
    this.setControlHover(document.getElementById("PanelUI-zen-gradient-intensity-thumb"), false);
  }

  updateIntensityControl(opacity, enabled) {
    const input = document.getElementById("PanelUI-zen-gradient-generator-opacity");
    const wrapper = document.getElementById("PanelUI-zen-gradient-opacity-wrapper");
    const normalized = (opacity - lazy.MIN_OPACITY) / (lazy.MAX_OPACITY - lazy.MIN_OPACITY);
    const value = Number.isFinite(normalized) ? Math.max(0, Math.min(1, normalized)) : 0;
    input.value = String(value);
    input.disabled = !enabled;
    input.setAttribute("aria-valuetext", `${Math.round(value * 100)}%`);
    wrapper.toggleAttribute("disabled", !enabled);
    if (!enabled) this._controlHoverMotion?.reset(document.getElementById("PanelUI-zen-gradient-intensity-thumb"));
    // Background updates and appearance changes can refresh controls without
    // changing intensity. Avoid rebuilding the sampled paths in that case.
    if (this._intensityRenderedValue === value) return;
    this._intensityRenderedValue = value;
    const geometry = intensitySliderGeometry(value);
    for (const path of wrapper.querySelectorAll("path")) path.setAttribute("d", geometry.path);
    wrapper.querySelector("clipPath rect").setAttribute("width", geometry.progressWidth);
    const thumb = document.getElementById("PanelUI-zen-gradient-intensity-thumb");
    thumb.style.left = `${geometry.thumbX}px`;
    thumb.style.width = `${geometry.thumbWidth}px`;
    thumb.style.height = `${geometry.thumbHeight}px`;
  }

  onOpacityChange(event) {
    const value = Number(event.target.value);
    if (!Number.isFinite(value)) return;
    this.currentOpacity = lazy.MIN_OPACITY + Math.max(0, Math.min(1, value)) *
      (lazy.MAX_OPACITY - lazy.MIN_OPACITY);
    this.updateCurrentWorkspace();
  }

  getToolbarModifiedBaseRaw() {
    const opacity = this.#allowTransparencyOnSidebar ? 0.6 : 1;
    return this.isDarkMode ? [23, 23, 26, opacity] : [240, 240, 244, opacity];
  }

  getToolbarModifiedBase() {
    const baseColor = this.getToolbarModifiedBaseRaw();
    return `rgba(${baseColor[0]}, ${baseColor[1]}, ${baseColor[2]}, ${baseColor[3]})`;
  }

  #mediaQuery(query) {
    let list = this.#mediaQueries.get(query);
    if (!list) {
      list = window.matchMedia(query);
      this.#mediaQueries.set(query, list);
    }
    return list;
  }

  get isMica() {
    return this.#mediaQuery("(-moz-windows-mica)").matches;
  }

  get canBeTransparent() {
    return (
      this.isMica ||
      this.#mediaQuery(
        '(-moz-platform: macos) or ((-moz-platform: linux) and -moz-pref("zen.widget.linux.transparency"))'
      ).matches
    );
  }

  blendWithWhiteOverlay(baseColor, opacity) {
    let colorToBlend;
    let colorToBlendOpacity;
    if (this.isMica) {
      colorToBlend = this.isDarkMode ? [0, 0, 0] : [255, 255, 255];
      colorToBlendOpacity = 0.3;
    } else if (AppConstants.platform === "macosx") {
      colorToBlend = [255, 255, 255];
      colorToBlendOpacity = 0.6;
    }
    if (colorToBlend) {
      const blendedAlpha = Math.min(
        1,
        opacity +
          lazy.MIN_OPACITY +
          colorToBlendOpacity * (1 - (opacity + lazy.MIN_OPACITY))
      );
      baseColor = this.blendColors(baseColor, colorToBlend, blendedAlpha * 100);
      if (!this.canBeTransparent) {
        opacity += colorToBlendOpacity * (1 - opacity);
      }
    }
    return `rgba(${baseColor[0]}, ${baseColor[1]}, ${baseColor[2]}, ${opacity})`;
  }

  #getSingleRGBColor(color, forToolbar = false, opacity = this.currentOpacity) {
    if (color.isCustom) {
      return color.c;
    }
    if (
      (forToolbar && !this.#allowTransparencyOnSidebar) ||
      (!forToolbar && !this.canBeTransparent)
    ) {
      color = this.blendColors(
        color.c,
        this.getToolbarModifiedBaseRaw().slice(0, 3),
        this.canBeTransparent ? 90 : opacity * 100
      );
      opacity = 1; // Toolbar colors should always be fully opaque
    } else {
      color = color.c;
    }
    if (this.isLegacyVersion && this.isDarkMode) {
      // In legacy version, we blend with white overlay or black overlay based on if we are in dark mode
      color = this.blendColors(color, [0, 0, 0], 30);
    }
    return this.blendWithWhiteOverlay(color, opacity);
  }

  luminance([r, g, b]) {
    // These magic numbers are extracted from the wikipedia article on relative luminance
    // https://en.wikipedia.org/wiki/Relative_luminance
    var a = [r, g, b].map(v => {
      v /= 255;
      return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    });
    return a[0] * 0.2126 + a[1] * 0.7152 + a[2] * 0.0722;
  }

  contrastRatio(rgb1, rgb2) {
    const lum1 = this.luminance(rgb1);
    const lum2 = this.luminance(rgb2);
    const brightest = Math.max(lum1, lum2);
    const darkest = Math.min(lum1, lum2);
    return (brightest + 0.05) / (darkest + 0.05);
  }

  blendColors(rgb1, rgb2, percentage) {
    const p = percentage / 100;
    return [
      Math.round(rgb1[0] * p + rgb2[0] * (1 - p)),
      Math.round(rgb1[1] * p + rgb2[1] * (1 - p)),
      Math.round(rgb1[2] * p + rgb2[2] * (1 - p)),
    ];
  }

  getGradient(colors, forToolbar = false, opacity = this.currentOpacity) {
    const themedColors = this.themedColors(colors);

    const rotation = -30; // TODO: Detect rotation based on the accent color
    if (themedColors.length === 0) {
      const getBrowserBg = () => {
        if (this.canBeTransparent) {
          return this.isDarkMode ? "rgba(0, 0, 0, 0.4)" : "transparent";
        }
        return this.isDarkMode ? "#131313" : "#e9e9e9";
      };
      return forToolbar ? this.getToolbarModifiedBase() : getBrowserBg();
    } else if (themedColors.length === 1) {
      return this.#getSingleRGBColor(themedColors[0], forToolbar, opacity);
    }
    // If there are custom colors, we just return a linear gradient with all colors
    if (themedColors.find(color => color.isCustom)) {
      // Just return a linear gradient with all colors
      const gradientColors = themedColors.map(color =>
        this.#getSingleRGBColor(color, forToolbar, opacity)
      );
      // Divide all colors evenly in the gradient
      const colorStops = gradientColors
        .map((color, index) => {
          const position = (index / (gradientColors.length - 1)) * 100;
          return `${color} ${position}%`;
        })
        .join(", ");
      return `linear-gradient(${rotation}deg, ${colorStops})`;
    }
    if (themedColors.length === 2) {
      if (!forToolbar) {
        return [
          `linear-gradient(${rotation}deg, ${this.#getSingleRGBColor(themedColors[1], forToolbar, opacity)} 30%, transparent 120%)`,
          `linear-gradient(${rotation + 180}deg, ${this.#getSingleRGBColor(themedColors[0], forToolbar, opacity)} 30%, transparent 120%)`,
        ]
          .reverse()
          .join(", ");
      }
      return `linear-gradient(${rotation}deg, ${this.#getSingleRGBColor(themedColors[1], forToolbar, opacity)} 0%, ${this.#getSingleRGBColor(themedColors[0], forToolbar, opacity)} 100%)`;
    } else if (themedColors.length === 3) {
      let color1 = this.#getSingleRGBColor(themedColors[2], forToolbar, opacity);
      let color2 = this.#getSingleRGBColor(themedColors[0], forToolbar, opacity);
      let color3 = this.#getSingleRGBColor(themedColors[1], forToolbar, opacity);
      return [
        `linear-gradient(-5deg, ${color1} 10%, transparent 80%)`,
        `radial-gradient(circle at 95% 0%, ${color3} 0%, transparent 75%)`,
        `radial-gradient(circle at 0% 0%, ${color2} 10%, transparent 70%)`,
      ].join(", ");
    }
    // We shouldn't really reach here but just in case, we return an empty array
    return [];
  }

  shouldBeDarkMode(accentColor, opacity = this.currentOpacity) {
    if (Services.prefs.getBoolPref("zen.theme.use-system-colors")) {
      return this.isDarkMode;
    }

    if (!this.canBeTransparent) {
      const toolbarBg = this.getToolbarModifiedBaseRaw();
      accentColor = this.blendColors(
        toolbarBg.slice(0, 3),
        accentColor,
        (1 - opacity) * 100
      );
    }

    const bg = accentColor;

    // Get text colors (with alpha)
    let darkText = this.getToolbarColor(true); // e.g. [r, g, b, a]
    let lightText = this.getToolbarColor(false); // e.g. [r, g, b, a]

    if (this.canBeTransparent) {
      lightText[3] -= parseFloat(this.darkModeBias); // Reduce alpha for light text
    }

    // Composite text color over background
    darkText = this.blendColors(
      bg,
      darkText.slice(0, 3),
      (1 - darkText[3]) * 100
    );
    lightText = this.blendColors(
      bg,
      lightText.slice(0, 3),
      (1 - lightText[3]) * 100
    );

    const darkContrast = this.contrastRatio(bg, darkText);
    const lightContrast = this.contrastRatio(bg, lightText);

    return darkContrast > lightContrast;
  }

  static getTheme(colors = [], opacity = 0.5, texture = 0) {
    return {
      type: "gradient",
      gradientColors: colors ? colors.filter(color => color) : [], // remove undefined
      opacity,
      texture,
    };
  }

  updateNoise(texture) {
    if (texture === this.#lastNoiseTexture) {
      return;
    }
    this.#lastNoiseTexture = texture;
    [lazy.browserBackgroundElement, lazy.toolbarBackgroundElement].forEach(
      element => {
        element.style.setProperty("--zen-grainy-background-opacity", texture);
        element.setAttribute(
          "zen-show-grainy-background",
          texture > 0 ? "true" : "false"
        );
      }
    );
  }

  hexToRgb(hex) {
    if (hex.startsWith("#")) {
      hex = hex.substring(1);
    }
    if (hex.length === 3) {
      hex = hex
        .split("")
        .map(char => char + char)
        .join("");
    }
    return [
      parseInt(hex.substring(0, 2), 16),
      parseInt(hex.substring(2, 4), 16),
      parseInt(hex.substring(4, 6), 16),
    ];
  }

  /**
   * Get the primary color from a list of colors.
   *
   * @param {Array<number>} accentColor The accent color as an array of RGB values.
   * @param {boolean} isDarkMode Whether the current theme is in dark mode.
   * @returns {string} The primary color in hex format.
   */
  getAccentColorForUI(accentColor, isDarkMode) {
    let [r, g, b] = accentColor;
    if (isDarkMode) {
      return `rgb(${r}, ${g}, ${b})`;
    }
    // gh-15142: Special case for grayscale colors
    if (r == g && g == b) {
      return `rgb(${r}, ${g}, ${b})`;
    }
    const [h, s, l] = this.rgbToHsl(...accentColor);
    const saturation = Math.min(1, s + 0.3);
    const targetLightness = this.isDarkMode ? 0.62 : 0.42;
    const lightness = l * 0.4 + targetLightness * 0.6;
    [r, g, b] = this.hslToRgb(h / 360, saturation, lightness);
    return `rgb(${r}, ${g}, ${b})`;
  }

  getMostDominantColor(allColors) {
    const color = this.getPrimaryColor(allColors);
    if (typeof color === "string") {
      // We found a custom color, we should rather return the native accent color
      return this.getNativeAccentColor();
    }
    return color;
  }

  getToolbarColor(isDarkMode = false, accentColor = undefined) {
    const opacity = 0.9;
    if (accentColor) {
      // Arc's sidebar text: an opaque near-white tint on dark Spaces and a
      // deep shade of the accent at 86% on light Spaces (measured on Arc).
      return this.arcTextColor(accentColor, isDarkMode).concat(
        isDarkMode ? 1 : 0.86
      );
    }
    return isDarkMode ? [255, 255, 255, opacity] : [0, 0, 0, opacity]; // Default toolbar
  }

  // Arc derives sidebar text from the Space's accent in OKLCH: a deep shade
  // of the accent hue on light Spaces (L 0.21) and a near-white tint on dark
  // Spaces (L 0.88). Lightness and chroma ratios were fitted to pixels from
  // Arc in all five of the user's Spaces.
  arcTextColor(accentColor, isDarkMode) {
    const toLinear = (c) => {
      c /= 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    };
    const fromLinear = (c) =>
      c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055;
    const [r, g, b] = accentColor.slice(0, 3).map(toLinear);
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
    const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
    const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
    const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
    const chroma = Math.hypot(A, B);
    const hue = Math.atan2(B, A);
    const L = isDarkMode ? 0.88 : 0.21;
    let C = chroma * (isDarkMode ? 0.31 : 0.36);
    // Reduce chroma until the colour fits in sRGB (keeps hue and lightness).
    for (let i = 0; i < 24; i++) {
      const a = C * Math.cos(hue);
      const bb = C * Math.sin(hue);
      const l3 = (L + 0.3963377774 * a + 0.2158037573 * bb) ** 3;
      const m3 = (L - 0.1055613458 * a - 0.0638541728 * bb) ** 3;
      const s3 = (L - 0.0894841775 * a - 1.291485548 * bb) ** 3;
      const rgb = [
        4.0767416621 * l3 - 3.3077115913 * m3 + 0.2309699292 * s3,
        -1.2684380046 * l3 + 2.6097574011 * m3 - 0.3413193965 * s3,
        -0.0041960863 * l3 - 0.7034186147 * m3 + 1.707614701 * s3,
      ];
      if (rgb.every((v) => v >= -0.0005 && v <= 1.0005) || i === 23) {
        return rgb.map((v) =>
          Math.round(Math.min(1, Math.max(0, fromLinear(Math.min(1, Math.max(0, v))))) * 255)
        );
      }
      C *= 0.85;
    }
    return [0, 0, 0];
  }

  get browserBackgroundElement() {
    return lazy.browserBackgroundElement;
  }

  get toolbarBackgroundElement() {
    return lazy.toolbarBackgroundElement;
  }

  controlsNeedSync() {
    if (this.#editingWorkspaceId) {
      return true;
    }
    const panel = this.panel;
    return !!panel && (panel.state === "open" || panel.state === "showing");
  }

  applyIfChanged(element, property, value, key) {
    // A Space swipe paints these properties directly while its spring runs.
    // The last settled theme can therefore match the cache while the element
    // still holds the neighboring Space's gradient. Check the inline value
    // before skipping restoration; this does not require a style/layout flush.
    if (this.#appliedTheme[key] === value &&
        element.style.getPropertyValue(property) === value) {
      return false;
    }
    this.#appliedTheme[key] = value;
    element.style.setProperty(property, value);
    return true;
  }

  syncColorSettings(theme) {
    this.currentOpacity = theme.opacity ?? 0.5;
    this.currentTexture = theme.texture ?? 0;
    this.useAlgo = theme.gradientColors[0]?.algorithm ?? "";
    this.#currentLightness = theme.gradientColors[0]?.lightness ?? 50;
  }

  onWorkspaceChange(workspace, skipUpdate = false, theme = null, syncControls = true) {
    const uuid = workspace.uuid;
    // Use theme from workspace object or passed theme
    let workspaceTheme = theme || workspace.theme;

    /* eslint-disable complexity */
    this.forEachWindowSync(browser => {
      if (!browser.gZenThemePicker?.promiseInitialized) {
        return;
      }

      if (browser.closing) {
        return;
      }

      if (theme === null) {
        browser.gZenThemePicker.invalidateGradientCache(uuid);
      }

      // Only rebuild for the workspace the window shows, or the one its
      // picker is editing without showing it.
      const windowWorkspace = browser.gZenWorkspaces.getActiveWorkspace();
      const appliesToWindow = windowWorkspace.uuid === uuid;
      if (
        !appliesToWindow &&
        browser.gZenThemePicker.editingWorkspaceId !== uuid
      ) {
        return;
      }
      const updateControls = syncControls && browser.gZenThemePicker.controlsNeedSync();

      // get the theme from the window
      workspaceTheme = this.fixTheme(
        theme || (appliesToWindow ? windowWorkspace : workspace).theme
      );
      const docElement = browser.document.documentElement;

      if (!skipUpdate && updateControls) {
        browser.gZenThemePicker._colorPadPositionMotion?.clear();
        browser.gZenThemePicker._controlHoverMotion?.reset(
          browser.gZenThemePicker.panel.querySelector(".zen-theme-picker-gradient"));
        for (const dot of browser.gZenThemePicker.panel.querySelectorAll(
          ".zen-theme-picker-dot"
        )) {
          dot.remove();
        }
      }

      if (theme && appliesToWindow) {
        const workspaceElement = browser.gZenWorkspaces.workspaceElement(
          windowWorkspace.uuid
        );
        if (workspaceElement) {
          workspaceElement.clearThemeStyles();
        }
      }

      if (!skipUpdate && appliesToWindow) {
        let backgroundElement =
          browser.gZenThemePicker.browserBackgroundElement;
        let toolbarElement = browser.gZenThemePicker.toolbarBackgroundElement;
        backgroundElement.style.setProperty(
          "--zen-main-browser-background-old",
          backgroundElement.style.getPropertyValue(
            "--zen-main-browser-background"
          )
        );
        toolbarElement.style.setProperty(
          "--zen-main-browser-background-toolbar-old",
          toolbarElement.style.getPropertyValue(
            "--zen-main-browser-background-toolbar"
          )
        );
        [backgroundElement, toolbarElement].forEach(element => {
          element.style.setProperty(
            "--zen-background-opacity",
            browser.gZenThemePicker.previousBackgroundOpacity ?? 1
          );
        });
        if (browser.gZenThemePicker.previousBackgroundResolve) {
          browser.gZenThemePicker.previousBackgroundResolve();
        }
        delete browser.gZenThemePicker.previousBackgroundOpacity;
      }

      if (updateControls) {
        browser.gZenThemePicker.resetCustomColorList();
      }

      const opacity = workspaceTheme.opacity ?? 0.5;
      if (updateControls) {
        browser.gZenThemePicker.syncColorSettings(workspaceTheme);
      }

      let dominantColor = this.getMostDominantColor(
        workspaceTheme.gradientColors
      );
      const isDefaultTheme = !dominantColor;
      if (isDefaultTheme) {
        dominantColor = this.getNativeAccentColor();
      }

      if (updateControls) {
        browser.gZenThemePicker.updateIntensityControl(
          browser.gZenThemePicker.currentOpacity, !isDefaultTheme);
      }

      if (updateControls) {
        for (const button of browser.document.querySelectorAll(
          "#PanelUI-zen-gradient-generator-color-actions button"
        )) {
          // disable if there are no buttons
          button.disabled =
            workspaceTheme.gradientColors.length === 0 ||
            (button.id === "PanelUI-zen-gradient-generator-color-add"
              ? workspaceTheme.gradientColors.length >= nsZenThemePicker.MAX_DOTS
              : false) ||
            (button.id === "PanelUI-zen-gradient-generator-color-toggle-algo"
              ? workspaceTheme.gradientColors.length < 2
              : false);
        }
        const clickToAdd = browser.document.getElementById(
          "PanelUI-zen-gradient-generator-color-click-to-add"
        );
        if (workspaceTheme.gradientColors.length) {
          clickToAdd.setAttribute("hidden", "true");
        } else {
          clickToAdd.removeAttribute("hidden");
        }

        browser.gZenThemePicker.updateTextureControl(!isDefaultTheme);
      }

      const gradient = browser.gZenThemePicker.getGradient(
        workspaceTheme.gradientColors, false, opacity
      );
      const gradientToolbar = browser.gZenThemePicker.getGradient(
        workspaceTheme.gradientColors,
        true, opacity
      );
      if (appliesToWindow) {
        browser.gZenThemePicker.updateNoise(workspaceTheme.texture);
      }

      if (updateControls) {
        browser.gZenThemePicker.customColorList.innerHTML = "";
        for (const dot of workspaceTheme.gradientColors) {
          if (dot.isCustom) {
            browser.gZenThemePicker.addColorToCustomList(dot.c);
          }
        }
      }

      if (appliesToWindow) {
        const picker = browser.gZenThemePicker;
        picker.applyIfChanged(
          picker.toolbarBackgroundElement,
          "--zen-main-browser-background-toolbar",
          gradientToolbar,
          "toolbar"
        );
        picker.applyIfChanged(
          picker.browserBackgroundElement,
          "--zen-main-browser-background",
          gradient,
          "background"
        );
        const isDarkModeWindow = browser.gZenThemePicker.isDarkMode;
        // Root attributes restyle the whole window when they change; write
        // them only when the value does (Space switches often keep it).
        if (isDefaultTheme) {
          if (docElement.getAttribute("zen-default-theme") !== "true") {
            docElement.setAttribute("zen-default-theme", "true");
          }
        } else {
          docElement.removeAttribute("zen-default-theme");
        }
        if (dominantColor) {
          // Should be set to `this.isLegacyVersion` but for some reason it is set to undefined if we open a private window,
          // so instead get the pref value directly.
          browser.gZenThemePicker.isLegacyVersion =
            Services.prefs.getIntPref(
              "zen.theme.gradient-legacy-version",
              1
            ) === 0;

          let isDarkMode = isDarkModeWindow;
          if (!isDefaultTheme && !this.isLegacyVersion) {
            // Check for the primary color
            isDarkMode =
              browser.gZenThemePicker.shouldBeDarkMode(dominantColor, opacity);
            if (docElement.getAttribute("zen-should-be-dark-mode") !== String(isDarkMode)) {
              docElement.setAttribute("zen-should-be-dark-mode", isDarkMode);
            }
            browser.gZenThemePicker.panel.removeAttribute(
              "invalidate-controls"
            );
          } else {
            docElement.removeAttribute("zen-should-be-dark-mode");
            if (!this.isLegacyVersion) {
              browser.gZenThemePicker.panel.setAttribute(
                "invalidate-controls",
                "true"
              );
            }
          }

          const primaryColor = this.getAccentColorForUI(
            dominantColor,
            isDarkMode
          );
          // Set `--toolbox-textcolor` to have a contrast with the primary color
          const textColor = this.getToolbarColor(isDarkMode, dominantColor);
          const toolbox = `rgba(${textColor[0]}, ${textColor[1]}, ${textColor[2]}, ${textColor[3]})`;
          const scheme = isDarkMode ? "dark" : "light";
          picker.applyIfChanged(
            docElement,
            "--zen-primary-color",
            primaryColor,
            "primary"
          );
          picker.applyIfChanged(
            docElement,
            "--toolbox-textcolor",
            toolbox,
            "toolbox"
          );
          picker.applyIfChanged(
            docElement,
            "--toolbar-color-scheme",
            scheme,
            "scheme"
          );
        }
      }

      if (!skipUpdate && updateControls) {
        // Keep the array owned by the window whose picker is being updated.
        browser.gZenThemePicker.dots.length = 0;
        browser.gZenThemePicker.recalculateDots(workspaceTheme.gradientColors);
      }
    });

    // Notify observers that gradient updated
    // note: We just notify if we are not skipping the update,
    //   because otherwise, it can get pretty laggy if we notify on every change
    //   when the user is dragging a dot.
    // TODO(cheff): We should probably find a better way to handle this
    if (!skipUpdate) {
      Services.obs.notifyObservers(null, "zen-space-gradient-update");
    }
  }

  fixTheme(theme) {
    // add a primary color if there isn't one
    if (
      !theme.gradientColors.find(color => color.isPrimary) &&
      theme.gradientColors.length
    ) {
      theme.gradientColors[0].isPrimary = true;
    }
    return theme;
  }

  #initNativeAccentColorInvalidation() {
    const invalidate = () => {
      this.#nativeAccentColorCache = null;
    };
    Services.obs.addObserver(invalidate, "look-and-feel-changed");
    Services.prefs.addObserver("zen.theme.accent-color", invalidate);
    window.addEventListener(
      "unload",
      () => {
        Services.obs.removeObserver(invalidate, "look-and-feel-changed");
        Services.prefs.removeObserver("zen.theme.accent-color", invalidate);
      },
      { once: true }
    );
  }

  /**
   * Resolves the raw `AccentColor` system color for this document.
   */
  #resolveSystemAccentColor() {
    const rgba = InspectorUtils.colorToRGBA("AccentColor", document);
    if (!rgba) {
      return [0, 0, 0];
    }
    return [rgba.r, rgba.g, rgba.b];
  }

  getNativeAccentColor() {
    let rgb = this.#nativeAccentColorCache;
    if (!rgb) {
      const accentColor = Services.prefs.getStringPref(
        "zen.theme.accent-color"
      );
      if (accentColor === "AccentColor") {
        rgb = this.blendColors(
          this.#resolveSystemAccentColor(),
          this.getToolbarModifiedBaseRaw().slice(0, 3),
          this.isDarkMode ? 80 : 50
        );
      } else {
        rgb = this.hexToRgb(accentColor);
      }
      this.#nativeAccentColorCache = rgb;
    }
    if (this.isDarkMode) {
      // If the theme is dark, we want to use a lighter color
      return this.blendColors(rgb, [0, 0, 0], 40);
    }
    return [...rgb];
  }

  resetCustomColorList() {
    this.customColorList.innerHTML = "";
  }

  removeCustomColor(event) {
    const target = event.target.closest(".zen-theme-picker-custom-list-item");
    const color = target.getAttribute("data-color");
    const dots = this.panel.querySelectorAll(".zen-theme-picker-dot");
    for (const dot of dots) {
      if (
        dot.style.getPropertyValue("--zen-theme-picker-dot-color") === color
      ) {
        dot.remove();
        break;
      }
    }
    target.remove();
    this.updateCurrentWorkspace();
  }

  getPrimaryColor(colors) {
    const primaryColor = colors.find(color => color.isPrimary);
    if (primaryColor) {
      return primaryColor.c;
    }
    if (colors.length === 0) {
      return undefined;
    }
    // Get the middle color
    return colors[Math.floor(colors.length / 2)].c;
  }

  recalculateDots(colors) {
    for (const color of colors) {
      this.createDot(color, true);
    }
  }

  #editingWorkspaceId = null;

  get editingWorkspaceId() {
    return this.#editingWorkspaceId;
  }

  get workspaceBeingEdited() {
    return (
      gZenWorkspaces.getWorkspaceFromId(this.#editingWorkspaceId) ??
      gZenWorkspaces.getActiveWorkspace()
    );
  }

  /**
   * Opens the picker for a space without switching to it.
   *
   * @param {object} workspace - The space to edit
   * @param {Element} anchor - Element to anchor the panel to
   * @param {Event} event - The triggering event
   */
  openThemePickerForWorkspace(workspace, anchor, event) {
    this.#editingWorkspaceId = workspace.uuid;
    this.onWorkspaceChange(workspace);
    this.panel.removeAttribute("hidepopovertail");
    PanelMultiView.openPopup(this.panel, anchor, {
      position: "bottomleft topleft",
      triggerEvent: event,
    });
  }

  updateCurrentWorkspace(skipSave = true) {
    this.updated = skipSave;
    const dots = this.panel.querySelectorAll(".zen-theme-picker-dot");
    const colors = Array.from(dots)
      .sort(
        (a, b) => a.getAttribute("data-index") - b.getAttribute("data-index")
      )
      .map(dot => {
        const color = dot.style.getPropertyValue(
          "--zen-theme-picker-dot-color"
        );
        const isPrimary = dot.classList.contains("primary");

        if (color === "undefined") {
          return null;
        }
        const isCustom = dot.classList.contains("custom");
        const algorithm = this.useAlgo;
        const position =
          dot.getAttribute("data-position") &&
          JSON.parse(dot.getAttribute("data-position"));
        const type = dot.getAttribute("data-type");
        const p3 = dot.hasAttribute("data-p3-color")
          ? colorPadP3(JSON.parse(dot.getAttribute("data-p3-color")), "display-p3") : null;
        return {
          c: p3 ? colorPadSRGB(p3).map(channel => Math.round(Math.max(0, Math.min(1, channel)) * 255))
            : isCustom ? color : color.match(/\d+/g).map(Number),
          ...(p3 ? { p3 } : {}),
          isCustom,
          algorithm,
          isPrimary,
          lightness: this.#currentLightness,
          position,
          type,
        };
      })
      .filter(color => Boolean(color)); // remove nulls
    const gradient = nsZenThemePicker.getTheme(
      colors,
      this.currentOpacity,
      this.currentTexture
    );
    if (this.colorPad) {
      gradient.colorPadTexture = this.colorPad.texture;
      gradient.colorPadAppearance = this.colorPad.appearance;
    }
    let currentWorkspace = this.workspaceBeingEdited;

    currentWorkspace.theme = gradient;
    window.dispatchEvent(new CustomEvent("ZenNativeThemeChanged"));
    if (!skipSave) {
      gZenWorkspaces.saveWorkspace(currentWorkspace);
    }

    this.onWorkspaceChange(
      currentWorkspace,
      skipSave,
      skipSave ? gradient : null
    );
    if (currentWorkspace.uuid !== gZenWorkspaces.activeWorkspace) {
      this.invalidateGradientCache(currentWorkspace.uuid);
      Services.obs.notifyObservers(null, "zen-space-gradient-update");
    }
  }

  handlePanelClose(event) {
    if (event && event.target !== this.panel) {
      return;
    }
    if (this.updated) {
      this.updateCurrentWorkspace(false);
    }
    this.updated = false;
    this.colorPadGeneration++;
    this.colorPad = null;
    this.uninitThemePicker();
    if (this.#editingWorkspaceId) {
      this.#editingWorkspaceId = null;
      this.panel.setAttribute("hidepopovertail", "true");
      this.onWorkspaceChange(gZenWorkspaces.getActiveWorkspace());
    }
  }

  handlePanelOpen(event) {
    if (event && event.target !== this.panel) {
      return;
    }
    this.updated = false;
    // Populate controls from the saved model while the popup is showing.
    // Opening is read-only: the old delayed update serialized empty/stale
    // controls, sometimes after the popup had already been dismissed.
    this.colorPad = null;
    this.onWorkspaceChange(this.workspaceBeingEdited);
    this.initThemePicker();
    this.initializeColorPad().catch(console.error);
  }

  invalidateGradientCache(uuid) {
    this.#gradientsCache.delete(uuid);
    gZenWorkspaces.workspaceElement(uuid)?.onGradientCacheChanged();
  }

  getGradientForWorkspace(workspace, { getGradient = true } = {}) {
    const uuid = workspace.uuid;
    const cachedData = this.#gradientsCache.get(uuid);
    if (cachedData && !(getGradient && !cachedData.gradient)) {
      return cachedData;
    }
    const previousOpacity = this.currentOpacity;
    const previousLightness = this.#currentLightness;
    const previousAlgo = this.useAlgo;
    const theme = workspace.theme ?? {};
    const colors = theme.gradientColors ?? [];
    this.currentOpacity = theme.opacity ?? 0.5;
    this.#currentLightness = theme.lightness ?? 50;
    let gradient;
    let toolbarGradient;
    if (getGradient) {
      gradient = this.getGradient(colors);
      toolbarGradient = this.getGradient(colors, true);
    }
    let dominantColor = this.getMostDominantColor(colors);
    const isDefaultTheme = !dominantColor;
    if (isDefaultTheme) {
      dominantColor = this.getNativeAccentColor();
    }
    let isDarkMode = this.isDarkMode;
    let isExplicitMode = false;
    if (!isDefaultTheme && !this.isLegacyVersion) {
      // Check for the primary color
      isDarkMode = this.shouldBeDarkMode(dominantColor);
      isExplicitMode = true;
    }
    const toolbarColor = this.getToolbarColor(isDarkMode, dominantColor);
    const primaryColor = this.getAccentColorForUI(dominantColor, isDarkMode);
    const result = {
      gradient,
      toolbarGradient,
      grain: theme.texture ?? 0,
      isDarkMode,
      isExplicitMode,
      toolbarColor,
      primaryColor,
      // The per-Space properties ZenSpace.onGradientCacheChanged writes
      // (upstream's shape; the fork's two values, as before the 160 sync).
      paletteStyles: {
        "--toolbox-textcolor": `rgb(${toolbarColor.join(",")})`,
        "--zen-primary-color": primaryColor,
      },
    };
    this.currentOpacity = previousOpacity;
    this.#currentLightness = previousLightness;
    this.useAlgo = previousAlgo;
    this.#gradientsCache.set(uuid, result);
    return result;
  }
}
