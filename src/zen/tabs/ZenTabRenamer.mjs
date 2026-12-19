// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

import { nsZenDOMOperatedFeature } from "chrome://browser/content/zen-components/ZenCommonUtils.mjs";

/**
 * Inline renaming of tab/folder labels and modal renaming of favorites and Spaces.
 */
class nsZenTabRenamer extends nsZenDOMOperatedFeature {
  /** The element being renamed, or null. */
  #edited = null;
  #savedTabTooltip = null;

  /** Prevent overlapping favorite and Space rename dialogs. */
  #renamingFavorite = false;

  init() {
    document
      .getElementById("tabbrowser-tabs")
      .addEventListener("dblclick", (event) => this.start(event));
  }

  get #input() {
    return document.getElementById("tab-label-input");
  }

  /**
   * Starts renaming the label targeted by the event.
   *
   * @param {Event|{target: Element, explicit?: boolean}} event - The dblclick
   *   or context menu command, or an object naming the label to edit.
   *   `explicit` allows renaming folder labels, which dblclick does not.
   */
  start(event) {
    let target = event.target;
    if (event.target.id === "context_zen-edit-tab-title") {
      target = TabContextMenu.contextTab;
    }
    const spaceLabel = target.closest(".zen-current-workspace-indicator-name");
    if (spaceLabel) {
      event.stopPropagation?.();
      return this.renameWorkspace(spaceLabel.closest("zen-workspace")?.id);
    }
    const isTab = !!target.closest(".tabbrowser-tab");
    if (
      this.#edited ||
      this.#renamingFavorite ||
      ((!Services.prefs.getBoolPref("zen.tabs.rename-tabs") ||
        (Services.prefs.getBoolPref("browser.tabs.closeTabByDblclick") &&
          event.type === "dblclick")) &&
        isTab) ||
      !gZenVerticalTabsManager._prefsSidebarExpanded
    ) {
      return;
    }
    const favorite = target.closest('.tabbrowser-tab[zen-essential="true"]');
    if (favorite && event.target.id === "context_zen-edit-tab-title") {
      return this.renameFavorite(favorite);
    }
    if (
      isTab &&
      !target.closest(".tab-label-container") &&
      event.type === "dblclick"
    ) {
      return;
    }
    this.#edited =
      target.closest(".tabbrowser-tab") ||
      target.closest(".zen-current-workspace-indicator-name") ||
      (event.explicit && target.closest(".tab-group-label"));
    if (
      !this.#edited ||
      (this.#edited.hasAttribute("zen-essential") && isTab)
    ) {
      this.#edited = null;
      return;
    }
    gZenFolders.cancelPopupTimer();
    this.#suppressTabTooltip();
    event.stopPropagation?.();
    document.documentElement.setAttribute("zen-renaming-tab", "true");
    const label = isTab
      ? this.#edited.querySelector(".tab-label-container")
      : this.#edited;
    label.classList.add("tab-label-container-editing");

    if (isTab) {
      const container = window.MozXULElement.parseXULToFragment(`
        <vbox class="tab-label-container tab-editor-container" flex="1" align="start" pack="center"></vbox>
      `);
      label.after(container);
    }
    const input = document.createElement("input");
    const content = isTab ? this.#edited.label : this.#edited.textContent;
    input.id = "tab-label-input";
    input._originalValue = content;
    input.value = content;
    input.addEventListener("keydown", (event) => this.#onKeydown(event));

    if (isTab) {
      this.#edited.querySelector(".tab-editor-container").appendChild(input);
    } else {
      this.#edited.after(input);
    }
    input.focus();
    input.setSelectionRange(0, input.value.length, "backward");
    input.scrollLeft = 0;

    input.addEventListener("blur", (event) => this.#halt(event));
  }

  /** Rename a favorite without exposing the hidden sidebar label editor. */
  async renameFavorite(tab) {
    if (
      this.#edited ||
      this.#renamingFavorite ||
      !tab?.isConnected ||
      !tab.hasAttribute("zen-essential") ||
      !Services.prefs.getBoolPref("zen.tabs.rename-tabs")
    ) {
      return false;
    }
    this.#renamingFavorite = true;
    try {
      const [title, acceptLabel, cancelLabel, placeholder] =
        await document.l10n.formatValues([
          { id: "zen-favorite-rename-title" },
          { id: "zen-favorite-rename-accept" },
          { id: "zen-favorite-rename-cancel" },
          { id: "zen-favorite-rename-placeholder" },
        ]);
      if (!tab.isConnected || window.closed) {
        return false;
      }
      const { PromptUtils } = ChromeUtils.importESModule(
        "resource://gre/modules/PromptUtils.sys.mjs",
      );
      const args = {
        promptType: "prompt",
        async: true,
        modalType: Ci.nsIPrompt.MODAL_TYPE_WINDOW,
        title,
        useTitle: true,
        text: "",
        value: tab.label,
        button0Label: acceptLabel,
        button1Label: cancelLabel,
        placeholder,
        checkLabel: "",
        checked: false,
        ok: false,
      };
      const bag = PromptUtils.objectToPropBag(args);
      await window.gDialogBox.open(
        "chrome://browser/content/zen-dialogs/favorite-rename.html",
        bag,
      );
      PromptUtils.propBagToObject(bag, args);
      if (!args.ok || !tab.isConnected || !tab.hasAttribute("zen-essential")) {
        return false;
      }
      const name = args.value.replace(/\s+/g, " ").trim();
      if (name) {
        tab.zenStaticLabel = name;
        gBrowser._setTabLabel(tab, name, {
          _zenChangeLabelFlag: true,
          isContentTitle: true,
        });
      } else {
        delete tab.zenStaticLabel;
        gBrowser.setTabTitle(tab);
      }
      if (tab.selected) {
        gBrowser.updateTitlebar();
      }
      return true;
    } finally {
      this.#renamingFavorite = false;
    }
  }

  /** Keep the Space identity captured at invocation, even if another window
   * changes the selected Space while this dialog is open. */
  async renameWorkspace(workspaceID = gZenWorkspaces.activeWorkspace) {
    const workspace = gZenWorkspaces.getWorkspaceFromId(workspaceID);
    if (this.#edited || this.#renamingFavorite || !workspace ||
        gZenWorkspaces.privateWindowOrDisabled) {
      return false;
    }
    this.#renamingFavorite = true;
    try {
      const value = gZenWorkspaces.getWorkspaceDisplayName(workspace);
      const [title, acceptLabel, cancelLabel] = await document.l10n.formatValues([
        { id: "zen-space-rename-title", args: { name: value } },
        { id: "zen-favorite-rename-accept" },
        { id: "zen-favorite-rename-cancel" },
      ]);
      if (window.closed || !gZenWorkspaces.getWorkspaceFromId(workspaceID)) {
        return false;
      }
      const { PromptUtils } = ChromeUtils.importESModule(
        "resource://gre/modules/PromptUtils.sys.mjs",
      );
      const args = {
        promptType: "prompt", async: true,
        modalType: Ci.nsIPrompt.MODAL_TYPE_WINDOW,
        title, useTitle: true, text: "", value, placeholder: "",
        button0Label: acceptLabel, button1Label: cancelLabel,
        checkLabel: "", checked: false, ok: false,
      };
      const bag = PromptUtils.objectToPropBag(args);
      // Arc uses the same surface and controls for both rename sheets.
      await window.gDialogBox.open(
        "chrome://browser/content/zen-dialogs/favorite-rename.html", bag,
      );
      PromptUtils.propBagToObject(bag, args);
      const current = gZenWorkspaces.getWorkspaceFromId(workspaceID);
      if (!args.ok || !current || window.closed) return false;
      // Preserve internal spaces. An empty name uses the Space's current
      // position as its display label without storing that generated label.
      const name = args.value.trim();
      if (name !== current.name) {
        await gZenWorkspaces.saveWorkspace({ ...current, name });
      }
      return true;
    } finally {
      this.#renamingFavorite = false;
    }
  }

  async #onKeydown(event) {
    event.stopPropagation();
    if (event.key === "Escape") {
      this.#cancel();
      return;
    }
    if (event.key !== "Enter") {
      return;
    }
    const edited = this.#edited;
    const isTab = !!event.target.closest(".tabbrowser-tab");
    const label = isTab
      ? edited.querySelector(".tab-label-container-editing")
      : edited;
    const input = this.#input;
    // Folder names preserve internal spaces; an empty submission keeps the
    // current name, including a newly created folder's "Untitled" label.
    const newName = isTab
      ? input.value.replace(/\s+/g, " ").trim()
      : input.value.trim();
    const hasChanged = input.value !== input._originalValue && newName;

    document.documentElement.removeAttribute("zen-renaming-tab");
    input.remove();
    this.#restoreTabTooltip();
    if (!isTab) {
      if (newName) {
        await edited.onRenameFinished(newName);
      }
    } else {
      // Always set or clear the static label so an empty name resets to the
      // page title.
      if (edited.hasAttribute("zen-easel-id")) {
        const { ZenEasels } = ChromeUtils.importESModule(
          "chrome://browser/content/zen-easels/ZenEasels.mjs",
          { global: "current" },
        );
        // An Easel's sidebar alias is independent of its canvas/document title.
        await ZenEasels.renameSidebarTab(edited, newName);
      } else if (hasChanged || (edited.zenStaticLabel && newName)) {
        edited.zenStaticLabel = newName;
        gBrowser._setTabLabel(edited, newName, { _zenChangeLabelFlag: true });
        gZenUIManager.showToast("zen-tabs-renamed");
      } else {
        delete edited.zenStaticLabel;
        gBrowser.setTabTitle(edited);
      }

      gZenUIManager.motion.animate(
        edited,
        { scale: [1, 0.98, 1] },
        { duration: 0.25 },
      );
    }

    edited.querySelector(".tab-editor-container")?.remove();
    label.classList.remove("tab-label-container-editing");
    this.#edited = null;
  }

  #halt(event) {
    if (document.activeElement === event.target || !this.#edited) {
      return;
    }
    this.#cancel();
  }

  #suppressTabTooltip() {
    // Detach the tab strip tooltip listener while renaming so a delayed
    // tooltip timer cannot fire on the removed input's UA shadow root.
    document.getElementById("tabbrowser-tab-tooltip")?.hidePopup();
    this.#savedTabTooltip = gBrowser.tabContainer.getAttribute("tooltip");
    gBrowser.tabContainer.removeAttribute("tooltip");
  }

  #restoreTabTooltip() {
    if (this.#savedTabTooltip !== null) {
      gBrowser.tabContainer.setAttribute("tooltip", this.#savedTabTooltip);
      this.#savedTabTooltip = null;
    }
  }

  /** Tears the editor down without applying a new name. */
  #cancel() {
    if (!this.#edited) {
      return;
    }
    document.documentElement.removeAttribute("zen-renaming-tab");
    this.#input?.remove();
    this.#restoreTabTooltip();
    this.#edited.querySelector(".tab-editor-container")?.remove();
    const isTab = !!this.#edited.closest(".tabbrowser-tab");
    const label = isTab
      ? this.#edited.querySelector(".tab-label-container-editing")
      : this.#edited;
    label?.classList.remove("tab-label-container-editing");
    this.#edited = null;
  }
}

window.gZenTabRenamer = new nsZenTabRenamer();
