import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const source = readFileSync(
  new URL("../../src/zen/kbs/ZenKeyboardShortcuts.mjs", import.meta.url),
  "utf8",
)
  .replace(/^import .*;\n/m, "")
  .replace(/^export /gm, "");
const defaults = [
  [
    "zen-toggle-pin-tab",
    "d",
    { accel: true, shift: true },
    "cmd_zenTogglePinTab",
  ],
  ["addBookmarkAsKb", "d", { accel: true }, "Browser:AddBookmarkAs"],
  [
    "key_privatebrowsing",
    "p",
    { accel: true, shift: true },
    "Tools:PrivateBrowsing",
  ],
  [
    "zen-new-unsynced-window",
    "n",
    { accel: true, shift: true },
    "cmd_zenNewNavigatorUnsynced",
  ],
  [
    "zen-split-view-vertical",
    "v",
    { accel: true, alt: true },
    "cmd_zenSplitViewVertical",
  ],
  [
    "zen-new-empty-split-view",
    "*",
    { accel: true, shift: true },
    "cmd_zenNewEmptySplit",
  ],
  [
    "zen-split-view-unsplit",
    "u",
    { accel: true, alt: true },
    "cmd_zenSplitViewUnsplit",
  ],
];
function fixture(platform = "macosx", initialVersion = 23) {
  let version = initialVersion;
  const context = vm.createContext({
    window: {},
    AppConstants: { platform },
    console,
    Services: {
      prefs: {
        getIntPref: () => version,
        setIntPref: (_, v) => {
          version = v;
        },
      },
    },
  });
  vm.runInContext(source, context);
  const api = vm.runInContext(
    "({KeyShortcut, nsKeyShortcutModifiers, nsZenKeyboardShortcutsVersioner})",
    context,
  );
  const make = (id, key, mods, action = id) =>
    new api.KeyShortcut(
      id,
      key,
      "",
      "other",
      api.nsKeyShortcutModifiers.fromObject(mods),
      action,
      "",
    );
  const data = defaults.map((row) => make(...row));
  const versioner = new api.nsZenKeyboardShortcutsVersioner();
  const byId = (id) => data.find((s) => s.getID() === id);
  // Version 27 adds Arc's remaining shortcuts; these tests cover the earlier
  // migrations, so they compare only the shortcuts those migrations touch.
  const covered = new Set([...defaults.map(([id]) => id), "zen-split-view-close-pane", "zen-new-easel"]);
  const snapshot = () =>
    JSON.stringify(data.filter(s => covered.has(s.getID())).map((s) => s.toJSONForm()));
  return {
    data,
    byId,
    make,
    restore: saved => api.KeyShortcut.parseFromSaved(saved),
    snapshot,
    versioner,
    get version() {
      return version;
    },
  };
}

test("upgrades stock macOS bindings as conflict-free pairs and persists version 27", () => {
  const f = fixture();
  f.versioner.migrateIfNeeded(f.data);
  assert.equal(f.version, 27);
  const expected = {
    "zen-toggle-pin-tab": "⌘ D",
    // Version 27 gives ⇧⌘D to Arc's Show Toolbar and ⇧⌘P's Blank Window
    // moves to Arc's ⌃⌘N.
    addBookmarkAsKb: "",
    key_privatebrowsing: "⌘ ⇧ N",
    "zen-new-unsynced-window": "⌃ ⌘ N",
    "zen-split-view-vertical": "⌘ ⌥ V",
    "zen-new-empty-split-view": "⌃ ⇧ =",
    "zen-split-view-unsplit": "",
    "zen-split-view-close-pane": "⌃ ⇧ -",
    "zen-new-easel": "⌃ ⇧ E",
  };
  for (const [id, display] of Object.entries(expected))
    assert.equal(f.byId(id).toDisplayString(), display);
  const bound = f.data.map(s => s.toDisplayString()).filter(Boolean);
  assert.equal(new Set(bound).size, bound.length);
  const after = f.snapshot();
  f.versioner.migrateIfNeeded(f.data);
  assert.equal(f.snapshot(), after);
});

