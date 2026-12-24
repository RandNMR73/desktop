// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

import { AppConstants } from "resource://gre/modules/AppConstants.sys.mjs";
import { XPCOMUtils } from "resource://gre/modules/XPCOMUtils.sys.mjs";

const lazy = {};

ChromeUtils.defineESModuleGetters(lazy, {
  BrowserUtils: "resource://gre/modules/BrowserUtils.sys.mjs",
});

XPCOMUtils.defineLazyPreferenceGetter(
  lazy,
  "blockJavascript",
  "browser.link.alternative_click.block_javascript",
  true
);

const LINK_ACTIONS = [
  {
    message: "ZenContentHandler:OpenGlance",
    modifiersPref: "zen.glance.activation-modifiers",
  },
  // Astral: upstream's modifier-click "open in split view" action is left out,
  // so modified link clicks keep doing only what they did before (Peek).
];

const MODIFIER_BITS = new Map([
  ["ctrl", 1 << 0],
  ["alt", 1 << 1],
  ["shift", 1 << 2],
  ["meta", 1 << 3],
]);
const ACCEL = AppConstants.platform == "macosx" ? "meta" : "ctrl";

// A small threshold to allow for minor mouse jitter during a normal click.
// Anything beyond this is likely an intentional drag (like selecting text).
const CLICK_DRAG_THRESHOLD_PX = 4;

function parseModifierMask(pref) {
  let mask = 0;
  for (const part of pref.split("+")) {
    let name = part.trim().toLowerCase();
    if (name == "accel") {
      name = ACCEL;
    }
    const bit = MODIFIER_BITS.get(name);
    if (!bit) {
      return 0;
    }
    mask |= bit;
  }
  return mask;
}

function eventModifierMask(event) {
  return (
    (event.ctrlKey ? 1 << 0 : 0) |
    (event.altKey ? 1 << 1 : 0) |
    (event.shiftKey ? 1 << 2 : 0) |
    (event.metaKey ? 1 << 3 : 0)
  );
}

export class ZenContentHandlerChild extends JSWindowActorChild {
  #mouseDownX = null;
  #mouseDownY = null;

  handleEvent(event) {
    const handler = this[`on_${event.type}`];
    if (typeof handler === "function") {
      handler.call(this, event);
    }
  }

