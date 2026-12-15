// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

{
  const lazy = {};

  ChromeUtils.defineESModuleGetters(
    lazy,
    {
      ZenLibrary: "moz-src:///zen/library/ZenLibrary.mjs",
      ZenEasels: "chrome://browser/content/zen-easels/ZenEasels.mjs",
    },
    { global: "current" }
  );

  ChromeUtils.defineESModuleGetters(lazy, {
    ZenLiveFoldersManager:
      "resource:///modules/zen/ZenLiveFoldersManager.sys.mjs",
    ZenLittleWindow: "resource:///modules/zen/ZenLittleWindow.sys.mjs",
  });

  const ZEN_LIBRARY_TARGETS = {
    "Browser:ShowAllHistory": "history",
    key_gotoHistory: "history",
    "Tools:Downloads": "downloads",
  };

  const WORKSPACE_SWITCH_COMMAND_PREFIX = "cmd_zenWorkspaceSwitch";

  const IS_BROWSER_WINDOW =
    document.documentElement.getAttribute("windowtype") == "navigator:browser";

  /**
   * Handlers for the <command> elements of <commandset id="zenCommandSet">
   */
  const ZEN_COMMANDS = {
    // Compact mode
    cmd_zenCompactModeToggle: () => gZenCompactModeManager.toggle(),
    cmd_toggleCompactModeIgnoreHover: () => gZenCompactModeManager.toggle(true),
    cmd_zenCompactModeShowSidebar: () => gZenCompactModeManager.toggleSidebar(),

    // Spaces
    cmd_zenWorkspaceForward: () => gZenWorkspaces.changeWorkspaceShortcut(),
    cmd_zenWorkspaceBackward: () => gZenWorkspaces.changeWorkspaceShortcut(-1),
    cmd_zenChangeWorkspaceTab: event =>
      gZenWorkspaces.changeTabWorkspace(
        event.sourceEvent.target.getAttribute("zen-workspace-id")
      ),
    cmd_zenCtxDeleteWorkspace: event =>
      gZenWorkspaces.contextDeleteWorkspace(event),
    cmd_zenCtxShareWorkspace: () => gZenWorkspaces.contextShareWorkspace(),
    cmd_zenChangeWorkspaceName: event =>
      gZenWorkspaces.renameWorkspace(
        event?.sourceEvent?.target?.getAttribute("zen-workspace-id") || undefined
      ),
    cmd_zenChangeWorkspaceIcon: () => gZenWorkspaces.changeWorkspaceIcon(),
    cmd_zenManageWorkspaces: () => lazy.ZenLibrary.toggle("spaces"),
    cmd_zenWorkspaceNewFolder: event =>
      gZenWorkspaces.createFolderInWorkspace(
        event?.sourceEvent?.target?.getAttribute("zen-workspace-id") || undefined
      ),
    cmd_zenOpenWorkspaceCreation: () => gZenWorkspaces.openWorkspaceCreation(),
    cmd_zenCloseUnpinnedTabs: () => gZenWorkspaces.closeAllUnpinnedTabs(),
    cmd_zenTidyUnpinnedTabs: () => gZenWorkspaces.tidyUnpinnedTabs(),
    cmd_zenUnloadWorkspace: () => gZenWorkspaces.unloadWorkspace(),
    cmd_zenUnloadAllOtherWorkspace: () =>
      gZenWorkspaces.unloadAllOtherWorkspaces(),
    cmd_zenToggleSpaceLock: () => gZenWorkspaces.toggleSpaceLock(),
    cmd_zenLockSpacesNow: () => gZenWorkspaces.lockSpacesNow(),
    cmd_zenOpenSpaceRoutingSettings: () =>
      gZenSpaceRoutingManager.openSpaceRoutingDialog(window),

    // Split view
    cmd_zenSplitViewGrid: () => gZenViewSplitter.toggleShortcut("grid"),
    cmd_zenSplitViewVertical: () => gZenViewSplitter.toggleShortcut("vsep"),
    cmd_zenSplitViewHorizontal: () => gZenViewSplitter.toggleShortcut("hsep"),
    cmd_zenSplitViewUnsplit: () => gZenViewSplitter.toggleShortcut("unsplit"),
    cmd_zenSplitViewClosePane: () => gZenViewSplitter.closeSelectedPane(),
    cmd_zenSplitViewExpand: () => gZenViewSplitter.expandSelectedPane(),
    cmd_zenToggleSiteDataPanel: event => {
      const button = event.sourceEvent.target;
      if (button.classList.contains("zen-browser-toolbar-developer-mark")) {
        window.gZenSiteDataPanel.togglePanel(event);
      } else {
        window.gZenSiteDataPanel.togglePanel(event, button);
      }
    },
    cmd_zenSplitViewContextMenu: () => gZenViewSplitter.contextSplitTabs(),
    cmd_zenCtxShareSplitView: () => gZenViewSplitter.contextShareSplitView(),
    cmd_zenSplitViewLinkInNewTab: () => gZenViewSplitter.splitLinkInNewTab(),
    cmd_zenNewEmptySplit: () => {
      setTimeout(() => {
        gZenViewSplitter.createEmptySplit();
      }, 0);
    },

    // Pinned tabs and essentials
    cmd_zenPinnedTabReset: () =>
      gZenPinnedTabManager.resetPinnedTab(gBrowser.selectedTab),
    cmd_zenPinnedTabResetNoTab: () => gZenPinnedTabManager.resetPinnedTab(),
    cmd_zenEditPinnedUrl: () => gZenPinnedTabManager.editPinnedUrl(),
    cmd_contextZenAddToEssentials: () => gZenPinnedTabManager.addToEssentials(),
    cmd_contextZenRemoveFromEssentials: () =>
      gZenPinnedTabManager.removeEssentials(),
    cmd_zenTogglePinTab: () => {
      const currentTab = gZenGlanceManager.getTabOrGlanceParent(
        gBrowser.selectedTab
      );
      if (!currentTab || currentTab.hasAttribute("zen-empty-tab")) {
        return;
      }
      if (currentTab.pinned) {
        gBrowser.unpinTab(currentTab);
      } else {
        gBrowser.pinTab(currentTab);
      }
    },

    // Tabs
    cmd_zenDuplicateTab: () => {
      const selectedTabs = gBrowser.selectedTabs;
      let insertAt = selectedTabs.at(-1).index + 1;
      for (const tab of selectedTabs) {
        gBrowser.duplicateTab(tab, true, { tabIndex: insertAt++ });
      }
    },
    cmd_zenCopyCurrentURL: () => gZenCommonActions.copyCurrentURLToClipboard(),
    cmd_zenCopyCurrentURLMarkdown: () =>
      gZenCommonActions.copyCurrentURLAsMarkdownToClipboard(),

    cmd_zenNewEasel: () => lazy.ZenEasels.create().catch(console.error),

    // Folders
    cmd_zenOpenFolderCreation: () =>
      gZenFolders.createFolder([], { renameFolder: true }),
    cmd_zenNewLiveFolder: event =>
      lazy.ZenLiveFoldersManager.handleEvent(event),

    // Sidebar, theme and windows
    cmd_zenToggleSidebar: () => gZenVerticalTabsManager.toggleExpand(),
    cmd_zenToggleTabsOnRight: () => gZenVerticalTabsManager.toggleTabsOnRight(),
    cmd_zenOpenZenThemePicker: event => gZenThemePicker.openThemePicker(event),
    cmd_zenNewNavigatorUnsynced: () =>
      OpenBrowserWindow({ zenSyncedWindow: false }),
    cmd_zenNewLittleWindow: () => lazy.ZenLittleWindow.open(window),
    cmd_zenSelectPreviousTab: () =>
      gBrowser.tabContainer.advanceSelectedTab(-1, true),
    cmd_zenSelectNextTab: () => gBrowser.tabContainer.advanceSelectedTab(1, true),
    ...Object.fromEntries(
      [1, 2, 3, 4].map(pane => [
        `cmd_zenSplitViewFocus${pane}`,
        () => {
          const splitter = window.gZenViewSplitter;
          const tab = splitter._data[splitter.currentView]?.tabs[pane - 1];
          if (tab) {
            gBrowser.selectedTab = tab;
          }
        },
      ])
    ),
    cmd_zenToggleLibrary: () => lazy.ZenLibrary.toggle(),

    // Arc shortcuts that have no Firefox command of their own.
    cmd_zenRevealSidebar: () => gZenCompactModeManager.revealSidebarFromKeyboard(),
    cmd_zenUndoOrReopenTab: () => ZenArcShortcuts.undoOrReopenTab(),
    cmd_zenCopyCurrentURLQuote: () => ZenArcShortcuts.copyURLAsQuote(),
    cmd_zenJumpToSelection: () => ZenArcShortcuts.jumpToSelection(),
    cmd_zenPasteAndMatchStyle: () => goDoCommand("cmd_pasteNoFormatting"),
    cmd_zenMinimizeAllWindows: () => {
      for (const win of Services.wm.getEnumerator(null)) {
        if (win.windowState !== win.STATE_MINIMIZED) {
          win.minimize();
        }
      }
    },
    cmd_zenToggleToolbar: () =>
      Services.prefs.setBoolPref(
        "zen.view.use-single-toolbar",
        !Services.prefs.getBoolPref("zen.view.use-single-toolbar")
      ),
    cmd_zenFindAndReplace: () => document.getElementById("cmd_find").doCommand(),
    cmd_zenFormatBold: () => ZenArcShortcuts.format("bold"),
    cmd_zenFormatItalic: () => ZenArcShortcuts.format("italic"),
    cmd_zenFormatUnderline: () => ZenArcShortcuts.format("underline"),
  };

  /**
   * Arc shortcuts that need to know where focus is. Text fields and editors
   * keep their own handling of these keys; the shortcut acts only when the
   * key reaches the browser unhandled.
   */
  const ZenArcShortcuts = {
    /** The focused element when it is a text field in the browser's own UI. */
    chromeTextField() {
      const element = document.commandDispatcher.focusedElement;
      if (!element || element.localName === "browser") {
        return null;
      }
      return element.closest?.(
        "input, textarea, [contenteditable]:not([contenteditable='false'])"
      )
        ? element
        : null;
    },

    /** The ZenContentHandler actor of the page that has focus, if any. */
    pageActor() {
      const element = document.commandDispatcher.focusedElement;
      const browser =
        element?.localName === "browser" ? element : gBrowser.selectedBrowser;
      try {
        return browser?.browsingContext?.currentWindowGlobal?.getActor(
          "ZenContentHandler"
        );
      } catch (e) {
        // about: pages and other documents without the actor.
        return null;
      }
    },

    /**
     * ⌘Z: Arc's "Undo Archive Tab". Text fields and editors undo their own
     * edits; anywhere else ⌘Z reopens the last closed tab.
     */
    undoOrReopenTab() {
      // A page with focus keeps ⌘Z for itself; ZenContentHandlerChild
      // reopens the tab from there. This handles the browser's own UI.
      const focused = document.commandDispatcher.focusedElement;
      if (this.chromeTextField() || focused?.localName === "browser") {
        goDoCommand("cmd_undo");
        return;
      }
      if (
        Services.prefs.getBoolPref("zen.keyboard.undo-reopens-closed-tab", true) &&
        SessionStore.getClosedTabCountForWindow(window) > 0
      ) {
        SessionWindowUI.undoCloseTab(window);
      } else {
        goDoCommand("cmd_undo");
      }
    },

    /** ⌘J: scroll the page back to its selection. */
    jumpToSelection() {
      this.pageActor()
        ?.sendQuery("ZenContentHandler:JumpToSelection")
        .catch(() => {});
    },

    /** ⌘B / ⌘I / ⌘U in a rich text editor that does not handle them itself. */
    format(command) {
      if (this.chromeTextField()) {
        return;
      }
      this.pageActor()
        ?.sendQuery("ZenContentHandler:Format", { command })
        .catch(() => {});
    },

    /**
     * ⌃⇧⌘C: a link straight to the selected text (a text fragment), like
     * Arc's quote links. Without a selection it copies the page's URL.
     */
    async copyURLAsQuote() {
      const browser = gBrowser.selectedBrowser;
      let url = null;
      try {
        const focused = Services.focus.focusedContentBrowsingContext;
        const context =
          focused?.top === browser.browsingContext ? focused : browser.browsingContext;
        url = await context.currentWindowGlobal
          .getActor("ContextMenu")
          .sendQuery("ContextMenu:GetTextDirective");
      } catch (e) {
        url = null;
      }
      if (!url) {
        gZenCommonActions.copyCurrentURLToClipboard();
        return;
      }
      Cc["@mozilla.org/widget/clipboardhelper;1"]
        .getService(Ci.nsIClipboardHelper)
        .copyString(url);
      gZenUIManager.showToast("zen-copy-current-url-as-quote-confirmation", {
        timeout: 3000,
      });
    }
  };

  function handleZenCommand(event) {
    if (event.target.getAttribute("disabled") === "true") {
      return;
    }
    const id = event.target.id;
    // macOS loads this into non-browser windows too (macWindow.inc.xhtml);
    // Zen commands, including the little window, only act in browser windows.
    if (!IS_BROWSER_WINDOW) {
      return;
    }
    const handler = ZEN_COMMANDS[id];
    if (handler) {
      handler(event);
      return;
    }
    if (id.startsWith(WORKSPACE_SWITCH_COMMAND_PREFIX)) {
      const index =
        parseInt(id.replace(WORKSPACE_SWITCH_COMMAND_PREFIX, ""), 10) - 1;
      gZenWorkspaces.shortcutSwitchTo(index);
      return;
    }
    // ⌘O in a little window moves its page to the main window, as Arc's
    // "Open in Arc" does; with a Glance open it still expands the Glance.
    if (
      id === "cmd_zenGlanceExpand" &&
      lazy.ZenLittleWindow.isLittleWindow(window) &&
      !gBrowser.selectedTab.hasAttribute("glance-id")
    ) {
      lazy.ZenLittleWindow.moveToMainWindow(window);
      return;
    }
    gZenGlanceManager.handleMainCommandSet(event);
  }

  document.addEventListener(
    "command",
    event => {
      const tab = ZEN_LIBRARY_TARGETS[event.target.id];
      if (
        !tab ||
        !IS_BROWSER_WINDOW ||
        !Services.prefs.getBoolPref("zen.library.enabled")
      ) {
        return;
      }
      event.stopPropagation();
      lazy.ZenLibrary.toggle(tab);
    },
    true
  );

  document.addEventListener(
    "MozBeforeInitialXULLayout",
    () => {
      // <commandset id="mainCommandSet"> defined in browser-sets.inc
      document
        .getElementById("zenCommandSet")
        .addEventListener("command", handleZenCommand);
    },
    { once: true }
  );
}