test("saved and customized address shortcuts execute in chrome without changing their binding", () => {
  for (const platform of ["macosx", "linux", "win"]) {
    const f = fixture(platform);
    for (const [key, modifiers] of [["l", { accel: true }], ["j", { ctrl: true, alt: true }]]) {
      const saved = f.make("focusURLBar", key, modifiers, "Browser:OpenLocation").toJSONForm();
      assert.equal(saved.reserved, false);
      const [shortcut] = f.restore([saved]);
      const attributes = new Map();
      shortcut.replaceWithChild({
        setAttribute: (name, value) => attributes.set(name, value),
        removeAttribute: name => attributes.delete(name),
      });
      assert.equal(shortcut.isReserved(), true);
      assert.equal(attributes.get("reserved"), true);
      assert.equal(attributes.get("key"), key);
      assert.equal(attributes.get("modifiers"), shortcut.getModifiers().toString());
      assert.equal(attributes.get("command"), "Browser:OpenLocation");
      assert.equal(JSON.stringify(shortcut.toJSONForm()), JSON.stringify(saved));
    }
  }
});

test("reserving the address command preserves disabled shortcuts and unrelated commands", () => {
  const f = fixture();
  const address = f.make("focusURLBar", "l", { accel: true }, "Browser:OpenLocation");
  address.setDisabled(true);
  const attributes = new Map();
  address.replaceWithChild({
    setAttribute: (name, value) => attributes.set(name, value),
    removeAttribute: name => attributes.delete(name),
  });
  assert.equal(attributes.get("disabled"), true);
  assert.equal(attributes.get("reserved"), true);
  assert.equal(f.make("focusURLBar", "l", { accel: true }, "customCommand").isReserved(), false);
  const saved = f.make("custom", "j", { accel: true }, "customCommand").toJSONForm();
  saved.reserved = true;
  assert.equal(f.restore([saved])[0].isReserved(), true);
});

test("customized or disabled members preserve their coupled shortcuts", () => {
  for (const mode of ["custom", "disabled", "action"]) {
    const f = fixture(),
      pin = f.byId("zen-toggle-pin-tab");
    if (mode === "custom") pin.setNewBinding("k");
    if (mode === "disabled") pin.setDisabled(true);
    if (mode === "action") pin._setAction("customCommand");
    const before = JSON.stringify(
      f.data.slice(0, 2).map((s) => s.toJSONForm()),
    );
    f.versioner.migrateIfNeeded(f.data);
    assert.equal(
      JSON.stringify(f.data.slice(0, 2).map((s) => s.toJSONForm())),
      before,
    );
    assert.equal(f.byId("key_privatebrowsing").toDisplayString(), "⌘ ⇧ N");
  }
});

test("a custom destination conflict preserves both members, including meta aliases", () => {
  const f = fixture();
  f.data.push(f.make("custom", "n", { meta: true, shift: true }));
  f.versioner.migrateIfNeeded(f.data);
  assert.equal(f.byId("key_privatebrowsing").toDisplayString(), "⌘ ⇧ P");
  assert.equal(f.byId("zen-new-unsynced-window").toDisplayString(), "⌘ ⇧ N");
  assert.equal(f.byId("zen-toggle-pin-tab").toDisplayString(), "⌘ D");
});

test("already configured Arc bindings remain intact", () => {
  const f = fixture();
  f.versioner.migrateIfNeeded(f.data);
  const before = f.snapshot();
  f.versioner.migrateIfNeeded(f.data);
  assert.equal(f.snapshot(), before);
});

test("a missing pair member cannot leave a partial shortcut swap", () => {
  const f = fixture();
  f.data.splice(f.data.indexOf(f.byId("addBookmarkAsKb")), 1);
  f.versioner.migrateIfNeeded(f.data);
  assert.equal(f.byId("zen-toggle-pin-tab").toDisplayString(), "⌘ ⇧ D");
});

test("non-macOS profiles keep their existing shortcuts", () => {
  for (const platform of ["linux", "win"]) {
    const f = fixture(platform),
      before = f.snapshot();
    f.versioner.migrateIfNeeded(f.data);
    assert.equal(JSON.stringify(JSON.parse(f.snapshot()).filter(s => s.id !== "zen-new-easel")), before);
    assert.equal(f.byId("zen-new-easel").toDisplayString(), "Ctrl+⇧+E");
    assert.equal(f.version, 27);
  }
});

