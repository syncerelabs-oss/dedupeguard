/* DedupeGuard Thunderbird workspace controller.
 * SYNCERELABS LLC — Wires UI events, local scans, quarantine/rollback, and explicit-click Polar Pro licensing.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory(
      require("../lib/config.js"),
      require("../lib/dedupe-engine.js"),
      require("../lib/polar-license.js"),
      require("../lib/tb-adapter.js"),
      require("./ui-helpers.js"),
      require("./app-render.js"),
      require("./app-ops.js")
    );
  } else {
    const api = factory(
      root.DedupeConfig,
      root.DedupeEngine || root.DedupeGuardEngine,
      root.DedupeGuardLicense,
      root.DedupeGuardTB,
      root.DedupeUI,
      root.DedupeRender,
      root.DedupeOps
    );
    root.DedupeApp = api;
    if (typeof document !== "undefined") {
      if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", function () { api.initApp(); });
      } else {
        api.initApp();
      }
    }
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function (Config, Engine, License, TB, UI, Render, Ops) {
  "use strict";

  const PAGE_STEP = 50;

  function getDom(doc) {
    function byId(id) { return doc.getElementById(id); }
    return {
      tabScan: byId("tab-btn-scan"), tabHistory: byId("tab-btn-history"), tabLicense: byId("tab-btn-license"),
      viewScan: byId("view-scan"), viewHistory: byId("view-history"), viewLicense: byId("view-license"),
      globalBanner: byId("global-banner"), licenseBadge: byId("license-badge"),
      btnRefreshFolders: byId("btn-refresh-folders"), btnClearFolders: byId("btn-clear-folders"),
      optShowExcluded: byId("opt-show-excluded"), folderTree: byId("folder-tree"), folderSummary: byId("folder-summary"),
      matchMode: byId("match-mode"), customCriteria: byId("custom-criteria"),
      critMessageId: byId("crit-message-id"), critAuthor: byId("crit-author"), critRecipients: byId("crit-recipients"),
      critSubject: byId("crit-subject"), critStripPrefix: byId("crit-strip-prefix"), critAttachments: byId("crit-attachments"),
      critDateMode: byId("crit-date-mode"), critSizeMode: byId("crit-size-mode"),
      keepRule: byId("keep-rule"), folderPriorityBox: byId("folder-priority-box"), folderPriorityList: byId("folder-priority-list"),
      optProtectFlagged: byId("opt-protect-flagged"), optProtectTagged: byId("opt-protect-tagged"),
      quarantineTarget: byId("quarantine-target"), optExportCsv: byId("opt-export-csv"), optExportZip: byId("opt-export-zip"),
      btnScan: byId("btn-scan"), btnCancel: byId("btn-cancel"),
      scanProgress: byId("scan-progress"), progressLabel: byId("progress-label"), progressFill: byId("progress-fill"),
      kpiScanned: byId("kpi-scanned"), kpiGroups: byId("kpi-groups"), kpiDupes: byId("kpi-dupes"), kpiBytes: byId("kpi-bytes"),
      scanBanner: byId("scan-banner"), resultsToolbar: byId("results-toolbar"), filterGroups: byId("filter-groups"),
      btnReapplyKeep: byId("btn-reapply-keep"), btnExportPreviewCsv: byId("btn-export-preview-csv"), btnExpandMore: byId("btn-expand-more"),
      resultsList: byId("results-list"), actionBar: byId("action-bar"), actionSummary: byId("action-summary"), btnQuarantine: byId("btn-quarantine"),
      btnRefreshHistory: byId("btn-refresh-history"), btnClearHistory: byId("btn-clear-history"),
      historyBanner: byId("history-banner"), historyList: byId("history-list"),
      licenseStatusSummary: byId("license-status-summary"), licenseBanner: byId("license-banner"),
      licenseKeyInput: byId("license-key-input"), btnActivateLicense: byId("btn-activate-license"),
      btnReverifyLicense: byId("btn-reverify-license"), btnDeactivateLicense: byId("btn-deactivate-license"),
      linkBuyPro: byId("link-buy-pro"), publisherName: byId("publisher-name"),
      linkHomepage: byId("link-homepage"), linkPrivacy: byId("link-privacy"), linkSupport: byId("link-support"),
      headersModal: byId("headers-modal"), modalTitle: byId("modal-title"), btnCloseModal: byId("btn-close-modal"), modalPre: byId("modal-pre"),
      confirmModal: byId("confirm-modal"), confirmTitle: byId("confirm-title"), confirmBody: byId("confirm-body"),
      btnConfirmCancel: byId("btn-confirm-cancel"), btnConfirmOk: byId("btn-confirm-ok")
    };
  }

  function initApp(injected) {
    const doc = (injected && injected.document) || document;
    if (doc && Render && typeof Render.setDocument === "function") Render.setDocument(doc);
    const browserApi = (injected && injected.browserApi) || (typeof browser !== "undefined" ? browser : (typeof chrome !== "undefined" ? chrome : null));
    const fetchImpl = (injected && injected.fetchImpl) || (typeof fetch === "function" ? fetch.bind(globalThis) : null);
    const dlEnv = (injected && injected.downloadEnv) || { document: doc };
    const dom = getDom(doc);

    const state = {
      accounts: [], folders: [], folderMap: new Map(), selectedKeys: new Set(), priorityKeys: [],
      showExcluded: false, isBusy: false, abortController: null,
      hasScanned: false, scannedCount: 0, allMessages: [], engineGroups: [], lastMatchMode: "message-id",
      filterQuery: "", visibleLimit: PAGE_STEP,
      history: [], isPro: false, licenseRecord: null, confirmResolver: null
    };

    function setTab(name) {
      const tabs = [["scan", dom.tabScan, dom.viewScan], ["history", dom.tabHistory, dom.viewHistory], ["license", dom.tabLicense, dom.viewLicense]];
      tabs.forEach(function (t) {
        const on = t[0] === name;
        if (t[1]) { t[1].classList.toggle("active", on); t[1].setAttribute("aria-selected", on ? "true" : "false"); }
        if (t[2]) t[2].classList.toggle("hidden", !on);
      });
    }

    function showConfirm(title, bodyText, okLabel) {
      if (!dom.confirmModal) return Promise.resolve(true);
      dom.confirmTitle.textContent = title;
      dom.confirmBody.textContent = bodyText;
      dom.btnConfirmOk.textContent = okLabel || "Confirm";
      dom.confirmModal.classList.remove("hidden");
      return new Promise(function (resolve) { state.confirmResolver = resolve; });
    }

    function closeConfirm(result) {
      if (dom.confirmModal) dom.confirmModal.classList.add("hidden");
      const fn = state.confirmResolver;
      state.confirmResolver = null;
      if (fn) fn(Boolean(result));
    }

    function setProgress(visible, label, pct) {
      if (!dom.scanProgress) return;
      dom.scanProgress.classList.toggle("hidden", !visible);
      if (dom.progressLabel && label !== undefined) dom.progressLabel.textContent = label;
      if (dom.progressFill && pct !== undefined) dom.progressFill.style.width = Math.max(0, Math.min(100, Math.round(pct))) + "%";
    }

    function syncBusyUi() {
      if (dom.btnScan) dom.btnScan.disabled = state.isBusy || state.selectedKeys.size === 0;
      if (dom.btnCancel) dom.btnCancel.classList.toggle("hidden", !state.isBusy);
      if (dom.btnQuarantine) dom.btnQuarantine.disabled = state.isBusy;
      if (dom.btnRefreshFolders) dom.btnRefreshFolders.disabled = state.isBusy;
      if (dom.btnClearFolders) dom.btnClearFolders.disabled = state.isBusy;
    }

    function syncPriorityOrder() {
      state.priorityKeys = state.priorityKeys.filter(function (k) { return state.selectedKeys.has(k); });
      state.selectedKeys.forEach(function (k) { if (state.priorityKeys.indexOf(k) === -1) state.priorityKeys.push(k); });
      const showBox = dom.keepRule && dom.keepRule.value === "folder-priority" && state.priorityKeys.length > 0;
      if (dom.folderPriorityBox) dom.folderPriorityBox.classList.toggle("hidden", !showBox);
      if (dom.folderPriorityList && showBox) {
        Render.renderFolderPriority(dom.folderPriorityList, state.priorityKeys, state.folderMap, {
          onMove: function (idx, delta) {
            const next = idx + delta;
            if (next < 0 || next >= state.priorityKeys.length) return;
            const tmp = state.priorityKeys[idx];
            state.priorityKeys[idx] = state.priorityKeys[next];
            state.priorityKeys[next] = tmp;
            syncPriorityOrder();
          }
        });
      }
    }

    function renderFolders() {
      Render.renderFolderTree(dom.folderTree, {
        accounts: state.accounts, folders: state.folders, selectedKeys: state.selectedKeys,
        showExcluded: state.showExcluded, isScanning: state.isBusy, quarantineRootName: Config.QUARANTINE_ROOT_NAME
      }, {
        onSelectAccount: function (keys, checked) {
          keys.forEach(function (k) { if (checked) state.selectedKeys.add(k); else state.selectedKeys.delete(k); });
          renderFolders();
        },
        onToggleFolder: function (key, checked) {
          if (checked) state.selectedKeys.add(key); else state.selectedKeys.delete(key);
          renderFolders();
        }
      });
      const n = state.selectedKeys.size;
      if (dom.folderSummary) dom.folderSummary.textContent = n + (n === 1 ? " folder selected" : " folders selected");
      syncPriorityOrder();
      syncBusyUi();
    }

    function renderScanResults() {
      const stats = Ops.computeSelectionStats(state.engineGroups);
      if (dom.kpiScanned) dom.kpiScanned.textContent = String(state.scannedCount);
      if (dom.kpiGroups) dom.kpiGroups.textContent = String(state.engineGroups.length);
      if (dom.kpiDupes) dom.kpiDupes.textContent = String(stats.selectedCount);
      if (dom.kpiBytes) dom.kpiBytes.textContent = UI.formatBytes(stats.recoverableBytes);
      const showRes = state.hasScanned && state.engineGroups.length > 0;
      if (dom.resultsToolbar) dom.resultsToolbar.classList.toggle("hidden", !showRes);
      if (dom.actionBar) dom.actionBar.classList.toggle("hidden", !showRes);
      if (dom.actionSummary) {
        let msg = stats.selectedCount + (stats.selectedCount === 1 ? " message" : " messages") + " selected (" + UI.formatBytes(stats.recoverableBytes) + ")";
        if (!state.isPro && stats.multiFolder) msg += " — Cross-folder quarantine requires Pro (preview is free)";
        else if (!state.isPro && stats.selectedCount > Config.FREE_BATCH_LIMIT) msg += " — Free moves up to " + Config.FREE_BATCH_LIMIT + "/run";
        dom.actionSummary.textContent = msg;
      }
      if (dom.btnQuarantine) dom.btnQuarantine.disabled = state.isBusy || stats.selectedCount === 0;

      const rGroups = Ops.toRenderGroups(state.engineGroups, state.lastMatchMode);
      Render.renderResults(dom.resultsList, {
        hasScanned: state.hasScanned, totalGroups: rGroups.length, groups: rGroups,
        filterQuery: state.filterQuery, visibleLimit: state.visibleLimit, isBusy: state.isBusy, expandMoreBtn: dom.btnExpandMore
      }, {
        onSetKeeper: function (gid, uid) {
          const g = state.engineGroups.find(function (x) { return x.groupId === gid; });
          if (g) { Engine.setGroupKeeper(g, uid); renderScanResults(); }
        },
        onToggleAction: function (gid, uid, checked) {
          const g = state.engineGroups.find(function (x) { return x.groupId === gid; });
          if (!g) return;
          const it = g.items.find(function (x) { return String(x.msg.id) === String(uid); });
          if (it && !it.isKeep && !it.isProtected) { it.selectedForQuarantine = Boolean(checked); renderScanResults(); }
        },
        onViewHeaders: async function (item) {
          if (!dom.headersModal) return;
          dom.modalTitle.textContent = item.subject || "Message headers";
          dom.modalPre.textContent = "Loading headers…";
          dom.headersModal.classList.remove("hidden");
          try {
            const full = browserApi && browserApi.messages && browserApi.messages.getFull ? await browserApi.messages.getFull(item.id) : null;
            dom.modalPre.textContent = Render.formatHeadersDump(item, full && full.headers);
          } catch (err) {
            dom.modalPre.textContent = Render.formatHeadersDump(item, null) + "\n\n[Could not read raw headers: " + String(err && err.message || err) + "]";
          }
        }
      });
    }

    function renderHistoryView() {
      Render.renderHistory(dom.historyList, state.history, { isBusy: state.isBusy }, {
        onRollback: async function (runId) {
          if (state.isBusy) return;
          const ok = await showConfirm("Restore quarantined emails", "Move quarantined messages from " + runId + " back to their original folders?", "Restore messages");
          if (!ok) return;
          state.isBusy = true;
          syncBusyUi();
          Render.setBanner(dom.historyBanner, "info", "Restoring messages from quarantine…");
          try {
            const res = await Ops.executeRollback(browserApi, runId, Config);
            if (!res.ok) {
              Render.setBanner(dom.historyBanner, "warn", "Nothing left to restore for this run.");
            } else {
              state.history = res.history;
              const kind = res.failedCount > 0 || res.unmatchedCount > 0 ? "warn" : "ok";
              Render.setBanner(dom.historyBanner, kind, "Restored " + res.restoredCount + " message(s)" + (res.unmatchedCount ? "; " + res.unmatchedCount +
                " already moved/missing" : "") + (res.failedCount ? "; " + res.failedCount + " failed" : "") + ".");
            }
          } catch (err) {
            Render.setBanner(dom.historyBanner, "err", "Rollback failed: " + String(err && err.message || err));
          } finally {
            state.isBusy = false;
            syncBusyUi();
            renderHistoryView();
          }
        },
        onExportCsv: function (runId) {
          const run = state.history.find(function (r) { return r.runId === runId; });
          if (!run) return;
          const out = Ops.buildRunCsv(run, state.isPro, Config);
          Ops.triggerDownload("dedupeguard-audit-" + runId + ".csv", out.csvText, "text/csv;charset=utf-8", dlEnv);
          Render.setBanner(dom.historyBanner, "ok", "Exported " + out.rowCount + " CSV row(s)" + (out.truncated ? " (Free tier limit " + Config.FREE_CSV_LIMIT +
            " rows; Pro exports all " + out.totalRows + ")." : "."));
        }
      });
    }

    function renderLicenseView() {
      Render.renderLicensePanel({
        badge: dom.licenseBadge, summary: dom.licenseStatusSummary, btnReverify: dom.btnReverifyLicense,
        btnDeactivate: dom.btnDeactivateLicense, linkBuy: dom.linkBuyPro, publisherName: dom.publisherName,
        linkHomepage: dom.linkHomepage, linkPrivacy: dom.linkPrivacy, linkSupport: dom.linkSupport
      }, { isPro: state.isPro, record: state.licenseRecord }, Config);
      if (dom.optExportZip) { dom.optExportZip.disabled = !state.isPro; if (!state.isPro) dom.optExportZip.checked = false; }
    }

    async function refreshFolders() {
      if (!browserApi || !browserApi.accounts) return;
      try {
        const tree = await TB.listAccountTrees(browserApi, { includeCounts: true });
        state.accounts = tree.accounts;
        state.folders = tree.folders;
        state.folderMap = new Map();
        tree.folders.forEach(function (f) { state.folderMap.set(f.key, f); });
        Array.from(state.selectedKeys).forEach(function (k) { if (!state.folderMap.has(k)) state.selectedKeys.delete(k); });
        renderFolders();
      } catch (err) {
        Render.setBanner(dom.globalBanner, "err", "Could not load Thunderbird folders: " + String(err && err.message || err));
      }
    }

    function applyPendingKeys(keys) {
      if (!Array.isArray(keys) || keys.length === 0) return;
      let added = 0;
      keys.forEach(function (k) {
        const f = state.folderMap.get(k);
        if (f && !Render.isQuarantineFolder(f, Config.QUARANTINE_ROOT_NAME)) { state.selectedKeys.add(k); added += 1; }
      });
      if (added > 0) { setTab("scan"); renderFolders(); }
    }

    async function runScan() {
      if (state.isBusy || state.selectedKeys.size === 0) return;
      state.isBusy = true;
      state.abortController = new AbortController();
      syncBusyUi();
      Render.setBanner(dom.scanBanner, "info", "");
      setProgress(true, "Listing messages…", 8);
      try {
        const criteria = Ops.readCriteria(dom);
        state.lastMatchMode = criteria.mode;
        const selected = Array.from(state.selectedKeys).map(function (k) { return state.folderMap.get(k); }).filter(Boolean);
        const out = await Ops.scanFolders(browserApi, selected, {
          criteria: criteria, keepRule: dom.keepRule.value, protectFlagged: dom.optProtectFlagged.checked,
          protectTagged: dom.optProtectTagged.checked, folderPriority: state.priorityKeys,
          signal: state.abortController.signal,
          onProgress: function (p) {
            const pct = p.phase === "list" ? (10 + (p.done / Math.max(1, p.total)) * 35) : (45 + (p.done / Math.max(1, p.total)) * 50);
            setProgress(true, p.label, pct);
          }
        });
        if (out.aborted) {
          Render.setBanner(dom.scanBanner, "warn", "Scan canceled.");
        } else {
          state.hasScanned = true;
          state.allMessages = out.allMessages;
          state.scannedCount = out.grouped.scannedCount;
          state.engineGroups = out.grouped.groups;
          state.visibleLimit = PAGE_STEP;
          if (out.grouped.groupCount === 0) {
            Render.setBanner(dom.scanBanner, "ok", "Scanned " + out.grouped.scannedCount + " message(s): no duplicates found.");
          } else {
            Render.setBanner(dom.scanBanner, "info", "Found " + out.grouped.groupCount + " duplicate group(s) across " + out.grouped.scannedCount +
              " scanned message(s). Review before moving to quarantine.");
          }
          renderScanResults();
        }
      } catch (err) {
        Render.setBanner(dom.scanBanner, "err", "Scan failed: " + String(err && err.message || err));
      } finally {
        state.isBusy = false;
        state.abortController = null;
        setProgress(false);
        syncBusyUi();
        renderScanResults();
      }
    }

    async function runQuarantine() {
      if (state.isBusy) return;
      const stats = Ops.computeSelectionStats(state.engineGroups);
      if (stats.selectedCount === 0) return;
      if (!state.isPro && stats.multiFolder) {
        Render.setBanner(
          dom.scanBanner,
          "warn",
          "Previewing duplicates across multiple folders is free. Executing cross-folder quarantine requires DedupeGuard Pro — or select one folder at a time (up to "
            + Config.FREE_BATCH_LIMIT + " messages/run free)."
        );
        return;
      }
      const plan = Engine.collectQuarantinePlan(state.engineGroups, { isPro: state.isPro, multiFolder: stats.multiFolder });
      const note = plan.deferredCount > 0 ? " (Free tier moves the first " + plan.allowed.length + " messages; " + plan.deferredCount + " remain unselected.)" : "";
      const ok = await showConfirm(
        "Move duplicates to Quarantine",
        "Move " + plan.allowed.length + " message(s) into a timestamped "
          + Config.QUARANTINE_ROOT_NAME
          + " folder? Nothing is deleted permanently and you can roll back anytime." + note,
        "Move to Quarantine"
      );
      if (!ok) return;

      state.isBusy = true;
      state.abortController = new AbortController();
      syncBusyUi();
      setProgress(true, "Preparing quarantine…", 10);
      try {
        const res = await Ops.executeQuarantine(browserApi, {
          config: Config, engineGroups: state.engineGroups, accounts: state.accounts, isPro: state.isPro,
          quarantineTarget: dom.quarantineTarget.value, exportCsv: dom.optExportCsv.checked,
          exportZip: dom.optExportZip && dom.optExportZip.checked, matchMode: state.lastMatchMode,
          signal: state.abortController.signal,
          onZipProgress: function (d, t) { setProgress(true, "Packaging EML backup " + d + " / " + t + "…", 10 + (d / Math.max(1, t)) * 35); },
          onMoveProgress: function (p) { setProgress(true, "Moving " + p.moved + " / " + p.total + " to quarantine…", 45 + (p.moved / Math.max(1, p.total)) * 50); }
        });
        if (!res.ok) {
          Render.setBanner(dom.scanBanner, "warn", "Quarantine did not run (" + res.reason + ").");
        } else {
          state.history = res.history;
          if (res.zipResult) Ops.triggerDownload(res.zipResult.filename, res.zipResult.bytes, "application/zip", dlEnv);
          if (res.csvResult) Ops.triggerDownload("dedupeguard-audit-" + res.runRecord.runId + ".csv", res.csvResult.csvText, "text/csv;charset=utf-8", dlEnv);
          state.engineGroups = state.engineGroups.map(function (g) {
            return Object.assign({}, g, { items: g.items.filter(function (it) { return !res.movedIdSet.has(it.msg.id); }) });
          }).filter(function (g) { return g.items.length > 1; });
          const movedMsg = "Moved " + res.runRecord.totalMoved + " message(s) to "
            + res.runRecord.quarantineLabel + "."
            + (res.runRecord.deferredCount ? " " + res.runRecord.deferredCount + " deferred by Free tier limit." : "");
          Render.setBanner(dom.scanBanner, res.runRecord.totalFailed > 0 ? "warn" : "ok", movedMsg);
          renderHistoryView();
        }
      } catch (err) {
        Render.setBanner(dom.scanBanner, "err", "Quarantine failed: " + String(err && err.message || err));
      } finally {
        state.isBusy = false;
        state.abortController = null;
        setProgress(false);
        syncBusyUi();
        renderScanResults();
      }
    }

    async function activateKey(isReverify) {
      const rawKey = isReverify ? (state.licenseRecord && state.licenseRecord.key) : (dom.licenseKeyInput && dom.licenseKeyInput.value);
      const fmtErr = License.validateKeyFormat(License.normalizeKey(rawKey));
      if (fmtErr) { Render.setBanner(dom.licenseBanner, "warn", fmtErr); return; }
      const perm = await License.requestNetworkPermission(browserApi);
      if (!perm.granted) { Render.setBanner(dom.licenseBanner, "warn", "Optional Polar permission was declined. DedupeGuard stays 100% offline."); return; }
      Render.setBanner(dom.licenseBanner, "info", isReverify ? "Re-verifying license with Polar…" : "Activating license with Polar…");
      const res = await License.activateOrValidateLicense({
        key: rawKey, organizationId: Config.POLAR_ORG_ID, expectedBenefitId: Config.POLAR_BENEFIT_ID,
        activationId: isReverify && state.licenseRecord ? state.licenseRecord.activation_id : "",
        label: "Thunderbird-" + Math.random().toString(36).slice(2, 8), fetchImpl: fetchImpl
      });
      if (res.ok) {
        state.licenseRecord = res.record;
        state.isPro = License.isLicenseActiveLocal(res.record, Date.now());
        await License.saveStoredLicense(browserApi, res.record);
        if (dom.licenseKeyInput) dom.licenseKeyInput.value = "";
        Render.setBanner(dom.licenseBanner, "ok", "DedupeGuard Pro activated (" + res.record.display_key + ").");
      } else if (isReverify && res.transient) {
        Render.setBanner(dom.licenseBanner, "warn", res.message + " Keeping existing local Pro license active.");
      } else {
        if (isReverify && res.code === "rejected") {
          await License.clearStoredLicense(browserApi);
          state.licenseRecord = null;
          state.isPro = false;
        }
        Render.setBanner(dom.licenseBanner, "err", res.message || "License check failed.");
      }
      renderLicenseView();
      renderScanResults();
    }

    async function deactivateKey() {
      if (!state.licenseRecord) return;
      const ok = await showConfirm("Deactivate Pro license", "Release this Thunderbird activation and switch back to the Free tier on this computer?", "Deactivate");
      if (!ok) return;
      await License.requestNetworkPermission(browserApi);
      await License.deactivateLicense({
        key: state.licenseRecord.key, organizationId: Config.POLAR_ORG_ID,
        activationId: state.licenseRecord.activation_id, fetchImpl: fetchImpl
      });
      await License.clearStoredLicense(browserApi);
      state.licenseRecord = null;
      state.isPro = false;
      Render.setBanner(dom.licenseBanner, "info", "License deactivated on this computer.");
      renderLicenseView();
      renderScanResults();
    }

    // Wire UI events
    if (dom.tabScan) dom.tabScan.addEventListener("click", function () { setTab("scan"); });
    if (dom.tabHistory) dom.tabHistory.addEventListener("click", function () { setTab("history"); renderHistoryView(); });
    if (dom.tabLicense) dom.tabLicense.addEventListener("click", function () { setTab("license"); });
    if (dom.btnRefreshFolders) dom.btnRefreshFolders.addEventListener("click", refreshFolders);
    if (dom.btnClearFolders) dom.btnClearFolders.addEventListener("click", function () { state.selectedKeys.clear(); renderFolders(); });
    if (dom.optShowExcluded) dom.optShowExcluded.addEventListener("change", function () { state.showExcluded = Boolean(dom.optShowExcluded.checked); renderFolders(); });
    if (dom.matchMode) dom.matchMode.addEventListener("change", function () { if (dom.customCriteria) dom.customCriteria.classList.toggle("hidden",
      dom.matchMode.value !== "custom"); });
    if (dom.keepRule) dom.keepRule.addEventListener("change", syncPriorityOrder);
    if (dom.btnScan) dom.btnScan.addEventListener("click", runScan);
    if (dom.btnCancel) dom.btnCancel.addEventListener("click", function () { if (state.abortController) state.abortController.abort(); });
    if (dom.btnQuarantine) dom.btnQuarantine.addEventListener("click", runQuarantine);
    if (dom.filterGroups) dom.filterGroups.addEventListener("input",
      function () { state.filterQuery = dom.filterGroups.value; state.visibleLimit = PAGE_STEP; renderScanResults(); });
    if (dom.btnExpandMore) dom.btnExpandMore.addEventListener("click", function () { state.visibleLimit += PAGE_STEP; renderScanResults(); });
    if (dom.btnReapplyKeep) dom.btnReapplyKeep.addEventListener("click", function () {
      if (!state.hasScanned || state.allMessages.length === 0) return;
      const g = Engine.groupDuplicates(state.allMessages, {
        criteria: Ops.readCriteria(dom), keepRule: dom.keepRule.value, protectFlagged: dom.optProtectFlagged.checked,
        protectTagged: dom.optProtectTagged.checked, folderPriority: state.priorityKeys
      });
      state.engineGroups = g.groups;
      renderScanResults();
    });
    if (dom.btnExportPreviewCsv) dom.btnExportPreviewCsv.addEventListener("click", function () {
      const out = Ops.buildPreviewCsv(state.engineGroups, state.isPro, Config);
      Ops.triggerDownload("dedupeguard-preview-" + Ops.formatRunStamp(new Date()) + ".csv", out.csvText, "text/csv;charset=utf-8", dlEnv);
      Render.setBanner(dom.scanBanner, "ok", "Exported " + out.rowCount + " preview CSV row(s)" + (out.truncated ? " (Free limit " + Config.FREE_CSV_LIMIT + ")." : "."));
    });
    if (dom.btnRefreshHistory) dom.btnRefreshHistory.addEventListener("click", async function () { state.history = await Ops.loadHistory(browserApi,
      Config); renderHistoryView(); });
    if (dom.btnClearHistory) dom.btnClearHistory.addEventListener("click", async function () {
      const ok = await showConfirm("Clear saved log records",
        "Remove saved rollback records from DedupeGuard? Emails inside DedupeGuard-Quarantine folders are NOT deleted.", "Clear logs");
      if (!ok) return;
      state.history = await Ops.saveHistory(browserApi, [], Config);
      Render.setBanner(dom.historyBanner, "info", "Cleared saved history records.");
      renderHistoryView();
    });
    if (dom.btnActivateLicense) dom.btnActivateLicense.addEventListener("click", function () { activateKey(false); });
    if (dom.btnReverifyLicense) dom.btnReverifyLicense.addEventListener("click", function () { activateKey(true); });
    if (dom.btnDeactivateLicense) dom.btnDeactivateLicense.addEventListener("click", deactivateKey);
    if (dom.btnCloseModal) dom.btnCloseModal.addEventListener("click", function () { dom.headersModal.classList.add("hidden"); });
    if (dom.btnConfirmCancel) dom.btnConfirmCancel.addEventListener("click", function () { closeConfirm(false); });
    if (dom.btnConfirmOk) dom.btnConfirmOk.addEventListener("click", function () { closeConfirm(true); });
    if (doc.addEventListener) doc.addEventListener("keydown", function (ev) {
      if (ev.key === "Escape") {
        if (dom.headersModal) dom.headersModal.classList.add("hidden");
        if (state.confirmResolver) closeConfirm(false);
      }
    });

    const ready = (async function boot() {
      if (browserApi && browserApi.storage) {
        state.licenseRecord = await License.loadStoredLicense(browserApi);
        state.isPro = License.isLicenseActiveLocal(state.licenseRecord, Date.now());
        state.history = await Ops.loadHistory(browserApi, Config);
      }
      renderLicenseView();
      await refreshFolders();
      if (browserApi && browserApi.storage) {
        const pKey = Config.STORAGE_KEYS.PENDING_SELECTION;
        const pData = await browserApi.storage.local.get(pKey);
        if (pData && pData[pKey] && Array.isArray(pData[pKey].folderKeys)) {
          applyPendingKeys(pData[pKey].folderKeys);
          await browserApi.storage.local.remove(pKey);
        }
      }
      if (browserApi && browserApi.runtime && browserApi.runtime.onMessage) {
        browserApi.runtime.onMessage.addListener(function (msg) {
          if (msg && msg.type === "dg-apply-selection" && Array.isArray(msg.folderKeys)) applyPendingKeys(msg.folderKeys);
        });
      }
      renderHistoryView();
      syncBusyUi();
    })();

    return { state: state, dom: dom, ready: ready, runScan: runScan, runQuarantine: runQuarantine, activateKey: activateKey, deactivateKey: deactivateKey };
  }

  return { initApp: initApp };
});
