// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

import { nsZenMultiWindowFeature } from "chrome://browser/content/zen-components/ZenCommonUtils.mjs";

const KEYCODE_MAP = {
  F1: "VK_F1",
  F2: "VK_F2",
  F3: "VK_F3",
  F4: "VK_F4",
  F5: "VK_F5",
  F6: "VK_F6",
  F7: "VK_F7",
  F8: "VK_F8",
  F9: "VK_F9",
  F10: "VK_F10",
  F11: "VK_F11",
  F12: "VK_F12",
  F13: "VK_F13",
  F14: "VK_F14",
  F15: "VK_F15",
  F16: "VK_F16",
  F17: "VK_F17",
  F18: "VK_F18",
  F19: "VK_F19",
  F20: "VK_F20",
  F21: "VK_F21",
  F22: "VK_F22",
  F23: "VK_F23",
  F24: "VK_F24",
  TAB: "VK_TAB",
  ENTER: "VK_RETURN",
  ESCAPE: "VK_ESCAPE",
  ARROWLEFT: "VK_LEFT",
  ARROWRIGHT: "VK_RIGHT",
  ARROWUP: "VK_UP",
  ARROWDOWN: "VK_DOWN",
  DELETE: "VK_DELETE",
  BACKSPACE: "VK_BACK",
  HOME: "VK_HOME",
  NUM_LOCK: "VK_NUMLOCK",
  SCROLL_LOCK: "VK_SCROLL",
};

const REVERSE_KEYCODE_MAP = Object.fromEntries(
  Object.entries(KEYCODE_MAP).map(([k, v]) => [v, k])
);

const defaultKeyboardGroups = {
  windowAndTabManagement: [
    "zen-window-new-shortcut",
    "zen-new-unsynced-window-shortcut",
    "zen-new-little-window-shortcut",
    "zen-tab-previous-shortcut",
    "zen-tab-next-shortcut",
    "zen-tab-new-shortcut",
    "zen-key-enter-full-screen",
    "zen-key-exit-full-screen",
    "zen-quit-app-shortcut",
    "zen-close-all-unpinned-tabs-shortcut",
    "zen-close-tab-shortcut",
    "zen-close-shortcut",
    "id:key_selectTab1",
    "id:key_selectTab2",
    "id:key_selectTab3",
    "id:key_selectTab4",
    "id:key_selectTab5",
    "id:key_selectTab6",
    "id:key_selectTab7",
    "id:key_selectTab8",
    "id:key_selectLastTab",
  ],
  navigation: [
    "zen-nav-back-shortcut-alt",
    "zen-nav-fwd-shortcut-alt",
    "zen-nav-reload-shortcut-2",
    "zen-nav-reload-shortcut-skip-cache",
    "zen-nav-reload-shortcut",
    "zen-key-stop",
    "zen-private-browsing-shortcut",
    "id:goHome",
    "id:key_gotoHistory",
    "id:goBackKb",
    "id:goForwardKb",
  ],
  searchAndFind: [
    "zen-search-focus-shortcut",
    "zen-search-focus-shortcut-alt",
    "zen-find-shortcut",
    "zen-search-find-again-shortcut",
    "zen-search-find-again-shortcut-alt",
    "zen-search-find-again-shortcut-prev",
    "zen-search-find-again-shortcut-prev-alt",
  ],
  pageOperations: [
    "zen-text-action-copy-url-markdown-shortcut",
    "zen-text-action-copy-url-shortcut",
    "zen-location-open-shortcut",
    "zen-location-open-shortcut-alt",
    "zen-save-page-shortcut",
    "zen-print-shortcut",
    "zen-page-source-shortcut",
    "zen-page-info-shortcut",
    "zen-reader-mode-toggle-shortcut-other",
    "zen-picture-in-picture-toggle-shortcut",
  ],
  historyAndBookmarks: [
    "zen-history-show-all-shortcut",
    "zen-bookmark-this-page-shortcut",
    "zen-bookmark-show-library-shortcut",
  ],
  mediaAndDisplay: [
    "zen-mute-toggle-shortcut",
    "zen-full-zoom-reduce-shortcut",
    "zen-full-zoom-enlarge-shortcut",
    "zen-full-zoom-reset-shortcut",
    "zen-bidi-switch-direction-shortcut",
    "zen-screenshot-shortcut",
  ],
  devTools: [/*Filled automatically*/],
};

const fixedL10nIds = {
  cmd_findPrevious: "zen-search-find-again-shortcut-prev",
  "Browser:ReloadSkipCache": "zen-nav-reload-shortcut-skip-cache",
  cmd_close: "zen-close-tab-shortcut",
  "History:RestoreLastClosedTabOrWindowOrSession":
    "zen-restore-last-closed-tab-shortcut",
};

const ZEN_MAIN_KEYSET_ID = "mainKeyset";
const ZEN_DEVTOOLS_KEYSET_ID = "devtoolsKeyset";
window.ZEN_KEYSET_ID = "zenKeyset";

const ZEN_COMPACT_MODE_SHORTCUTS_GROUP = "zen-compact-mode";
const ZEN_WORKSPACE_SHORTCUTS_GROUP = "zen-workspace";
const ZEN_OTHER_SHORTCUTS_GROUP = "zen-other";
const ZEN_SPLIT_VIEW_SHORTCUTS_GROUP = "zen-split-view";
const FIREFOX_SHORTCUTS_GROUP = "zen-kbs-invalid";
window.VALID_SHORTCUT_GROUPS = [
  ZEN_COMPACT_MODE_SHORTCUTS_GROUP,
  ZEN_WORKSPACE_SHORTCUTS_GROUP,
  ZEN_SPLIT_VIEW_SHORTCUTS_GROUP,
  ZEN_OTHER_SHORTCUTS_GROUP,
  ...Object.keys(defaultKeyboardGroups),
  "other",
];

export class nsKeyShortcutModifiers {
  #control = false;
  #alt = false;
  #shift = false;
  #meta = false;
  #accel = false;

  constructor(ctrl, alt, shift, meta, accel) {
    this.#control = ctrl;
    this.#alt = alt;
    this.#shift = shift;
    this.#meta = meta;
    this.#accel = accel;

    if (AppConstants.platform != "macosx") {
      // Replace control with accel, to make it more consistent
      this.#accel = ctrl || accel;
      this.#control = false;
    }
  }

  static parseFromJSON(modifiers) {
    if (!modifiers) {
      return new nsKeyShortcutModifiers(false, false, false, false, false);
    }

    return new nsKeyShortcutModifiers(
      modifiers.control,
      modifiers.alt,
      modifiers.shift,
      modifiers.meta,
      modifiers.accel
    );
  }

  static parseFromXHTMLAttribute(modifiers) {
    if (!modifiers) {
      return new nsKeyShortcutModifiers(false, false, false, false, false);
    }

    return new nsKeyShortcutModifiers(
      modifiers.includes("control"),
      modifiers.includes("alt"),
      modifiers.includes("shift"),
      modifiers.includes("meta"),
      modifiers.includes("accel")
    );
  }

  // used to avoid any future changes to the object
  static fromObject({
    ctrl = false,
    alt = false,
    shift = false,
    meta = false,
    accel = false,
  }) {
    return new nsKeyShortcutModifiers(ctrl, alt, shift, meta, accel);
  }

  toDisplayString() {
    let str = "";
    const separation = AppConstants.platform == "macosx" ? " " : "+";
    // On macOS Control and Command are separate keys (⌃⌘F, ⌃⌘N); elsewhere
    // the constructor has already folded Control into Accel.
    if (this.#control) {
      str += AppConstants.platform == "macosx" ? "⌃" : "Ctrl";
      str += separation;
    }
    if (this.#meta) {
      str += AppConstants.platform == "macosx" ? "⌘" : "Win";
      str += separation;
    }
    if (this.#accel) {
      str += AppConstants.platform == "macosx" ? "⌘" : "Ctrl";
      str += separation;
    }
    if (this.#alt) {
      str += AppConstants.platform == "macosx" ? "⌥" : "Alt";
      str += separation;
    }
    if (this.#shift) {
      str += "⇧";
      str += separation;
    }
    return str;
  }