test("repairs the earlier overlay that incorrectly split neighboring tabs", () => {
  const f = fixture();
  f.byId("zen-split-view-vertical").setNewBinding("+");
  // Use the real modifier class through a temporary Ctrl+Shift binding.
  const controlShift = f
    .make("temporary", "+", { ctrl: true, shift: true })
    .getModifiers();
  f.byId("zen-split-view-vertical").setModifiers(controlShift);
  f.versioner.migrateIfNeeded(f.data);
  assert.equal(f.byId("zen-split-view-vertical").toDisplayString(), "⌘ ⌥ V");
  assert.equal(f.byId("zen-new-empty-split-view").toDisplayString(), "⌃ ⇧ =");
});

test("macOS Shift punctuation registers the produced key without changing its label", () => {
  const f = fixture();
  f.versioner.migrateIfNeeded(f.data);
  const shortcut = f.byId("zen-split-view-close-pane");
  const attributes = new Map();
  shortcut.replaceWithChild({
    setAttribute: (key, value) => attributes.set(key, value),
    removeAttribute: (key) => attributes.delete(key),
  });
  assert.equal(attributes.get("key"), "_");
  assert.equal(attributes.get("modifiers"), "control,shift");
  assert.equal(shortcut.getKeyName(), "-");
  assert.equal(shortcut.toDisplayString(), "⌃ ⇧ -");
  const emit = (key, mods) => {
    f.make("custom", key, mods).replaceWithChild({
      setAttribute: (name, value) => attributes.set(name, value),
      removeAttribute: (name) => attributes.delete(name),
    });
    return [attributes.get("key"), attributes.get("modifiers")];
  };
  // Cocoa delivers ⇧⌘- as "_" and ⇧⌘2 as "@"; the base key never matches.
  assert.deepEqual(emit("-", { accel: true, shift: true }), ["_", "accel,shift"]);
  assert.equal(emit("-", { meta: true, shift: true })[0], "_");
  assert.deepEqual(emit("2", { accel: true, shift: true }), ["@", "accel,shift"]);
  assert.deepEqual(emit("/", { accel: true, shift: true }), ["?", "accel,shift"]);
  // Without Shift, with Option, or for letters, the base key is registered.
  assert.equal(emit("-", { ctrl: true })[0], "-");
  assert.equal(emit("]", { accel: true, alt: true, shift: true })[0], "]");
  assert.equal(emit("s", { accel: true, shift: true })[0].toLowerCase(), "s");
});


test("a shifted-symbol destination conflict preserves the existing command", () => {
  const f = fixture();
  f.data.push(f.make("custom", "_", {ctrl:true,shift:true}));
  f.versioner.migrateIfNeeded(f.data);
  assert.equal(f.byId("zen-split-view-unsplit").toDisplayString(), "⌘ ⌥ U");
});


test("stock page-source alias does not prevent the distinct close-pane shortcut", () => {
  const f = fixture();
  f.data.push(f.make("key_viewSourceSafari", "u", {accel:true,alt:true}, "View:PageSource"));
  f.versioner.migrateIfNeeded(f.data);
  assert.equal(f.byId("zen-split-view-close-pane").toDisplayString(), "⌃ ⇧ -");
  assert.equal(f.byId("zen-split-view-unsplit").toDisplayString(), "");
  assert.equal(f.byId("key_viewSourceSafari").toDisplayString(), "⌘ ⌥ U");
});


test("version 24 upgrades add Easel without resetting later user shortcut edits", () => {
  const f = fixture("macosx", 24);
  f.data.push(f.make("zen-split-view-close-pane", "-", {ctrl:true,shift:true}, "cmd_zenSplitViewClosePane"));
  const before = f.snapshot();
  f.versioner.migrateIfNeeded(f.data);
  assert.equal(JSON.stringify(JSON.parse(f.snapshot()).filter(s => s.id !== "zen-new-easel")), before);
  assert.equal(f.byId("zen-new-easel").toDisplayString(), "⌃ ⇧ E");
  assert.equal(f.version, 27);
});