  #actionForEvent(event) {
    const mask = eventModifierMask(event);
    if (!mask) {
      return null;
    }
    // Only modified clicks get here, so the pref is read when it's needed.
    return LINK_ACTIONS.find(
      action =>
        parseModifierMask(
          Services.prefs.getStringPref(action.modifiersPref, "")
        ) === mask
    );
  }

  #sendClickDataToParent(node, originalTarget) {
    if (!node) {
      node = originalTarget;
    }
    if (!node || node.nodeType !== node.ELEMENT_NODE) {
      return;
    }
    const windowUtils = this.contentWindow?.windowUtils;
    const boundsOf = element =>
      windowUtils
        ? windowUtils.getBoundsWithoutFlushing(element)
        : element.getBoundingClientRect();
    // Get the largest element we can get. If the `A` element
    // is a parent of the original target, use the anchor element,
    // otherwise use the original target.
    let rect = boundsOf(node);
    // Reading the geometry of the same element twice is pointless, so only
    // read it again when the two targets actually differ.
    if (
      originalTarget &&
      originalTarget !== node &&
      originalTarget.nodeType === originalTarget.ELEMENT_NODE
    ) {
      const originalTargetRect = boundsOf(originalTarget);
      if (
        originalTargetRect.width * originalTargetRect.height >
        rect.width * rect.height
      ) {
        rect = originalTargetRect;
      }
    }
    // Change the rect to make sure we take into account zoom.
    const zoom = this.browsingContext.fullZoom;
    this.sendAsyncMessage("ZenContentHandler:RecordLinkClickData", {
      clientX: rect.left * zoom,
      clientY: rect.top * zoom,
      width: rect.width * zoom,
      height: rect.height * zoom,
    });
  }

  /**
   * Returns the closest A element from the event target
   * and the element to record (originalTarget or target)
   *
   * @param {Event} event
   */
  #getTargetFromEvent(event) {
    // get closest A element
    let [href, node, principal] =
      lazy.BrowserUtils.hrefAndLinkNodeForClickEvent(event);
    return {
      href,
      node,
      principal,
    };
  }

  #checkSecurity(href, principal) {
    if (
      lazy.blockJavascript &&
      Services.io.extractScheme(href) == "javascript"
    ) {
      // We don't want to open new tabs or windows for javascript: links.
      return true;
    }

    try {
      Services.scriptSecurityManager.checkLoadURIStrWithPrincipal(
        principal,
        href
      );
    } catch (e) {
      return true;
    }
    return false;
  }

  on_mousedown(event) {
    const { node } = this.#getTargetFromEvent(event);
    // We record the link data anyway, even if the glance may be invoked
    // or not. We have some cases where glance would open, for example,
    // when clicking on a link with a different domain where glance would open.
    // The problem is that at that stage we don't know the rect or even what
    // element has been clicked, so we send the data here.
    this.#sendClickDataToParent(node, event.target);

    this.#mouseDownX = event.clientX;
    this.#mouseDownY = event.clientY;
  }

  on_click(event) {
    // If the user drags to select text inside a link, we shouldn't open it.
    if (this.#mouseDownX !== null && this.#mouseDownY !== null) {
      const deltaX = Math.abs(event.clientX - this.#mouseDownX);
      const deltaY = Math.abs(event.clientY - this.#mouseDownY);
      this.#mouseDownX = null;
      this.#mouseDownY = null;
      if (
        deltaX > CLICK_DRAG_THRESHOLD_PX ||
        deltaY > CLICK_DRAG_THRESHOLD_PX
      ) {
        return;
      }
    }

    if (event.button !== 0 || event.defaultPrevented) {
      return;
    }
    const action = this.#actionForEvent(event);
    if (!action) {
      return;
    }
    const { node, href, principal } = this.#getTargetFromEvent(event);
    if (!node || this.#checkSecurity(href, principal)) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    this.sendAsyncMessage(action.message, {
      url: href,
      triggeringPrincipal: principal,
    });
  }

  /** The focused element, looking through open shadow roots. */
  #focusedElement() {
    let element = this.document.activeElement;
    while (element?.shadowRoot?.activeElement) {
      element = element.shadowRoot.activeElement;
    }
    return element;
  }

  #isTextField(element) {
    if (!element) {
      return false;
    }
    if (HTMLInputElement.isInstance(element)) {
      return element.mozIsTextField(false) && !element.readOnly && !element.disabled;
    }
    if (HTMLTextAreaElement.isInstance(element)) {
      return !element.readOnly && !element.disabled;
    }
    return false;
  }

  #isRichText(element) {
    return this.document.designMode === "on" || !!element?.isContentEditable;
  }

  receiveMessage(message) {
    switch (message.name) {
      case "ZenContentHandler:JumpToSelection": {
        const element = this.#focusedElement();
        if (this.#isTextField(element)) {
          element.scrollIntoView({ block: "center", inline: "nearest" });
          return true;
        }
        const selection = this.contentWindow.getSelection();
        if (!selection?.rangeCount) {
          return false;
        }
        const node = selection.getRangeAt(0).startContainer;
        const target = node.nodeType === node.ELEMENT_NODE ? node : node.parentElement;
        target?.scrollIntoView({ block: "center", inline: "nearest" });
        return !!target;
      }
      case "ZenContentHandler:Format": {
        const command = message.data?.command;
        if (!["bold", "italic", "underline"].includes(command)) {
          return false;
        }
        if (!this.#isRichText(this.#focusedElement())) {
          return false;
        }
        return this.document.execCommand(command);
      }
    }
    return undefined;
  }

  /**
   * Arc's ⌘Z "Undo Archive Tab". The page's own process takes ⌘Z (for its
   * undo), so the browser's shortcut never sees it while a page has focus.
   * Once the page has had the key, reopen the last closed tab when the page
   * did not use it and focus is not in a text field, editor or frame.
   */
  #maybeReopenClosedTab(event) {
    const isUndo =
      event.key?.toLowerCase() === "z" &&
      (AppConstants.platform == "macosx" ? event.metaKey : event.ctrlKey) &&
      !event.shiftKey &&
      !event.altKey &&
      !(AppConstants.platform == "macosx" && event.ctrlKey);
    if (!isUndo || event.repeat) {
      return;
    }
    this.contentWindow.setTimeout(() => {
      if (event.defaultPrevented) {
        return;
      }
      const element = this.#focusedElement();
      if (
        this.#isTextField(element) ||
        this.#isRichText(element) ||
        element?.closest?.("iframe, frame, embed, object")
      ) {
        return;
      }
      this.sendAsyncMessage("ZenContentHandler:ReopenClosedTab");
    }, 0);
  }

  on_keydown(event) {
    this.#maybeReopenClosedTab(event);
    if (event.defaultPrevented || event.key !== "Escape") {
      return;
    }
    // Arc closes Peek on the first Escape. Upstream asked for a second press
    // whenever anything but <body> had focus, which includes the link that
    // was just Shift-clicked, so Escape almost never closed Peek at once.
    // Keep the confirmation only while typing, where a stray Escape would
    // throw away what was typed.
    const element = this.#focusedElement();
    this.sendAsyncMessage("ZenContentHandler:CloseGlance", {
      hasFocused: this.#isTextField(element) || this.#isRichText(element),
    });
  }
}
