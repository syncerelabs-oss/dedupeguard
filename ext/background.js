/* DedupeGuard background script — SYNCERELABS LLC.
 * 100% offline: zero background timers, telemetry, or network calls.
 */
(function () {
  "use strict";

  const MENU_ID_FOLDER = "dedupeguard-scan-folder";
  const PENDING_SELECTION_KEY = "dg_pending_selection";
  const APP_PATH = "ui/app.html";

  function folderKey(folder) {
    if (!folder) return "";
    if (typeof folder.id === "string" && folder.id.length > 0) {
      return folder.id;
    }
    if (folder.accountId && typeof folder.path === "string") {
      return folder.accountId + "::" + folder.path;
    }
    return "";
  }

  function extractSelectedFolderKeys(info) {
    const keys = [];
    const list = Array.isArray(info && info.selectedFolders) && info.selectedFolders.length > 0
      ? info.selectedFolders
      : (info && info.selectedFolder ? [info.selectedFolder] : []);
    for (const folder of list) {
      const key = folderKey(folder);
      if (key && !keys.includes(key)) {
        keys.push(key);
      }
    }
    return keys;
  }

  async function ensureMenus() {
    if (!browser.menus) return;
    try {
      await browser.menus.removeAll();
    } catch (_err) {
      // Ignore when no menus exist yet.
    }
    try {
      browser.menus.create({
        id: MENU_ID_FOLDER,
        title: "Scan for duplicates with DedupeGuard\u2026",
        contexts: ["folder_pane"],
        icons: {
          48: "icons/icon-48.png"
        }
      });
    } catch (_err) {
      // Duplicate menu creation is benign across startup races.
    }
  }

  async function openAppTab(preselectFolderKeys) {
    const keys = Array.isArray(preselectFolderKeys) ? preselectFolderKeys.filter(Boolean) : [];
    if (keys.length > 0) {
      await browser.storage.local.set({
        [PENDING_SELECTION_KEY]: { folderKeys: keys, ts: Date.now() }
      });
    }
    const appUrl = browser.runtime.getURL(APP_PATH);
    let existing = [];
    try {
      existing = await browser.tabs.query({ url: appUrl + "*" });
    } catch (_err) {
      existing = [];
    }
    if (existing.length > 0) {
      const target = existing[0];
      if (typeof target.windowId === "number" && browser.windows && browser.windows.update) {
        try {
          await browser.windows.update(target.windowId, { focused: true });
        } catch (_err) {
          // Window focus is optional.
        }
      }
      await browser.tabs.update(target.id, { active: true });
      if (keys.length > 0) {
        try {
          await browser.runtime.sendMessage({ type: "dg-apply-selection", folderKeys: keys });
        } catch (_err) {
          // Tab reads PENDING_SELECTION_KEY on load if listener is not active yet.
        }
      }
      return;
    }
    await browser.tabs.create({ url: appUrl });
  }

  browser.runtime.onInstalled.addListener(() => {
    void ensureMenus();
  });

  browser.runtime.onStartup.addListener(() => {
    void ensureMenus();
  });

  browser.browserAction.onClicked.addListener(() => {
    void openAppTab([]);
  });

  if (browser.menus && browser.menus.onClicked) {
    browser.menus.onClicked.addListener((info) => {
      if (info && info.menuItemId === MENU_ID_FOLDER) {
        void openAppTab(extractSelectedFolderKeys(info));
      }
    });
  }
})();