test("old Easel draft version 24 receives Arc defaults and retains its Easel customization", () => {
  const f = fixture("macosx", 24);
  f.data.push(f.make("zen-new-easel", "j", {ctrl:true,shift:true}, "cmd_zenNewEasel"));
  f.versioner.migrateIfNeeded(f.data);
  assert.equal(f.byId("zen-toggle-pin-tab").toDisplayString(), "⌘ D");
  assert.equal(f.byId("zen-split-view-close-pane").toDisplayString(), "⌃ ⇧ -");
  assert.equal(f.byId("zen-new-easel").toDisplayString(), "⌃ ⇧ J");
  assert.equal(f.data.filter(s => s.getID() === "zen-new-easel").length, 1);
});

test("Easel shortcut migration preserves an occupied user binding", () => {
  const f = fixture("macosx", 24);
  f.data.push(f.make("custom", "E", {ctrl:true,shift:true}));
  f.versioner.migrateIfNeeded(f.data);
  assert.equal(f.byId("custom").toDisplayString(), "⌃ ⇧ E");
  assert.equal(f.byId("zen-new-easel").toDisplayString(), "");
});


test("version 26 shows the base split key without changing its physical shortcut", () => {
  const f = fixture("macosx", 25);
  const split = f.byId("zen-new-empty-split-view");
  split.setNewBinding("+");
  split.setModifiers(f.make("mods", "", {ctrl:true, shift:true}).getModifiers());
  const emitted = () => {
    const attrs = new Map();
    split.replaceWithChild({setAttribute:(k,v)=>attrs.set(k,v),removeAttribute:k=>attrs.delete(k)});
    return Object.fromEntries(attrs);
  };
  const before = emitted();
  f.versioner.migrateIfNeeded(f.data);
  assert.equal(split.toDisplayString(), "⌃ ⇧ =");
  assert.deepEqual(emitted(), before);
});

test("split label migration preserves non-default and disabled bindings", () => {
  for (const platform of ["macosx", "win", "linux"]) {
    for (const mode of ["differentKey", "differentModifiers", "disabled", "differentAction"]) {
      const f = fixture(platform, 25);
      let split = f.byId("zen-new-empty-split-view");
      if (mode === "differentAction") {
        f.data.splice(f.data.indexOf(split),1,split=f.make(split.getID(),"+",{ctrl:true,shift:true},"custom"));
      } else {
        split.setNewBinding(mode === "differentKey" ? "j" : "+");
        split.setModifiers(f.make("mods", "", mode === "differentModifiers" ? {alt:true} : {ctrl:true,shift:true}).getModifiers());
        if (mode === "disabled") split.setDisabled(true);
      }
      const before = split.toJSONForm();
      f.versioner.migrateIfNeeded(f.data);
      assert.deepEqual(split.toJSONForm(), before);
    }
  }
});