  equals(other) {
    if (!other) {
      return false;
    }
    // If we are on macos, we can have accel and meta at the same time
    return (
      this.#alt == other.#alt &&
      this.#shift == other.#shift &&
      this.#control == other.#control &&
      (AppConstants.platform == "macosx"
        ? (this.#meta || this.#accel) == (other.#meta || other.#accel) &&
          this.#control == other.#control
        : // In other platforms, we can have control and accel counting as the same thing
          this.#meta == other.#meta &&
          (this.#control || this.#accel) == (other.#control || other.#accel))
    );
  }

  toString() {
    let str = "";
    if (this.#control) {
      str += "control,";
    }
    if (this.#accel) {
      str += "accel,";
    }
    if (this.#shift) {
      str += "shift,";
    }
    if (this.#alt) {
      str += "alt,";
    }
    if (this.#meta) {
      str += "meta,";
    }
    return str.slice(0, -1);
  }

  toJSONString() {
    return {
      control: this.#control,
      alt: this.#alt,
      shift: this.#shift,
      meta: this.#meta,
      accel: this.#accel,
    };
  }

  areAnyActive() {
    return (
      this.#control || this.#alt || this.#shift || this.#meta || this.#accel
    );
  }

  get control() {
    return this.#control;
  }

  get alt() {
    return this.#alt;
  }

  get shift() {
    return this.#shift;
  }

  get meta() {
    return this.#meta;
  }

  get accel() {
    return this.#accel;
  }
}

class KeyShortcut {
  static SHIFTED_SYMBOLS = {
    1: "!",
    2: "@",
    3: "#",
    4: "$",
    5: "%",
    6: "^",
    7: "&",
    8: "*",
    9: "(",
    0: ")",
    "`": "~",
    "-": "_",
    "=": "+",
    "[": "{",
    "]": "}",
    "\\": "|",
    ";": ":",
    "'": '"',
    ",": "<",
    ".": ">",
    "/": "?",
  };
  #id = "";
  #key = "";
  #keycode = "";
  #group = FIREFOX_SHORTCUTS_GROUP;
  #modifiers = new nsKeyShortcutModifiers(false, false, false, false, false);
  #action = "";
  #l10nId = "";
  #disabled = false;
  #reserved = false;
  #internal = false;

  constructor(
    id,
    key,
    keycode,
    group,
    modifiers,
    action,
    l10nId,
    disabled = false,
    reserved = false,
    internal = false
  ) {
    this.#id = id;
    this.#key = key?.toLowerCase();
    this.#keycode = keycode;

    if (!window.VALID_SHORTCUT_GROUPS.includes(group)) {
      throw new Error("Illegal group value: " + group);
    }

    this.#group = group;
    this.#modifiers = modifiers;
    this.#action = action;
    this.#l10nId = KeyShortcut.sanitizeL10nId(l10nId, action);
    this.#disabled = disabled;
    this.#reserved = reserved;
    this.#internal = internal;
  }

  isEmpty() {
    return !this.#key && !this.getRealKeycode();
  }

  static parseFromSaved(json) {
    let rv = [];
    for (let key of json) {
      rv.push(this.#parseFromJSON(key));
    }

    return rv;
  }

  static getGroupFromL10nId(l10nId, id) {
    // Find inside defaultKeyboardGroups
    for (let group of Object.keys(defaultKeyboardGroups)) {
      for (let shortcut of defaultKeyboardGroups[group]) {
        if (shortcut == l10nId || shortcut == "id:" + id) {
          return group;
        }
      }
    }
    return "other";
  }

  static #parseFromJSON(json) {
    return new KeyShortcut(
      json.id,
      json.key,
      json.keycode,
      json.group,
      nsKeyShortcutModifiers.parseFromJSON(json.modifiers),
      json.action,
      json.l10nId,
      json.disabled,
      json.reserved,
      json.internal
    );
  }

  static parseFromXHTML(key, { group = undefined } = {}) {
    return new KeyShortcut(
      key.getAttribute("id"),
      key.getAttribute("key"),
      key.getAttribute("keycode"),
      group ??
        KeyShortcut.getGroupFromL10nId(
          KeyShortcut.sanitizeL10nId(key.getAttribute("data-l10n-id")),
          key.getAttribute("id")
        ),
      nsKeyShortcutModifiers.parseFromXHTMLAttribute(
        key.getAttribute("modifiers")
      ),
      key.getAttribute("command"),
      key.getAttribute("data-l10n-id"),
      key.getAttribute("disabled") == "true",
      key.getAttribute("reserved") == "true",
      key.getAttribute("internal") == "true"
    );
  }

  static sanitizeL10nId(id, action) {
    if (!id || id.startsWith("zen-")) {
      return id;
    }
    // Check if any action is on the list of fixed l10n ids
    if (fixedL10nIds[action]) {
      return fixedL10nIds[action];
    }
    return `zen-${id}`;
  }

  set shouldBeEmpty(value) {
    if (value) {
      this.clearKeybind();
    }
  }

  toXHTMLElement(aWindow) {
    let key = aWindow.document.createXULElement("key");
    return this.replaceWithChild(key);
  }

  replaceWithChild(key) {
    key.id = this.#id;

    // When shift is pressed and the char changes when shifted (like 1 -> !),
    // the XUL matches the shifted character so we need to emit the shifted character
    // and drop the shift modifier so XUL can match
    // This problem is also windows specific
    let keyName = this.#key;
    let modifiers = this.#modifiers;

    // On macOS a Shift shortcut matches the character Shift produces: ⇧⌘2
    // arrives as "@" and ⌃⇧- as "_", never as the base key. Keep the
    // saved/displayed base key (e.g. 2), but register the shifted symbol.
    // Option changes the produced character too, so those keep the base key.
    if (
      AppConstants.platform === "macosx" &&
      modifiers.shift &&
      !modifiers.alt &&
      (modifiers.control || modifiers.accel || modifiers.meta)
    ) {
      keyName = KeyShortcut.SHIFTED_SYMBOLS[keyName] ?? keyName;
    }

    if (AppConstants.platform == "win") {
      const shiftedKey = KeyShortcut.SHIFTED_SYMBOLS[keyName];
      if (shiftedKey && modifiers.shift) {
        keyName = shiftedKey;
        modifiers = new nsKeyShortcutModifiers(
          modifiers.control,
          modifiers.alt,
          false, // -> for shift key
          modifiers.meta,
          modifiers.accel
        );
      }
    }

    if (this.#keycode) {
      key.setAttribute("keycode", this.#keycode);
      key.removeAttribute("key");
    } else if (keyName) {
      // note to "mr. macos": Better use setAttribute, because without it, there's a
      //  risk of malforming the XUL element.
      key.setAttribute("key", keyName);
      key.removeAttribute("keycode");
    } else {
      key.removeAttribute("key");
      key.removeAttribute("keycode");
    }
    key.setAttribute("group", this.#group);

    // note to "mr. macos": We add the `zen-` prefix because Firefox hasnt been built with the
    // shortcuts in mind, it will simply just override the shortcuts with whatever the default is.
    //  note that this l10n id is not used for actually translating the key's label, but rather to
    //  identify the default keybinds.
    if (this.#l10nId) {
      // key.setAttribute('data-l10n-id', this.#l10nId);
    }
    key.setAttribute("modifiers", modifiers.toString());
    if (this.#action) {
      key.setAttribute("command", this.#action);
    }
    if (this.#disabled) {
      key.setAttribute("disabled", this.#disabled);
    }
    if (this.isReserved()) {
      key.setAttribute("reserved", true);
    }
    if (this.#internal) {
      key.setAttribute("internal", this.#internal);
    }
    key.setAttribute("zen-keybind", "true");

    return key;
  }

  _modifyInternalAttribute(value) {
    this.#internal = value;
  }

  getRealKeycode() {
    if (this.#keycode === "") {
      return null;
    }
    return this.#keycode;
  }

  getID() {
    return this.#id;
  }

  getAction() {
    return this.#action;
  }

  // Only used for migration!
  _setAction(action) {
    this.#action = action;
  }

  getL10NID() {
    return this.#l10nId;
  }

  getGroup() {
    return this.#group;
  }

  getModifiers() {
    return this.#modifiers;
  }

  getKeyName() {
    return this.#key?.toLowerCase();
  }

  getKeyCode() {
    return this.getRealKeycode();
  }

  getKeyNameOrCode() {
    return this.#key ? this.getKeyName() : this.getKeyCode();
  }

  isDisabled() {
    return this.#disabled;
  }

  setDisabled(value) {
    this.#disabled = value;
  }

  isReserved() {
    // Opening the address editor belongs to chrome, like opening a new tab.
    // Waiting for a content-process reply lets later typing/Escape arrive first.
    // Apply this to the command so persisted/customized bindings retain it too.
    return this.#reserved || this.#action === "Browser:OpenLocation";
  }

  isInternal() {
    return this.#internal;
  }

  isInvalid() {
    return this.#key == "" && this.#keycode == "" && this.#l10nId == null;
  }

  setModifiers(modifiers) {
    if ((!modifiers) instanceof nsKeyShortcutModifiers) {
      throw new Error("Only nsKeyShortcutModifiers allowed");
    }
    this.#modifiers = modifiers;
  }

  toJSONForm() {
    return {
      id: this.#id,
      key: this.#key,
      keycode: this.#keycode,
      group: this.#group,
      l10nId: this.#l10nId,
      modifiers: this.#modifiers.toJSONString(),
      action: this.#action,
      disabled: this.#disabled,
      reserved: this.#reserved,
      internal: this.#internal,
    };
  }

  static keyToDisplayString(key, keycode) {
    let str = "";
    if (key) {
      switch (key) {
        case " ":
          str += AppConstants.platform == "macosx" ? "␣" : "Space";
          break;
        default:
          str += key.toUpperCase();
      }
    } else if (keycode) {
      // Get the key from the value
      for (let [k, value] of Object.entries(KEYCODE_MAP)) {
        if (value == keycode) {
          const normalizedKey = k.toLowerCase();
          switch (normalizedKey) {
            case "arrowleft":
              str += "←";
              break;
            case "arrowright":
              str += "→";
              break;
            case "arrowup":
              str += "↑";
              break;
            case "arrowdown":
              str += "↓";
              break;
            case "escape":
              str += AppConstants.platform == "macosx" ? "⎋" : "Esc";
              break;
            case "enter":
              str += AppConstants.platform == "macosx" ? "↩" : "Enter";
              break;
            default:
              str += normalizedKey;
          }
          break;
        }
      }
    }
    return str;
  }

  toDisplayString() {
    if (!this.#key && !this.#keycode) {
      return "";
    }

    let str = this.#modifiers.toDisplayString();
    str += KeyShortcut.keyToDisplayString(this.#key, this.#keycode);
    return str;
  }

  isUserEditable() {
    if (
      !this.#id ||
      this.#internal ||
      (this.#group == FIREFOX_SHORTCUTS_GROUP && this.#disabled)
    ) {
      return false;
    }
    return true;
  }

  clearKeybind() {
    this.#key = "";
    this.#keycode = "";
    this.#modifiers = new nsKeyShortcutModifiers(false, false, false, false);
  }

  setNewBinding(shortcut) {
    for (let keycode of Object.keys(KEYCODE_MAP)) {
      if (keycode == shortcut.toUpperCase()) {
        this.#keycode = KEYCODE_MAP[keycode];
        this.#key = "";
        return;
      }
    }

    this.#keycode = ""; // Clear the keycode
    this.#key = shortcut;
  }
}

class nsZenKeyboardShortcutsLoader {
  constructor() {}

  get shortcutsFile() {
    return PathUtils.join(PathUtils.profileDir, "zen-keyboard-shortcuts.json");
  }

  async save(data) {
    await IOUtils.writeJSON(this.shortcutsFile, data);
  }

  async loadObject() {
    try {
      return await IOUtils.readJSON(this.shortcutsFile);
    } catch (e) {
      // Recreate shortcuts file
      Services.prefs.clearUserPref("zen.keyboard.shortcuts.version");
      console.warn("Error loading shortcuts file", e);
      return null;
    }
  }

  async load() {
    return (await this.loadObject())?.shortcuts;
  }

  async remove() {
    await IOUtils.remove(this.shortcutsFile);
  }

  static zenGetDefaultShortcuts() {
    // DO NOT CHANGE ANYTHING HERE
    // For adding new default shortcuts, add them to inside the migration function
    //  and increment the version number.

    let keySet = document.getElementById(ZEN_MAIN_KEYSET_ID);
    let newShortcutList = [];

    const correctDefaultShortcut = shortcut => {
      if (shortcut.getID() === "key_savePage") {
        shortcut.setModifiers(
          nsKeyShortcutModifiers.fromObject({
            accel: true,
            alt: true,
            shift: true,
          })
        );
      }
    };

    // Firefox's standard keyset. Reverse order to keep the order of the keys
    for (let i = keySet.children.length - 1; i >= 0; i--) {
      let key = keySet.children[i];
      let parsed = KeyShortcut.parseFromXHTML(key);
      correctDefaultShortcut(parsed);
      newShortcutList.push(parsed);
    }

    // Compact mode's keyset
    newShortcutList.push(
      new KeyShortcut(
        "zen-compact-mode-toggle",
        "S",
        "",
        ZEN_COMPACT_MODE_SHORTCUTS_GROUP,
        nsKeyShortcutModifiers.fromObject({ accel: true }),
        "cmd_toggleCompactModeIgnoreHover",
        "zen-compact-mode-shortcut-toggle"
      )
    );
    newShortcutList.push(
      new KeyShortcut(
        "zen-compact-mode-show-sidebar",
        "S",
        "",
        ZEN_COMPACT_MODE_SHORTCUTS_GROUP,
        nsKeyShortcutModifiers.fromObject({ accel: true, alt: true }),
        "cmd_zenCompactModeShowSidebar",
        "zen-compact-mode-shortcut-show-sidebar"
      )
    );

    // Workspace shortcuts
    for (let i = 10; i > 0; i--) {
      newShortcutList.push(
        new KeyShortcut(
          `zen-workspace-switch-${i}`,
          AppConstants.platform == "macosx" ? `${i === 10 ? 0 : i}` : "",
          "",
          ZEN_WORKSPACE_SHORTCUTS_GROUP,
          nsKeyShortcutModifiers.fromObject(
            AppConstants.platform == "macosx" ? { ctrl: true } : {}
          ),
          `cmd_zenWorkspaceSwitch${i}`,
          `zen-workspace-shortcut-switch-${i}`
        )
      );
    }
    newShortcutList.push(
      new KeyShortcut(
        "zen-workspace-forward",
        "",
        "VK_RIGHT",
        ZEN_WORKSPACE_SHORTCUTS_GROUP,
        nsKeyShortcutModifiers.fromObject({ alt: true, accel: true }),
        "cmd_zenWorkspaceForward",
        "zen-workspace-shortcut-forward"
      )
    );
    newShortcutList.push(
      new KeyShortcut(
        "zen-workspace-backward",
        "",
        "VK_LEFT",
        ZEN_WORKSPACE_SHORTCUTS_GROUP,
        nsKeyShortcutModifiers.fromObject({ alt: true, accel: true }),
        "cmd_zenWorkspaceBackward",
        "zen-workspace-shortcut-backward"
      )
    );

    // Split view
    newShortcutList.push(
      new KeyShortcut(
        "zen-split-view-grid",
        "G",
        "",
        ZEN_SPLIT_VIEW_SHORTCUTS_GROUP,
        nsKeyShortcutModifiers.fromObject({ accel: true, alt: true }),
        "cmd_zenSplitViewGrid",
        "zen-split-view-shortcut-grid"
      )
    );
    newShortcutList.push(
      new KeyShortcut(
        "zen-split-view-vertical",
        "V",
        "",
        ZEN_SPLIT_VIEW_SHORTCUTS_GROUP,
        nsKeyShortcutModifiers.fromObject({ accel: true, alt: true }),
        "cmd_zenSplitViewVertical",
        "zen-split-view-shortcut-vertical"
      )
    );
    newShortcutList.push(
      new KeyShortcut(
        "zen-split-view-horizontal",
        "H",
        "",
        ZEN_SPLIT_VIEW_SHORTCUTS_GROUP,
        nsKeyShortcutModifiers.fromObject({ accel: true, alt: true }),
        "cmd_zenSplitViewHorizontal",
        "zen-split-view-shortcut-horizontal"
      )
    );
    newShortcutList.push(
      new KeyShortcut(
        "zen-split-view-unsplit",
        "U",
        "",
        ZEN_SPLIT_VIEW_SHORTCUTS_GROUP,
        nsKeyShortcutModifiers.fromObject({ accel: true, alt: true }),
        "cmd_zenSplitViewUnsplit",
        "zen-split-view-shortcut-unsplit"
      )
    );

    return newShortcutList;
  }

  // Make sure to stay in sync with https://searchfox.org/mozilla-central/source/devtools/startup/DevToolsStartup.sys.mjs#879
  static IGNORED_DEVTOOLS_SHORTCUTS = [
    "key_toggleToolboxF12",
    "profilerStartStop",
    "profilerStartStopAlternate",
    "profilerCapture",
    "profilerCaptureAlternate",
    "javascriptTracingToggle",
  ];

  static zenGetDefaultDevToolsShortcuts() {
    let keySet = document.getElementById(ZEN_DEVTOOLS_KEYSET_ID);
    let newShortcutList = [];
    for (let i = keySet.children.length - 1; i >= 0; i--) {
      let key = keySet.children[i];
      if (this.IGNORED_DEVTOOLS_SHORTCUTS.includes(key.id)) {
        continue;
      }
      let parsed = KeyShortcut.parseFromXHTML(key, { group: "devTools" });
      if (AppConstants.platform == "macosx") {
        // Arc's developer shortcuts: ⌥⌘C inspects (Firefox's own default),
        // ⌥⌘J opens the console; ⇧⌘L and ⇧⌘J belong to the Library and
        // Downloads.
        const arc = nsZenKeyboardShortcutsVersioner.ARC_DEVTOOLS_BINDINGS[parsed.getID()];
        if (arc) {
          parsed.setNewBinding(arc[0]);
          parsed.setModifiers(nsKeyShortcutModifiers.fromObject(arc[1]));
        }
      } else if (
        // Move "inspector" shortcut to use "L" key instead of "I"
        parsed.getID() == "key_inspector" ||
        parsed.getID() == "key_inspectorMac"
      ) {
        parsed.setNewBinding("L");
      }
      newShortcutList.push(parsed);
    }

    return newShortcutList;
  }
}

class nsZenKeyboardShortcutsVersioner {
  static LATEST_KBS_VERSION = 27;

  // Developer tools bindings on macOS: [old Zen default, Arc binding].
  static ARC_DEVTOOLS_BINDINGS = {
    key_inspector: ["C", { accel: true, alt: true }],
    key_inspectorMac: ["", {}],
    key_webconsole: ["J", { accel: true, alt: true }],
    key_browserConsole: ["J", { accel: true, alt: true, shift: true }],
    // ⌥⌘M is Arc's Minimize All.
    key_responsiveDesignMode: ["M", { accel: true, alt: true, shift: true }],
  };
  static ARC_DEVTOOLS_PREVIOUS = {
    key_inspector: ["l", { accel: true, alt: true }],
    key_inspectorMac: ["l", { accel: true, shift: true }],
    key_webconsole: ["k", { accel: true, alt: true }],
    key_browserConsole: ["j", { accel: true, shift: true }],
    key_responsiveDesignMode: ["m", { accel: true, alt: true }],
  };

  constructor() {}

  get version() {
    return Services.prefs.getIntPref("zen.keyboard.shortcuts.version", 0);
  }

  set version(version) {
    Services.prefs.setIntPref("zen.keyboard.shortcuts.version", version);
  }

  getVersionedData(data) {
    return {
      shortcuts: data,
    };
  }

  isVersionUpToDate() {
    return this.version == nsZenKeyboardShortcutsVersioner.LATEST_KBS_VERSION;
  }

  isVersionOutdated() {
    return this.version < nsZenKeyboardShortcutsVersioner.LATEST_KBS_VERSION;
  }

  migrateIfNeeded(data) {
    if (!data) {
      // Rebuid the shortcuts, just in case
      this.version = 0;
    }

    if (this.isVersionUpToDate()) {
      return data;
    }

    if (this.isVersionOutdated()) {
      const version = this.version;
      console.warn(
        "Zen CKS: Migrating shortcuts from version",
        version,
        "to",
        nsZenKeyboardShortcutsVersioner.LATEST_KBS_VERSION
      );
      const newData = this.migrate(data, version);
      this.version = nsZenKeyboardShortcutsVersioner.LATEST_KBS_VERSION;
      return newData;
    }

    console.error("Unknown keyboard shortcuts version");
    this.version = 0;
    return this.migrateIfNeeded(data);
  }

  fillDefaultIfNotPresent(data) {
    for (let shortcut of nsZenKeyboardShortcutsLoader.zenGetDefaultShortcuts()) {
      // If it has an ID and we dont find it in the data, we add it
      if (shortcut.getID() && !data.find(s => s.getID() == shortcut.getID())) {
        data.push(shortcut);
      }
    }
    return data;
  }

  fixedKeyboardShortcuts(data) {
    // Apply migrations and ensure defaults exist
    let out = this.fillDefaultIfNotPresent(this.migrateIfNeeded(data));

    return out;
  }

  migrateArcMacDefaults(data) {
    if (AppConstants.platform !== "macosx") {
      return;
    }

    const command = { accel: true };
    const commandShift = { accel: true, shift: true };
    const commandOption = { accel: true, alt: true };
    const controlShift = { ctrl: true, shift: true };
    // Move conflicting defaults together. A customized or disabled member,
    // or another command already using a destination, preserves the group.
    const groups = [
      [
        [
          "zen-toggle-pin-tab",
          "cmd_zenTogglePinTab",
          ["d", commandShift],
          ["d", command],
        ],
        [
          "addBookmarkAsKb",
          "Browser:AddBookmarkAs",
          ["d", command],
          ["d", commandShift],
        ],
      ],
      [
        [
          "key_privatebrowsing",
          "Tools:PrivateBrowsing",
          ["p", commandShift],
          ["n", commandShift],
        ],
        [
          "zen-new-unsynced-window",
          "cmd_zenNewNavigatorUnsynced",
          ["n", commandShift],
          ["p", commandShift],
        ],
      ],
      [
        // Earlier profile overlays incorrectly assigned New Split to the
        // command that combines existing tabs. Restore that command's binding.
        [
          "zen-split-view-vertical",
          "cmd_zenSplitViewVertical",
          ["+", controlShift],
          ["v", commandOption],
        ],
        [
          "zen-new-empty-split-view",
          "cmd_zenNewEmptySplit",
          ["*", commandShift],
          ["=", controlShift],
        ],
      ],
      [
        [
          "zen-split-view-unsplit",
          "cmd_zenSplitViewUnsplit",
          [
            ["u", commandOption],
            ["-", controlShift],
          ],
          ["", {}],
        ],
        [
          "zen-split-view-close-pane",
          "cmd_zenSplitViewClosePane",
          ["", {}],
          ["-", controlShift],
        ],
      ],
    ];
    this.applyArcGroups(data, groups);
  }

  /**
   * Move each group of default shortcuts from their old bindings to Arc's.
   * A group moves only when every member still has its old or new binding
   * (so a customized or disabled shortcut keeps the whole group as it is)
   * and no other shortcut already uses one of the new bindings.
   */
  applyArcGroups(data, groups) {
    const matches = (shortcut, binding) => {
      if (Array.isArray(binding[0])) {
        return binding.some(candidate => matches(shortcut, candidate));
      }
      const [key, modifiers] = binding;
      const normalize = value =>
        modifiers.ctrl && modifiers.shift && !modifiers.accel && !modifiers.meta
          ? KeyShortcut.SHIFTED_SYMBOLS[value] ?? value
          : value;
      return (
        !shortcut.getKeyCode() &&
        normalize(shortcut.getKeyName()) === normalize(key) &&
        shortcut.getModifiers().equals(nsKeyShortcutModifiers.fromObject(modifiers))
      );
    };

    for (const group of groups) {
      const members = group.map(([id]) =>
        data.find((shortcut) => shortcut.getID() === id),
      );
      if (
        members.some(
          (shortcut, index) =>
            !shortcut ||
            shortcut.isDisabled() ||
            (group[index][1] !== undefined &&
              shortcut.getAction() !== group[index][1]) ||
            (!matches(shortcut, group[index][2]) &&
              !matches(shortcut, group[index][3])),
        )
      ) {
        continue;
      }
      if (
        data.some(
          (shortcut) =>
            !members.includes(shortcut) &&
            !shortcut.isDisabled() &&
            // Internal keys (Firefox's Edit keys such as ⌘Z) are never bound
            // by Zen; editors handle them natively.
            !shortcut.isInternal() &&
            group.some(([, , , binding]) =>
              binding[0] && matches(shortcut, binding)
            ),
        )
      ) {
        continue;
      }
      for (let index = 0; index < members.length; index++) {
        const [key, modifiers] = group[index][3];
        members[index].setNewBinding(key);
        members[index].setModifiers(
          nsKeyShortcutModifiers.fromObject(modifiers),
        );
      }
    }
  }

  /**
   * Version 27: every Arc for macOS shortcut (Arc's menus and its Essential
   * Keyboard Shortcuts) that Zen did not have yet, moving the Zen defaults
   * that sat on Arc's keys. Customized, disabled or occupied shortcuts are
   * left alone, as in migrateArcMacDefaults.
   */
  migrateArcMacShortcuts27(data) {
    if (AppConstants.platform !== "macosx") {
      return;
    }
    const none = ["", {}];
    const added = [
      ["zen-reveal-sidebar", ZEN_COMPACT_MODE_SHORTCUTS_GROUP, "cmd_zenRevealSidebar", "zen-reveal-sidebar-shortcut"],
      ["zen-undo-close-tab", "windowAndTabManagement", "cmd_zenUndoOrReopenTab", "zen-undo-close-tab-shortcut"],
      ["zen-copy-url-quote", ZEN_OTHER_SHORTCUTS_GROUP, "cmd_zenCopyCurrentURLQuote", "zen-copy-url-quote-shortcut"],
      ["zen-jump-to-selection", "searchAndFind", "cmd_zenJumpToSelection", "zen-jump-to-selection-shortcut"],
      ["zen-find-and-replace", "searchAndFind", "cmd_zenFindAndReplace", "zen-find-and-replace-shortcut"],
      ["zen-paste-and-match-style", ZEN_OTHER_SHORTCUTS_GROUP, "cmd_zenPasteAndMatchStyle", "zen-paste-and-match-style-shortcut"],
      ["zen-minimize-all-windows", "windowAndTabManagement", "cmd_zenMinimizeAllWindows", "zen-minimize-all-windows-shortcut"],
      ["zen-toggle-toolbar", ZEN_OTHER_SHORTCUTS_GROUP, "cmd_zenToggleToolbar", "zen-toggle-toolbar-shortcut"],
      ["zen-format-bold", ZEN_OTHER_SHORTCUTS_GROUP, "cmd_zenFormatBold", "zen-format-bold-shortcut"],
      ["zen-format-italic", ZEN_OTHER_SHORTCUTS_GROUP, "cmd_zenFormatItalic", "zen-format-italic-shortcut"],
      ["zen-format-underline", ZEN_OTHER_SHORTCUTS_GROUP, "cmd_zenFormatUnderline", "zen-format-underline-shortcut"],
    ];
    for (const [id, group, action, l10nId] of added) {
      if (!data.some(shortcut => shortcut.getID() === id)) {
        data.push(
          new KeyShortcut(id, "", "", group, nsKeyShortcutModifiers.fromObject({}), action, l10nId)
        );
      }
    }

    // Developer tools first: they free ⇧⌘J and ⇧⌘L for Downloads and the
    // Library. A new profile has no developer shortcuts yet; it gets Arc's
    // from zenGetDefaultDevToolsShortcuts once DevTools adds its keyset.
    const versioner = nsZenKeyboardShortcutsVersioner;
    this.applyArcGroups(
      data,
      Object.keys(versioner.ARC_DEVTOOLS_BINDINGS).map(id => [
        [id, undefined, versioner.ARC_DEVTOOLS_PREVIOUS[id], versioner.ARC_DEVTOOLS_BINDINGS[id]],
      ])
    );

    const command = { accel: true };
    const commandShift = { accel: true, shift: true };
    const commandOption = { accel: true, alt: true };
    this.applyArcGroups(data, [
      // ⌘J jumps to the selection; Downloads moves to ⇧⌘J.
      [
        ["key_openDownloads", "Tools:Downloads", ["j", command], ["j", commandShift]],
        ["zen-jump-to-selection", "cmd_zenJumpToSelection", none, ["j", command]],
      ],
      // Library on ⇧⌘L.
      [["zen-library-toggle", "cmd_zenToggleLibrary", ["l", { alt: true, shift: true }], ["l", commandShift]]],
      // Capture on ⇧⌘2, Save Page As on ⇧⌘S.
      [
        ["key_screenshot", "Browser:Screenshot", ["s", commandShift], ["2", commandShift]],
        ["key_savePage", "Browser:SavePage", ["s", { accel: true, alt: true, shift: true }], ["s", commandShift]],
      ],
      // ⇧⌘D shows or hides the toolbar above the page.
      [
        ["addBookmarkAsKb", "Browser:AddBookmarkAs", ["d", commandShift], none],
        ["zen-toggle-toolbar", "cmd_zenToggleToolbar", none, ["d", commandShift]],
      ],
      // Blank Window on ⌃⌘N.
      [["zen-new-unsynced-window", "cmd_zenNewNavigatorUnsynced", ["p", commandShift], ["n", { accel: true, ctrl: true }]]],
      // ⌘B, ⌘I and ⌘U format text in editors, as in Arc.
      [
        ["viewBookmarksSidebarKb", undefined, ["b", command], none],
        ["zen-format-bold", "cmd_zenFormatBold", none, ["b", command]],
      ],
      [
        ["key_viewInfo", "View:PageInfo", ["i", command], none],
        ["zen-format-italic", "cmd_zenFormatItalic", none, ["i", command]],
      ],
      [
        ["key_viewSource", "View:PageSource", ["u", command], none],
        ["zen-format-underline", "cmd_zenFormatUnderline", none, ["u", command]],
      ],
      // ⌥⌘F is Find and Replace in Arc; Firefox's page find is the nearest.
      [
        ["key_search2", "Tools:Search", ["f", commandOption], none],
        ["zen-find-and-replace", "cmd_zenFindAndReplace", none, ["f", commandOption]],
      ],
      [["zen-reveal-sidebar", "cmd_zenRevealSidebar", none, [" ", { ctrl: true }]]],
      // ⌘Z reopens the last closed tab when no text field or editor has
      // something to undo (Arc's "Undo Archive Tab").
      [["zen-undo-close-tab", "cmd_zenUndoOrReopenTab", none, ["z", command]]],
      [["zen-copy-url-quote", "cmd_zenCopyCurrentURLQuote", none, ["c", { accel: true, ctrl: true, shift: true }]]],
      [["zen-paste-and-match-style", "cmd_zenPasteAndMatchStyle", none, ["v", commandShift]]],
      [["zen-minimize-all-windows", "cmd_zenMinimizeAllWindows", none, ["m", commandOption]]],
    ]);
  }

  // eslint-disable-next-line complexity
  migrate(data, version) {
    if (version < 1) {
      // Migrate from 0 to 1
      // Here, we do a complet reset of the shortcuts,
      // since nothing seems to work properly.
      data = nsZenKeyboardShortcutsLoader.zenGetDefaultShortcuts();
    }
    if (version < 2) {
      // Migrate from 1 to 2
      // In this new version, we are resolving the conflicts between
      //  shortcuts having keycode and key at the same time.
      // If there's both, we remove the keycodes.
      for (let shortcut of data) {
        if (shortcut.getKeyCode() && shortcut.getKeyName()) {
          shortcut.setNewBinding(shortcut.getKeyName());
        }
      }
      data.push(
        new KeyShortcut(
          "zen-pinned-tab-reset-shortcut",
          "",
          "",
          ZEN_OTHER_SHORTCUTS_GROUP,
          nsKeyShortcutModifiers.fromObject({}),
          "cmd_zenPinnedTabReset",
          "zen-pinned-tab-shortcut-reset"
        )
      );
    }
    if (version < 3) {
      // Migrate from 2 to 3
      // In this new version, there was this *really* annoying bug. Shortcuts
      //  detection for internal keys was not working properly, so every internal
      //  shortcut was being saved as a user-editable shortcut.
      // This migration will fix this issue.
      const defaultShortcuts =
        nsZenKeyboardShortcutsLoader.zenGetDefaultShortcuts();
      // Get the default shortcut, compare the id and set the internal flag if needed
      for (let shortcut of data) {
        for (let defaultShortcut of defaultShortcuts) {
          if (shortcut.getID() == defaultShortcut.getID()) {
            shortcut._modifyInternalAttribute(defaultShortcut.isInternal());
          }
        }
      }
    }
    if (version < 4) {
      // Migrate from 3 to 4
      // In this new version, we are just removing the 'zen-toggle-sidebar' shortcut
      //  since it's not used anymore.
      data = data.filter(shortcut => shortcut.getID() != "zen-toggle-sidebar");
    }
    if (version < 5) {
      // Migrate from 4 to 5
      // Here, we are adding the 'zen-toggle-sidebar' shortcut back, but with a new action
      data.push(
        new KeyShortcut(
          "zen-toggle-sidebar",
          "",
          "",
          ZEN_OTHER_SHORTCUTS_GROUP,
          nsKeyShortcutModifiers.fromObject({}),
          "cmd_zenToggleSidebar",
          "zen-sidebar-shortcut-toggle"
        )
      );
    }
    if (version < 6) {
      // Migrate from 5 to 6
      // In this new version, we add the "Copy URL" shortcut to the default shortcuts
      data.push(
        new KeyShortcut(
          "zen-copy-url",
          "C",
          "",
          ZEN_OTHER_SHORTCUTS_GROUP,
          nsKeyShortcutModifiers.fromObject({ accel: true, shift: true }),
          "cmd_zenCopyCurrentURL",
          "zen-text-action-copy-url-shortcut"
        )
      );
    }
    if (version < 7) {
      // Migrate from 6 to 7
      // In this new version, we add the devtools shortcuts
      const listener = event => {
        event.stopPropagation();

        const devToolsShortcuts =
          nsZenKeyboardShortcutsLoader.zenGetDefaultDevToolsShortcuts();
        gZenKeyboardShortcutsManager.updatedDefaultDevtoolsShortcuts(
          devToolsShortcuts
        );

        window.removeEventListener("zen-devtools-keyset-added", listener);
      };

      // We need to load after an event because the devtools keyset is not in the DOM yet
      // and we need to wait for it to be added.
      gZenKeyboardShortcutsManager._hasToLoadDefaultDevtools = true;
      window.addEventListener("zen-devtools-keyset-added", listener);
    }
    if (version < 8) {
      // Migrate from 7 to 8
      // In this new version, we add the "Copy URL as Markdown" shortcut to the default shortcuts
      data.push(
        new KeyShortcut(
          "zen-copy-url-markdown",
          "C",
          "",
          ZEN_OTHER_SHORTCUTS_GROUP,
          nsKeyShortcutModifiers.fromObject({
            accel: true,
            shift: true,
            alt: true,
          }),
          "cmd_zenCopyCurrentURLMarkdown",
          "zen-text-action-copy-url-markdown-shortcut"
        )
      );
    }
    if (version < 9) {
      // Migrate from version 8 to 9
      // Due to security concerns, replace "code:" actions with corresponding <command> IDs
      // we also remove 'zen-toggle-web-panel' since it's not used anymore
      data = data.filter(
        shortcut => shortcut.getID() != "zen-toggle-web-panel"
      );
      for (let shortcut of data) {
        if (shortcut.getAction()?.startsWith("code:")) {
          const id = shortcut.getID();

          // Map old shortcut IDs to new <command> IDs
          const commandMap = {
            "zen-compact-mode-toggle": "cmd_zenCompactModeToggle",
            "zen-compact-mode-show-sidebar": "cmd_zenCompactModeShowSidebar",
            "zen-workspace-forward": "cmd_zenWorkspaceForward",
            "zen-workspace-backward": "cmd_zenWorkspaceBackward",
            "zen-split-view-grid": "cmd_zenSplitViewGrid",
            "zen-split-view-vertical": "cmd_zenSplitViewVertical",
            "zen-split-view-horizontal": "cmd_zenSplitViewHorizontal",
            "zen-split-view-unsplit": "cmd_zenSplitViewUnsplit",
            "zen-copy-url": "cmd_zenCopyCurrentURL",
            "zen-copy-url-markdown": "cmd_zenCopyCurrentURLMarkdown",
            "zen-pinned-tab-reset-shortcut": "cmd_zenPinnedTabReset",
            "zen-toggle-sidebar": "cmd_zenToggleSidebar",
          };

          // Dynamically handle workspace switch shortcuts (zen-workspace-switch-1 to 10)
          if (id?.startsWith("zen-workspace-switch-")) {
            const num = id.replace("zen-workspace-switch-", "");
            commandMap[id] = `cmd_zenWorkspaceSwitch${num}`;
          }

          // Replace action if a corresponding command exists
          if (commandMap[id]) {
            shortcut._setAction(commandMap[id]);
          }
        }
      }
    }
    if (version < 10) {
      // Migrate from version 9 to 10
      // 1) Add the new pin/unpin tab toggle shortcut with Ctrl+Shift+D
      data.push(
        new KeyShortcut(
          "zen-toggle-pin-tab",
          "D",
          "",
          ZEN_OTHER_SHORTCUTS_GROUP,
          nsKeyShortcutModifiers.fromObject({ accel: true, shift: true }),
          "cmd_zenTogglePinTab",
          "zen-toggle-pin-tab-shortcut"
        )
      );

      // 2) Add shortcut to expand Glance into a full tab: Default Accel+O
      data.push(
        new KeyShortcut(
          "zen-glance-expand",
          "O",
          "",
          ZEN_OTHER_SHORTCUTS_GROUP,
          nsKeyShortcutModifiers.fromObject({ accel: true }),
          "cmd_zenGlanceExpand",
          ""
        )
      );
    }

    if (version < 11) {
      // Migrate from version 10 to 11
      data.push(
        new KeyShortcut(
          "zen-new-empty-split-view",
          "*",
          "",
          ZEN_SPLIT_VIEW_SHORTCUTS_GROUP,
          nsKeyShortcutModifiers.fromObject({ accel: true, shift: true }),
          "cmd_zenNewEmptySplit",
          "zen-new-empty-split-view-shortcut"
        )
      );
    }

    if (version < 12) {
      // Hard-remove deprecated or conflicting defaults regardless of version
      // - Remove the built-in "Open File" keybinding; menu item remains available
      // - Remove default "Bookmark All Tabs" keybinding (Ctrl+Shift+D) to avoid conflict
      // - Remove "Stop" keybinding to avoid conflict with Firefox's built-in binding
      const shouldBeEmptyShortcuts = [
        "openFileKb",
        "bookmarkAllTabsKb",
        "key_stop",
      ];
      for (let shortcut of data) {
        if (shouldBeEmptyShortcuts.includes(shortcut.getID?.())) {
          shortcut.shouldBeEmpty = true;
        }
      }

      // Also remove zen-compact-mode-show-toolbar
      data = data.filter(
        shortcut => shortcut.getID() != "zen-compact-mode-show-toolbar"
      );
    }

    if (version < 13) {
      // Migrate from version 12 to 13
      // Add shortcut to close all unpinned tabs: Default Accel+Shift+K
      data.push(
        new KeyShortcut(
          "zen-close-all-unpinned-tabs",
          "K",
          "",
          ZEN_WORKSPACE_SHORTCUTS_GROUP,
          nsKeyShortcutModifiers.fromObject({ accel: true, shift: true }),
          "cmd_zenCloseUnpinnedTabs",
          "zen-close-all-unpinned-tabs-shortcut"
        )
      );
    }

    if (version < 15) {
      // Migrate from version 13 to 14
      // Add shortcut to open a new unsynced window: Default accelt+shift+N
      data.push(
        new KeyShortcut(
          "zen-new-unsynced-window",
          "N",
          "",
          ZEN_OTHER_SHORTCUTS_GROUP,
          nsKeyShortcutModifiers.fromObject({ accel: true, shift: true }),
          "cmd_zenNewNavigatorUnsynced",
          "zen-new-unsynced-window-shortcut"
        )
      );
      // Also, change the default for new empty split from + to * on mac
      // and disable the "Restore closed window" shortcut by default due to conflicts
      let emptySplitFound = false,
        undoCloseWindowFound = false;
      for (let shortcut of data) {
        if (
          shortcut.getID() == "zen-new-empty-split-view" &&
          AppConstants.platform == "macosx"
        ) {
          if (shortcut.getKeyName() == "+") {
            shortcut.setNewBinding("*");
          }
          emptySplitFound = true;
        } else if (shortcut.getID() == "key_undoCloseWindow") {
          shortcut.shouldBeEmpty = true;
          shortcut.setDisabled(true);
          undoCloseWindowFound = true;
        }
        if (emptySplitFound && undoCloseWindowFound) {
          break;
        }
      }
    }

    if (version < 16) {
      // Migrate from version 14 to 16.
      // We move the action for "toggle compact mode" to "cmd_toggleCompactModeIgnoreHover"
      for (let shortcut of data) {
        if (shortcut.getID() == "zen-compact-mode-toggle") {
          shortcut._setAction("cmd_toggleCompactModeIgnoreHover");
          break;
        }
      }
    }

    if (version < 17) {
      // Migrate from version 16 to 17.
      // Add shortcut to Duplicate Tab
      data.push(
        new KeyShortcut(
          "zen-duplicate-tab",
          "",
          "",
          "windowAndTabManagement",
          nsKeyShortcutModifiers.fromObject({}),
          "cmd_zenDuplicateTab",
          "zen-duplicate-tab-shortcut"
        )
      );
    }

    if (version < 18) {
      // Migrate from version 17 to 18.
      // Add shortcut to Create New Workspace (unbound by default)
      data.push(
        new KeyShortcut(
          "zen-workspace-create",
          "",
          "",
          ZEN_WORKSPACE_SHORTCUTS_GROUP,
          nsKeyShortcutModifiers.fromObject({}),
          "cmd_zenOpenWorkspaceCreation",
          "zen-workspace-shortcut-create"
        )
      );
    }

    if (version < 19) {
      // Migrate from version 18 to 19.
      // Disable "key_duplicateTab" since we already had "cmd_zenDuplicateTab" before Firefox 151.
      for (let shortcut of data) {
        if (shortcut.getID() == "key_duplicateTab") {
          shortcut.shouldBeEmpty = true;
          shortcut.setDisabled(true);
          break;
        }
      }
    }

    if (version < 20) {
      // Migrate from version 19 to 20.
      // - Disable "key_addTabSplitView" and "key_separateTabSplitView"
      // since we already had "cmd_zenNewEmptySplit" and "cmd_zenSplitViewUnsplit" before Firefox 153.
      // - Disable firefox's "viewOpenTabsSidebarKb" as it depends on firefox's native sidebar feature
      const shouldBeDisabledShortcuts = [
        "key_addTabSplitView",
        "key_separateTabSplitView",
        "viewOpenTabsSidebarKb",
      ];
      for (let shortcut of data) {
        if (shouldBeDisabledShortcuts.includes(shortcut.getID())) {
          shortcut.shouldBeEmpty = true;
          shortcut.setDisabled(true);
        }
      }
    }

    if (version < 21) {
      // Migrate from version 20 to 21.
      // Add shortcut to toggle the library
      data.push(
        new KeyShortcut(
          "zen-library-toggle",
          "L",
          "",
          ZEN_OTHER_SHORTCUTS_GROUP,
          nsKeyShortcutModifiers.fromObject({ alt: true, shift: true }),
          "cmd_zenToggleLibrary",
          "zen-library-shortcut-toggle"
        )
      );
    }

    if (version < 22) {
      // Migrate from version 21 to 22.
      // Add shortcut to open a little window: Default Accel+Alt+N (Arc's Little Arc)
      data.push(
        new KeyShortcut(
          "zen-new-little-window",
          "N",
          "",
          ZEN_OTHER_SHORTCUTS_GROUP,
          nsKeyShortcutModifiers.fromObject({ accel: true, alt: true }),
          "cmd_zenNewLittleWindow",
          "zen-new-little-window-shortcut"
        )
      );
    }

    if (version < 23) {
      // Migrate from version 22 to 23.
      // Previous and next tab in sidebar order: Default Accel+Alt+Up/Down (Arc).
      for (const [id, keycode, command] of [
        ["zen-tab-previous", "VK_UP", "cmd_zenSelectPreviousTab"],
        ["zen-tab-next", "VK_DOWN", "cmd_zenSelectNextTab"],
      ]) {
        data.push(
          new KeyShortcut(
            id,
            "",
            keycode,
            ZEN_OTHER_SHORTCUTS_GROUP,
            nsKeyShortcutModifiers.fromObject({ accel: true, alt: true }),
            command,
            `${id}-shortcut`
          )
        );
      }
      // Focus split view pane N: Default Ctrl+Shift+N (Arc)
      for (let pane = 1; pane <= 4; pane++) {
        data.push(
          new KeyShortcut(
            `zen-split-view-focus-${pane}`,
            String(pane),
            "",
            ZEN_SPLIT_VIEW_SHORTCUTS_GROUP,
            nsKeyShortcutModifiers.fromObject({ ctrl: true, shift: true }),
            `cmd_zenSplitViewFocus${pane}`,
            `zen-split-view-shortcut-focus-${pane}`
          )
        );
      }
    }

    // The first Easel draft also used version 24 before the Arc shortcut
    // migration shipped. Identify that draft without rerunning defaults for
    // ordinary version-24 profiles, whose user edits must remain untouched.
    const easelDraft24 =
      version === 24 &&
      data.some(shortcut => shortcut.getID() === "zen-new-easel") &&
      !data.some(shortcut => shortcut.getID() === "zen-split-view-close-pane");
    if (version < 24 || easelDraft24) {
      if (
        AppConstants.platform === "macosx" &&
        !data.some(shortcut => shortcut.getID() === "zen-split-view-close-pane")
      ) {
        data.push(
          new KeyShortcut(
            "zen-split-view-close-pane", "", "", ZEN_SPLIT_VIEW_SHORTCUTS_GROUP,
            nsKeyShortcutModifiers.fromObject({}), "cmd_zenSplitViewClosePane",
            "zen-split-view-shortcut-close-pane"
          )
        );
      }
      this.migrateArcMacDefaults(data);
    }
    if (version < 25 && !data.some(shortcut => shortcut.getID() === "zen-new-easel")) {
      const modifiers = nsKeyShortcutModifiers.fromObject({ ctrl: true, shift: true });
      const occupied = data.some(shortcut =>
        !shortcut.isDisabled() &&
        !shortcut.getKeyCode() &&
        shortcut.getKeyName().toLowerCase() === "e" &&
        shortcut.getModifiers().equals(modifiers)
      );
      data.push(
        new KeyShortcut(
          "zen-new-easel", occupied ? "" : "E", "", ZEN_OTHER_SHORTCUTS_GROUP,
          occupied ? nsKeyShortcutModifiers.fromObject({}) : modifiers,
          "cmd_zenNewEasel", "zen-new-easel-shortcut"
        )
      );
    }

    if (version < 26 && AppConstants.platform === "macosx") {
      // Store the base key that Arc displays. XUL still receives "+" through
      // replaceWithChild's Control+Shift normalization; the physical binding
      // is unchanged. Leave customized, cleared and disabled shortcuts alone.
      const split = data.find(shortcut =>
        shortcut.getID() === "zen-new-empty-split-view" &&
        shortcut.getAction() === "cmd_zenNewEmptySplit"
      );
      if (split && !split.isDisabled() && !split.getKeyCode() &&
          split.getKeyName() === "+" &&
          split.getModifiers().equals(nsKeyShortcutModifiers.fromObject({ctrl: true, shift: true}))) {
        split.setNewBinding("=");
      }
    }
    if (version < 27) {
      this.migrateArcMacShortcuts27(data);
    }

    return data;
  }
}

window.gZenKeyboardShortcutsManager = {
  loader: new nsZenKeyboardShortcutsLoader(),
  _hasToLoadDevtools: false,
  _inlineCommands: [],

  beforeInit() {
    if (!this.inBrowserView) {
      return;
    }
    // Create the main keyset before calling the async init function,
    // This is because other browser-sets needs this element and the JS event
    //  handled wont wait for the async function to finish.
    void this.getZenKeyset();

    this._hasCleared = Services.prefs.getBoolPref(
      "zen.keyboard.shortcuts.disable-mainkeyset-clear",
      false
    );
    window.addEventListener(
      "zen-devtools-keyset-added",
      this._hasAddedDevtoolShortcuts.bind(this)
    );

    this.init();
  },

  async init() {
    if (this.inBrowserView) {
      const loadedShortcuts = await this._loadSaved();

      this._currentShortcutList =
        this.versioner.fixedKeyboardShortcuts(loadedShortcuts);
      this._applyShortcuts();

      await this._saveShortcuts();
      window.dispatchEvent(
        new Event("ZenKeyboardShortcutsReady", { bubbles: true })
      );
    }
  },

  get inBrowserView() {
    return window.location.href == "chrome://browser/content/browser.xhtml";
  },

  async _loadSaved() {
    var innerLoad = async () => {
      let data = await this.loader.load();
      if (!data || !data.length) {
        return null;
      }

      try {
        return KeyShortcut.parseFromSaved(data);
      } catch (e) {
        console.error(
          "Zen CKS: Error parsing saved shortcuts. Resetting to defaults...",
          e
        );
        gNotificationBox.appendNotification(
          "zen-shortcuts-corrupted",
          {
            label: { "l10n-id": "zen-shortcuts-corrupted" },
            image:
              "chrome://browser/skin/notification-icons/persistent-storage-blocked.svg",
            priority: gNotificationBox.PRIORITY_WARNING_HIGH,
          },
          []
        );
        return null;
      }
    };

    const loadedShortcuts = await innerLoad();
    this.versioner = new nsZenKeyboardShortcutsVersioner(loadedShortcuts);
    return loadedShortcuts;
  },

  getZenKeyset(browser = window) {
    if (!browser.gZenKeyboardShortcutsManager._zenKeyset) {
      const existingKeyset = browser.document.getElementById(ZEN_KEYSET_ID);
      if (existingKeyset) {
        browser.gZenKeyboardShortcutsManager._zenKeyset = existingKeyset;
        return browser.gZenKeyboardShortcutsManager._zenKeyset;
      }

      throw new Error("Zen keyset not found");
    }
    return browser.gZenKeyboardShortcutsManager._zenKeyset;
  },

  getZenDevtoolsKeyset() {
    // note: we use `this` here because we are in the context of the browser
    if (!this._zenDevtoolsKeyset) {
      const id = `zen-${ZEN_DEVTOOLS_KEYSET_ID}`;
      const existingKeyset = document.getElementById(id);
      if (existingKeyset) {
        this._zenDevtoolsKeyset = existingKeyset;
        return existingKeyset;
      }

      this._zenDevtoolsKeyset = document.createXULElement("keyset");
      this._zenDevtoolsKeyset.id = id;

      const mainKeyset = document.getElementById(ZEN_DEVTOOLS_KEYSET_ID);
      mainKeyset.before(this._zenDevtoolsKeyset);
    }
    return this._zenDevtoolsKeyset;
  },

  clearMainKeyset(element) {
    if (this._hasCleared) {
      return;
    }
    this._hasCleared = true;
    const children = element.children;
    for (let i = children.length - 1; i >= 0; i--) {
      const key = children[i];
      if (key.getAttribute("internal") == "true") {
        continue;
      }
      key.remove();
    }

    // Restore the keyset, https://searchfox.org/mozilla-central/rev/a59018f9ff34170810b43e12bf6f09a1512de7ab/dom/events/GlobalKeyListener.cpp#478
    // eslint-disable-next-line no-shadow
    const parent = element.parentElement;
    element.remove();
    parent.prepend(element);
  },

  async updatedDefaultDevtoolsShortcuts(shortcuts) {
    this._hasToLoadDefaultDevtools = false;
    this._currentShortcutList = this._currentShortcutList.concat(shortcuts);
    await this._saveShortcuts();
    this._hasAddedDevtoolShortcuts();
  },

  _hasAddedDevtoolShortcuts() {
    if (this._hasToLoadDevtools || this._hasToLoadDefaultDevtools) {
      return;
    }
    this._hasToLoadDevtools = true;
    this.triggerShortcutRebuild();
  },

  _applyShortcuts() {
    for (const browser of nsZenMultiWindowFeature.browsers) {
      let mainKeyset = browser.document.getElementById(ZEN_MAIN_KEYSET_ID);
      if (!mainKeyset) {
        throw new Error("Main keyset not found");
      }
      browser.gZenKeyboardShortcutsManager.clearMainKeyset(mainKeyset);

      const keyset = this.getZenKeyset(browser);
      keyset.innerHTML = "";

      for (let key of this._currentShortcutList) {
        // Developer tools keys are rebound in place on DevTools' own <key>
        // elements, which carry its listeners. A plain copy here would take
        // the keystroke first and do nothing.
        if (key.isInternal() || key.getGroup() == "devTools") {
          continue;
        }
        let child = key.toXHTMLElement(browser);
        keyset.appendChild(child);
      }

      this._applyDevtoolsShortcuts(browser);
      mainKeyset.after(keyset);
    }
  },

  _applyDevtoolsShortcuts(browser) {
    if (!browser.gZenKeyboardShortcutsManager?._hasToLoadDevtools) {
      return;
    }
    let devtoolsKeyset =
      browser.gZenKeyboardShortcutsManager.getZenDevtoolsKeyset(browser);
    for (let key of this._currentShortcutList) {
      if (key.getGroup() != "devTools") {
        continue;
      }
      if (
        nsZenKeyboardShortcutsLoader.IGNORED_DEVTOOLS_SHORTCUTS.includes(
          key.getID()
        )
      ) {
        continue;
      }
      const originalKey = browser.document.getElementById(key.getID());
      // We do not want to remove and create a new key in these cases,
      // because it will lose the event listeners.
      key.replaceWithChild(originalKey);
      // Move the key to the main keyset if it's not there, this is because
      //  changing modifiers will not work if they are under the devtools keyset
      //  for some really weird reason.
      if (originalKey.parentElement.id === ZEN_DEVTOOLS_KEYSET_ID) {
        devtoolsKeyset.prepend(originalKey);
      }
    }

    const originalDevKeyset = browser.document.getElementById(
      ZEN_DEVTOOLS_KEYSET_ID
    );
    originalDevKeyset.after(devtoolsKeyset);
  },

  async resetAllShortcuts() {
    await this.loader.remove();
    Services.prefs.clearUserPref("zen.keyboard.shortcuts.version");
  },

  async _saveShortcuts() {
    let json = [];
    for (const shortcut of this._currentShortcutList) {
      json.push(shortcut.toJSONForm());
    }

    await this.loader.save(this.versioner.getVersionedData(json));
  },

  triggerShortcutRebuild() {
    this._applyShortcuts();
  },

  async setShortcut(action, shortcut, modifiers) {
    if (!action) {
      throw new Error("Action cannot be null");
    }

    // Unsetting shortcut
    for (let targetShortcut of this._currentShortcutList) {
      if (targetShortcut.getID() != action) {
        continue;
      }
      if (!shortcut && !modifiers) {
        targetShortcut.clearKeybind();
      } else {
        targetShortcut.setNewBinding(shortcut);
        targetShortcut.setModifiers(modifiers);
      }
    }

    await this._saveShortcuts();
    this.triggerShortcutRebuild();
  },

  async getModifiableShortcuts() {
    let rv = [];

    if (!this._currentShortcutList) {
      this._currentShortcutList = await this._loadSaved();
    }

    for (let shortcut of this._currentShortcutList) {
      if (shortcut.isUserEditable()) {
        rv.push(shortcut);
      }
    }

    return rv;
  },

  checkForConflicts(shortcut, modifiers, id) {
    const realShortcut = shortcut.toLowerCase();
    for (let targetShortcut of this._currentShortcutList) {
      if (targetShortcut.getID() == id) {
        continue;
      }

      const keyNameOrCode = targetShortcut.getKeyNameOrCode();
      const key = REVERSE_KEYCODE_MAP[keyNameOrCode] ?? keyNameOrCode;
      if (
        targetShortcut.getModifiers().equals(modifiers) &&
        key?.toLowerCase() == realShortcut
      ) {
        return {
          hasConflicts: true,
          conflictShortcut: targetShortcut,
        };
      }
    }

    return {
      hasConflicts: false,
    };
  },

  getShortcutFromCommand(command) {
    for (let targetShortcut of this._currentShortcutList) {
      if (targetShortcut.getAction() == command) {
        return targetShortcut;
      }
    }
    return null;
  },

  /**
   * Get the shortcut as a display format for a given action/command.
   *
   * @param {string} command The action/command to search for
   * @returns {string|null} The shortcut as a string or null if not found
   */
  getShortcutDisplayFromCommand(command) {
    if (!command) {
      return null;
    }
    const shortcut = this.getShortcutFromCommand(command);
    if (shortcut) {
      return shortcut.toDisplayString();
    }
    return null;
  },

  getKeyDisplay(shortcut) {
    if (shortcut == "") {
      return "";
    }

    let key = shortcut;
    let keycode = "";
    for (let kc of Object.keys(KEYCODE_MAP)) {
      if (kc == shortcut.toUpperCase()) {
        keycode = KEYCODE_MAP[kc];
        key = "";
        break;
      }
    }

    return KeyShortcut.keyToDisplayString(key, keycode);
  },
};