test("version 27 adds Arc's remaining macOS shortcuts and moves the Zen keys on them", () => {
  // A version-23 profile runs every Arc migration, 24 through 27.
  const f = fixture("macosx", 23);
  // Stock state of the keys that version 27 moves.
  const rows = [
    ["key_openDownloads", "j", { accel: true }, "Tools:Downloads"],
    ["zen-library-toggle", "l", { alt: true, shift: true }, "cmd_zenToggleLibrary"],
    ["key_screenshot", "s", { accel: true, shift: true }, "Browser:Screenshot"],
    ["key_savePage", "s", { accel: true, alt: true, shift: true }, "Browser:SavePage"],
    ["viewBookmarksSidebarKb", "b", { accel: true }, ""],
    ["key_viewInfo", "i", { accel: true }, "View:PageInfo"],
    ["key_viewSource", "u", { accel: true }, "View:PageSource"],
    ["key_search2", "f", { accel: true, alt: true }, "Tools:Search"],
    ["key_inspector", "l", { accel: true, alt: true }, ""],
    ["key_inspectorMac", "l", { accel: true, shift: true }, ""],
    ["key_webconsole", "k", { accel: true, alt: true }, ""],
    ["key_browserConsole", "j", { accel: true, shift: true }, ""],
    ["key_responsiveDesignMode", "m", { accel: true, alt: true }, ""],
  ];
  f.data.splice(0, f.data.length);
  f.data.push(...defaults.map(row => f.make(...row)), ...rows.map(row => f.make(...row)));
  f.versioner.migrateIfNeeded(f.data);
  assert.equal(f.version, 27);
  const expected = {
    "zen-jump-to-selection": "⌘ J",
    key_openDownloads: "⌘ ⇧ J",
    "zen-library-toggle": "⌘ ⇧ L",
    key_screenshot: "⌘ ⇧ 2",
    key_savePage: "⌘ ⇧ S",
    "zen-format-bold": "⌘ B",
    "zen-format-italic": "⌘ I",
    "zen-format-underline": "⌘ U",
    viewBookmarksSidebarKb: "",
    key_viewInfo: "",
    key_viewSource: "",
    "zen-find-and-replace": "⌘ ⌥ F",
    key_search2: "",
    key_inspector: "⌘ ⌥ C",
    key_inspectorMac: "",
    key_webconsole: "⌘ ⌥ J",
    key_browserConsole: "⌘ ⌥ ⇧ J",
    key_responsiveDesignMode: "⌘ ⌥ ⇧ M",
    "zen-minimize-all-windows": "⌘ ⌥ M",
    "zen-reveal-sidebar": "⌃ ␣",
    "zen-undo-close-tab": "⌘ Z",
    "zen-copy-url-quote": "⌃ ⌘ ⇧ C",
    "zen-paste-and-match-style": "⌘ ⇧ V",
  };
  for (const [id, display] of Object.entries(expected)) {
    assert.equal(f.byId(id).toDisplayString(), display, id);
  }
  // ⇧⌘2 reaches the keyset as "@", so that is the key that must be registered.
  const shot = new Map();
  f.byId("key_screenshot").replaceWithChild({
    setAttribute: (name, value) => shot.set(name, value),
    removeAttribute: (name) => shot.delete(name),
  });
  assert.equal(shot.get("key"), "@");
  assert.equal(f.byId("zen-toggle-pin-tab").toDisplayString(), "⌘ D");
  assert.equal(f.byId("zen-toggle-toolbar").toDisplayString(), "⌘ ⇧ D");
  assert.equal(f.byId("zen-new-unsynced-window").toDisplayString(), "⌃ ⌘ N");
  const bound = f.data.map(s => s.toDisplayString()).filter(Boolean);
  assert.deepEqual(bound.filter((d, i) => bound.indexOf(d) !== i), []);
});

test("version 27 leaves a customized or occupied shortcut and its partner alone", () => {
  const f = fixture("macosx", 26);
  f.data.splice(0, f.data.length);
  f.data.push(
    f.make("key_openDownloads", "j", { accel: true, alt: true, shift: true }, "Tools:Downloads"),
    f.make("key_screenshot", "s", { accel: true, shift: true }, "Browser:Screenshot"),
    f.make("key_savePage", "s", { accel: true, alt: true, shift: true }, "Browser:SavePage"),
    // Someone put their own command on ⌃Space.
    f.make("my-launcher", " ", { ctrl: true }, "cmd_mine"),
  );
  // Screenshot customized away from its default: Save Page As stays put.
  f.byId("key_screenshot").setNewBinding("x");
  f.versioner.migrateIfNeeded(f.data);
  assert.equal(f.byId("key_openDownloads").toDisplayString(), "⌘ ⌥ ⇧ J");
  assert.equal(f.byId("zen-jump-to-selection").toDisplayString(), "");
  assert.equal(f.byId("key_savePage").toDisplayString(), "⌘ ⌥ ⇧ S");
  assert.equal(f.byId("zen-reveal-sidebar").toDisplayString(), "");
  assert.equal(f.byId("my-launcher").toDisplayString(), "⌃ ␣");
});

test("non-macOS profiles get no version 27 shortcuts", () => {
  const f = fixture("linux", 26);
  f.versioner.migrateIfNeeded(f.data);
  assert.equal(f.version, 27);
  assert.equal(f.byId("zen-reveal-sidebar"), undefined);
  assert.equal(f.byId("zen-undo-close-tab"), undefined);
});
