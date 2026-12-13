/* DedupeGuard operational pipeline (scan, hash enrichment, CSV/ZIP export, quarantine, rollback).
 * SYNCERELABS LLC — 100% offline local operations; zero message deletion; zero network calls.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory(
      require("../lib/config.js"),
      require("../lib/dedupe-engine.js"),
      require("../lib/zip-sha.js"),
      require("../lib/tb-adapter.js")
    );
  } else {
    root.DedupeOps = factory(
      root.DedupeConfig,
      root.DedupeEngine || root.DedupeGuardEngine,
      root.DedupeZipSha,
      root.DedupeGuardTB
    );
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function (Config, Engine, ZipSha, TB) {
  "use strict";

  function yieldFrame() {
    return new Promise(function (resolve) { setTimeout(resolve, 0); });
  }

  function bytesToLatin1(bytes) {
    const chunks = [];
    const step = 8192;
    for (let i = 0; i < bytes.length; i += step) {
      const slice = bytes.subarray(i, Math.min(i + step, bytes.length));
      chunks.push(String.fromCharCode.apply(null, slice));
    }
    return chunks.join("");
  }

  function utf8Bytes(text) {
    return new TextEncoder().encode(String(text || ""));
  }

  function formatRunStamp(dateObj) {
    const d = dateObj || new Date();
    function p(n) { return String(n).padStart(2, "0"); }
    return (
      d.getUTCFullYear() + "-" + p(d.getUTCMonth() + 1) + "-" + p(d.getUTCDate()) +
      "_" + p(d.getUTCHours()) + p(d.getUTCMinutes()) + p(d.getUTCSeconds()) + "Z"
    );
  }

  function formatFolderLabel(folder) {
    const cleanPath = String(folder.path || folder.name || "").replace(/^\/+/, "");
    return folder.accountName ? (folder.accountName + " / " + cleanPath) : cleanPath;
  }

  function readCriteria(dom) {
    const mode = (dom.matchMode && dom.matchMode.value) || "message-id";
    return {
      mode: mode,
      useMessageId: Boolean(dom.critMessageId && dom.critMessageId.checked),
      useAuthor: dom.critAuthor ? Boolean(dom.critAuthor.checked) : true,
      useRecipients: Boolean(dom.critRecipients && dom.critRecipients.checked),
      useSubject: dom.critSubject ? Boolean(dom.critSubject.checked) : true,
      stripSubjectPrefixes: dom.critStripPrefix ? Boolean(dom.critStripPrefix.checked) : true,
      useAttachments: Boolean(dom.critAttachments && dom.critAttachments.checked),
      dateMode: (dom.critDateMode && dom.critDateMode.value) || "second",
      sizeMode: (dom.critSizeMode && dom.critSizeMode.value) || "ignore"
    };
  }

  function triggerDownload(filename, payload, mimeType, env) {
    if (env && typeof env.onDownload === "function") {
      env.onDownload({ filename: filename, payload: payload, mimeType: mimeType });
      return true;
    }
    const doc = (env && env.document) || (typeof document !== "undefined" ? document : null);
    const UrlApi = (env && env.URL) || (typeof URL !== "undefined" ? URL : null);
    if (!doc || !UrlApi || typeof Blob === "undefined") return false;
    const blob = payload instanceof Blob ? payload : new Blob([payload], { type: mimeType || "application/octet-stream" });
    const url = UrlApi.createObjectURL(blob);
    const a = doc.createElement("a");
    a.href = url;
    a.download = filename;
    a.style.display = "none";
    if (doc.body) doc.body.appendChild(a);
    a.click();
    if (a.parentNode) a.parentNode.removeChild(a);
    setTimeout(function () { UrlApi.revokeObjectURL(url); }, 15000);
    return true;
  }

  function extractHeaderFirst(headersObj, name) {
    if (!headersObj || typeof headersObj !== "object") return "";
    const target = String(name).toLowerCase();
    const keys = Object.keys(headersObj);
    for (let i = 0; i < keys.length; i++) {
      if (keys[i].toLowerCase() === target) {
        const val = headersObj[keys[i]];
        if (Array.isArray(val) && val.length > 0) return String(val[0]);
        if (typeof val === "string") return val;
      }
    }
    return "";
  }

  async function enrichMessages(browserApi, messages, criteria, keepRule, opts) {
    const needRaw = criteria.mode === "raw-sha256";
    const needFull = criteria.mode === "content-sha256" || criteria.mode === "rss-feed";
    const needAttach = Boolean(criteria.useAttachments) || keepRule === "most-attachments";
    if (!needRaw && !needFull && !needAttach) return { aborted: false };
    const signal = opts && opts.signal;
    const onProgress = opts && opts.onProgress;
    const total = messages.length;
    for (let i = 0; i < total; i++) {
      if (signal && signal.aborted) return { aborted: true };
      const m = messages[i];
      if (needRaw) {
        try {
          const rawBytes = await TB.readRawMessageBytes(browserApi, m.id);
          const stripped = Engine.stripVolatileMimeHeaders(bytesToLatin1(rawBytes));
          const digest = await ZipSha.sha256Hex(utf8Bytes(stripped));
          m.rawSha256 = digest;
          m.rawHash = digest;
        } catch (_err) {
          m.rawSha256 = "";
          m.rawHash = "";
        }
      }
      if (needFull && browserApi.messages && typeof browserApi.messages.getFull === "function") {
        try {
          const full = await browserApi.messages.getFull(m.id);
          const canon = Engine.extractCanonicalText(full);
          const digest = canon ? await ZipSha.sha256Hex(utf8Bytes(canon)) : "";
          m.contentSha256 = digest;
          m.bodySha256 = digest;
          m.bodyHash = digest;
          m.canonicalText = canon;
          if (full && full.headers) {
            const link = extractHeaderFirst(full.headers, "content-base") || extractHeaderFirst(full.headers, "x-rss-url");
            if (link) {
              m.contentBase = link;
              m.feedLink = link;
            }
          }
        } catch (_err) {
          m.contentSha256 = "";
          m.bodySha256 = "";
        }
      }
      if (needAttach && browserApi.messages && typeof browserApi.messages.listAttachments === "function") {
        try {
          const atts = await browserApi.messages.listAttachments(m.id);
          const list = Array.isArray(atts) ? atts : [];
          m.attachments = list.map(function (a) {
            return { name: String((a && a.name) || ""), size: Number((a && a.size) || 0), contentType: String((a && a.contentType) || "") };
          });
          m.attachmentCount = list.length;
        } catch (_err) {
          m.attachments = Array.isArray(m.attachments) ? m.attachments : [];
          m.attachmentCount = m.attachments.length;
        }
      }
      if (onProgress && (i % 5 === 0 || i === total - 1)) {
        onProgress(i + 1, total);
      }
      if (i % 10 === 9) await yieldFrame();
    }
    return { aborted: false };
  }

  async function scanFolders(browserApi, selectedFolders, options) {
    const signal = options && options.signal;
    const onProgress = options && options.onProgress;
    const criteria = options.criteria;
    const keepRule = options.keepRule || "oldest";
    const allMessages = [];

    for (let fIdx = 0; fIdx < selectedFolders.length; fIdx++) {
      if (signal && signal.aborted) return { aborted: true };
      const folder = selectedFolders[fIdx];
      const label = formatFolderLabel(folder);
      if (onProgress) {
        onProgress({ phase: "list", done: fIdx, total: selectedFolders.length, label: "Reading " + label + "…" });
      }
      const listed = await TB.listFolderMessages(browserApi, folder, {
        signal: signal,
        onPage: function (count) {
          if (onProgress) {
            onProgress({ phase: "list", done: fIdx, total: selectedFolders.length, label: "Reading " + label + " (" + count + " messages)…" });
          }
        }
      });
      if (listed.aborted) return { aborted: true };
      for (let j = 0; j < listed.messages.length; j++) {
        const raw = listed.messages[j];
        allMessages.push({
          id: raw.id,
          headerMessageId: raw.headerMessageId || "",
          subject: raw.subject || "",
          author: raw.author || "",
          recipients: Array.isArray(raw.recipients) ? raw.recipients.slice() : [],
          ccList: Array.isArray(raw.ccList) ? raw.ccList.slice() : [],
          date: raw.date,
          dateMs: Engine.toTimestampMs(raw.date),
          size: Number(raw.size || 0),
          read: Boolean(raw.read),
          flagged: Boolean(raw.flagged),
          tags: Array.isArray(raw.tags) ? raw.tags.slice() : [],
          attachments: Array.isArray(raw.attachments) ? raw.attachments.slice() : [],
          attachmentCount: typeof raw.attachmentCount === "number" ? raw.attachmentCount : (Array.isArray(raw.attachments) ? raw.attachments.length : 0),
          folderId: folder.key,
          folderKey: folder.key,
          tbFolderId: folder.id || "",
          folderPath: folder.path,
          accountId: folder.accountId,
          accountName: folder.accountName,
          folderLabel: label
        });
      }
    }

    const enrich = await enrichMessages(browserApi, allMessages, criteria, keepRule, {
      signal: signal,
      onProgress: function (done, total) {
        if (onProgress) {
          onProgress({ phase: "hash", done: done, total: total, label: "Inspecting message " + done + " / " + total + "…" });
        }
      }
    });
    if (enrich.aborted) return { aborted: true };

    const grouped = Engine.groupDuplicates(allMessages, {
      criteria: criteria,
      keepRule: keepRule,
      protectFlagged: Boolean(options.protectFlagged),
      protectTagged: Boolean(options.protectTagged),
      folderPriority: Array.isArray(options.folderPriority) ? options.folderPriority : []
    });
    return { aborted: false, grouped: grouped, allMessages: allMessages };
  }

  function toRenderGroups(engineGroups, matchMode) {
    return (engineGroups || []).map(function (g) {
      const firstMsg = (g.items && g.items[0] && g.items[0].msg) || {};
      return {
        id: g.groupId,
        subject: firstMsg.subject || "(no subject)",
        matchMode: matchMode,
        items: (g.items || []).map(function (it) {
          const m = it.msg;
          let action = "skip";
          let protectedReason = "";
          if (it.isKeep) {
            action = "keep";
          } else if (it.isProtected) {
            action = "protected";
            protectedReason = m.flagged ? "Starred" : (Array.isArray(m.tags) && m.tags.length > 0 ? "Tagged" : "Protected");
          } else if (it.selectedForQuarantine) {
            action = "quarantine";
          }
          return {
            uid: m.id,
            id: m.id,
            action: action,
            protectedReason: protectedReason,
            folderLabel: m.folderLabel || m.folderPath || "",
            author: m.author || "",
            dateMs: m.dateMs || Engine.toTimestampMs(m.date),
            size: Number(m.size || 0),
            read: Boolean(m.read),
            flagged: Boolean(m.flagged),
            tags: Array.isArray(m.tags) ? m.tags : [],
            attachmentCount: Number(m.attachmentCount || 0),
            headerMessageId: m.headerMessageId || ""
          };
        })
      };
    });
  }

  function computeSelectionStats(engineGroups) {
    let selectedCount = 0;
    let recoverableBytes = 0;
    const folderKeys = new Set();
    for (let i = 0; i < (engineGroups || []).length; i++) {
      const items = engineGroups[i].items || [];
      for (let j = 0; j < items.length; j++) {
        const it = items[j];
        if (!it.isKeep && !it.isProtected && it.selectedForQuarantine) {
          selectedCount += 1;
          recoverableBytes += Number((it.msg && it.msg.size) || 0);
          if (it.msg && it.msg.folderKey) folderKeys.add(it.msg.folderKey);
        }
      }
    }
    return {
      selectedCount: selectedCount,
      recoverableBytes: recoverableBytes,
      selectedFolderCount: folderKeys.size,
      multiFolder: folderKeys.size > 1
    };
  }

  function buildPreviewCsv(engineGroups, isPro, cfg) {
    const config = cfg || Config;
    const headers = ["group_id", "action", "folder", "subject", "author", "date_iso", "size_bytes", "message_id", "read", "flagged", "tags"];
    const rows = [];
    for (let i = 0; i < (engineGroups || []).length; i++) {
      const g = engineGroups[i];
      for (let j = 0; j < (g.items || []).length; j++) {
        const it = g.items[j];
        const m = it.msg;
        const act = it.isKeep ? "keep" : (it.isProtected ? "protected" : (it.selectedForQuarantine ? "quarantine" : "skip"));
        const dMs = m.dateMs || Engine.toTimestampMs(m.date);
        rows.push([
          g.groupId, act, m.folderLabel || m.folderPath || "", m.subject || "", m.author || "",
          dMs ? new Date(dMs).toISOString() : "", String(m.size || 0), m.headerMessageId || "",
          m.read ? "yes" : "no", m.flagged ? "yes" : "no", (m.tags || []).join(";")
        ]);
      }
    }
    const totalRows = rows.length;
    const truncated = !isPro && totalRows > config.FREE_CSV_LIMIT;
    const outRows = truncated ? rows.slice(0, config.FREE_CSV_LIMIT) : rows;
    return { csvText: ZipSha.buildCsv(headers, outRows, true), rowCount: outRows.length, totalRows: totalRows, truncated: truncated };
  }

  function buildRunCsv(runRecord, isPro, cfg) {
    const config = cfg || Config;
    const headers = ["run_id", "status", "original_folder", "quarantine_folder", "subject", "author", "date_iso", "size_bytes", "message_id", "sha256"];
    const entries = (runRecord && runRecord.entries) || [];
    const rows = entries.map(function (e) {
      return [
        runRecord.runId, e.status || "quarantined", e.originalFolderLabel || e.originalFolderPath || "",
        e.quarantineFolderPath || runRecord.quarantineLabel || "", e.subject || "", e.author || "",
        e.dateMs ? new Date(e.dateMs).toISOString() : "", String(e.size || 0), e.headerMessageId || "", e.rawSha256 || ""
      ];
    });
    const totalRows = rows.length;
    const truncated = !isPro && totalRows > config.FREE_CSV_LIMIT;
    const outRows = truncated ? rows.slice(0, config.FREE_CSV_LIMIT) : rows;
    return { csvText: ZipSha.buildCsv(headers, outRows, true), rowCount: outRows.length, totalRows: totalRows, truncated: truncated };
  }

  async function buildEmlBackupZip(browserApi, allowedItems, runId, opts) {
    const signal = opts && opts.signal;
    const onProgress = opts && opts.onProgress;
    const zipEntries = [];
    const manifestItems = [];
    const shaLines = [];
    for (let i = 0; i < allowedItems.length; i++) {
      if (signal && signal.aborted) return { aborted: true };
      const m = allowedItems[i].msg;
      const rawBytes = await TB.readRawMessageBytes(browserApi, m.id);
      const digest = await ZipSha.sha256Hex(rawBytes);
      const idxStr = String(i + 1).padStart(4, "0");
      const base = ZipSha.safeFilename((m.subject || "message").slice(0, 60), "message");
      const relName = "emails/" + idxStr + "_" + base + ".eml";
      zipEntries.push({ name: relName, data: rawBytes, date: m.dateMs ? new Date(m.dateMs) : new Date() });
      manifestItems.push({
        path: relName, sha256: digest, bytes: rawBytes.length, originalFolder: m.folderLabel || m.folderPath || "",
        headerMessageId: m.headerMessageId || "", subject: m.subject || "", author: m.author || "", dateIso: m.dateMs ? new Date(m.dateMs).toISOString() : ""
      });
      shaLines.push(digest + "  " + relName);
      if (onProgress && (i % 5 === 0 || i === allowedItems.length - 1)) onProgress(i + 1, allowedItems.length);
      if (i % 10 === 9) await yieldFrame();
    }
    const manifestObj = { app: Config.APP_NAME, version: Config.APP_VERSION, runId: runId, createdAt: new Date().toISOString(), count: manifestItems.length, items: manifestItems };
    zipEntries.push({ name: "manifest-sha256.json", data: utf8Bytes(JSON.stringify(manifestObj, null, 2)) });
    zipEntries.push({ name: "SHA256SUMS.txt", data: utf8Bytes(shaLines.join("\n") + "\n") });
    const built = ZipSha.buildStoredZip(zipEntries);
    return { aborted: false, bytes: built.bytes, entryCount: built.entryCount, manifest: manifestObj, filename: "dedupeguard-backup-" + runId + ".zip" };
  }

  async function loadHistory(browserApi, cfg) {
    const key = (cfg || Config).STORAGE_KEYS.HISTORY;
    const data = await browserApi.storage.local.get(key);
    return Array.isArray(data && data[key]) ? data[key] : [];
  }

  async function saveHistory(browserApi, runs, cfg) {
    const config = cfg || Config;
    const trimmed = (runs || []).slice(0, config.MAX_HISTORY_RUNS);
    await browserApi.storage.local.set({ [config.STORAGE_KEYS.HISTORY]: trimmed });
    return trimmed;
  }

  async function executeQuarantine(browserApi, params) {
    const config = params.config || Config;
    const stats = computeSelectionStats(params.engineGroups);
    const plan = Engine.collectQuarantinePlan(params.engineGroups, { isPro: Boolean(params.isPro), multiFolder: stats.multiFolder });
    if (plan.allowed.length === 0) {
      return { ok: false, reason: plan.reason || "nothing_selected", plan: plan };
    }
    const runStamp = formatRunStamp(new Date());
    const runId = "run-" + runStamp + "-" + Math.random().toString(36).slice(2, 6);
    let zipResult = null;
    if (params.exportZip && params.isPro) {
      zipResult = await buildEmlBackupZip(browserApi, plan.allowed, runId, { signal: params.signal, onProgress: params.onZipProgress });
      if (zipResult.aborted) return { ok: false, reason: "aborted", plan: plan };
    }

    const accountMap = new Map();
    (params.accounts || []).forEach(function (a) { accountMap.set(a.id, a); });
    const localAcc = TB.findLocalFoldersAccount(params.accounts || []);
    const buckets = new Map();
    for (let i = 0; i < plan.allowed.length; i++) {
      const item = plan.allowed[i];
      const targetAcc = (params.quarantineTarget === "local" && localAcc) ? localAcc : (accountMap.get(item.msg.accountId) || localAcc || (params.accounts && params.accounts[0]));
      if (!targetAcc) return { ok: false, reason: "no_target_account", plan: plan };
      if (!buckets.has(targetAcc.id)) buckets.set(targetAcc.id, { account: targetAcc, items: [] });
      buckets.get(targetAcc.id).items.push(item);
    }

    const qFolders = [];
    const entries = [];
    let totalMoved = 0;
    let totalFailed = 0;
    let totalBytes = 0;
    const movedIdSet = new Set();

    for (const bucket of buckets.values()) {
      const qFolder = await TB.ensureQuarantineFolder(browserApi, bucket.account, config.QUARANTINE_ROOT_NAME, runStamp);
      qFolders.push({ folderId: qFolder.id, folderKey: qFolder.key, accountId: qFolder.accountId, accountName: qFolder.accountName, folderPath: qFolder.path, name: qFolder.name });
      const ids = bucket.items.map(function (x) { return x.msg.id; });
      const res = await TB.moveMessagesInChunks(browserApi, ids, qFolder, { chunkSize: config.MOVE_CHUNK_SIZE, signal: params.signal, onProgress: params.onMoveProgress });
      const okSet = new Set(res.movedIds);
      const errMap = new Map();
      res.failed.forEach(function (f) { errMap.set(f.id, f.error); });
      for (let i = 0; i < bucket.items.length; i++) {
        const m = bucket.items[i].msg;
        const moved = okSet.has(m.id);
        if (moved) {
          totalMoved += 1;
          totalBytes += Number(m.size || 0);
          movedIdSet.add(m.id);
        } else {
          totalFailed += 1;
        }
        entries.push({
          originalMessageId: m.id,
          originalFolderId: m.folderKey,
          originalTbFolderId: m.tbFolderId || "",
          originalFolderKey: m.folderKey,
          originalAccountId: m.accountId,
          originalFolderPath: m.folderPath,
          originalFolderLabel: m.folderLabel,
          quarantineFolderPath: qFolder.path,
          headerMessageId: m.headerMessageId || "",
          subject: m.subject || "",
          author: m.author || "",
          date: m.dateMs || 0,
          dateMs: m.dateMs || 0,
          size: Number(m.size || 0),
          rawSha256: m.rawSha256 || "",
          status: moved ? "quarantined" : "failed",
          error: errMap.get(m.id) || ""
        });
      }
    }

    const runRecord = {
      runId: runId,
      createdAt: new Date().toISOString(),
      matchMode: params.matchMode || "message-id",
      quarantineLabel: qFolders.map(function (q) { return (q.accountName ? q.accountName + " / " : "") + String(q.folderPath || q.name).replace(/^\/+/, ""); }).join("; "),
      quarantineFolders: qFolders,
      totalMoved: totalMoved,
      totalBytes: totalBytes,
      totalFailed: totalFailed,
      deferredCount: plan.deferredCount,
      zipExported: Boolean(zipResult),
      entries: entries
    };
    const existing = await loadHistory(browserApi, config);
    const updatedHistory = await saveHistory(browserApi, [runRecord].concat(existing), config);
    const csvResult = params.exportCsv ? buildRunCsv(runRecord, Boolean(params.isPro), config) : null;
    return { ok: true, runRecord: runRecord, history: updatedHistory, movedIdSet: movedIdSet, zipResult: zipResult, csvResult: csvResult, plan: plan };
  }

  async function executeRollback(browserApi, runId, cfg) {
    const config = cfg || Config;
    const runs = await loadHistory(browserApi, config);
    const run = runs.find(function (r) { return r && r.runId === runId; });
    if (!run) return { ok: false, reason: "run_not_found" };
    const pending = (run.entries || []).filter(function (e) { return e.status === "quarantined"; });
    if (pending.length === 0) return { ok: false, reason: "nothing_to_restore" };

    const qMessages = [];
    const qList = Array.isArray(run.quarantineFolders) ? run.quarantineFolders : [];
    for (let i = 0; i < qList.length; i++) {
      const resolved = await TB.resolveFolderByRecord(browserApi, qList[i]);
      if (!resolved) continue;
      const listed = await TB.listFolderMessages(browserApi, resolved, {});
      for (let j = 0; j < listed.messages.length; j++) qMessages.push(listed.messages[j]);
    }

    const matched = Engine.matchRollbackMessages(pending, qMessages);
    const folderMetaById = new Map();
    pending.forEach(function (e) {
      if (!folderMetaById.has(e.originalFolderId)) {
        folderMetaById.set(e.originalFolderId, {
          folderId: e.originalTbFolderId || e.originalFolderId,
          folderKey: e.originalFolderKey || e.originalFolderId,
          accountId: e.originalAccountId,
          folderPath: e.originalFolderPath
        });
      }
    });

    let restoredCount = 0;
    let failedCount = 0;
    const missingFolders = [];
    const restoredTargets = new Set();
    for (const pair of matched.matchedByTarget.entries()) {
      const targetKey = pair[0];
      const msgIds = pair[1];
      const dest = await TB.resolveFolderByRecord(browserApi, folderMetaById.get(targetKey));
      if (!dest) {
        missingFolders.push(targetKey);
        failedCount += msgIds.length;
        continue;
      }
      const moveRes = await TB.moveMessagesInChunks(browserApi, msgIds, dest, { chunkSize: config.MOVE_CHUNK_SIZE });
      restoredCount += moveRes.movedIds.length;
      failedCount += moveRes.failed.length;
      if (moveRes.movedIds.length > 0 && moveRes.failed.length === 0) restoredTargets.add(targetKey);
    }

    const unmatchedSet = new Set(matched.unmatched || []);
    for (let i = 0; i < (run.entries || []).length; i++) {
      const e = run.entries[i];
      if (e.status === "quarantined" && !unmatchedSet.has(e) && restoredTargets.has(e.originalFolderId)) {
        e.status = "restored";
      }
    }
    const updatedRuns = await saveHistory(browserApi, runs, config);
    return { ok: true, restoredCount: restoredCount, failedCount: failedCount, unmatchedCount: (matched.unmatched || []).length, missingFolders: missingFolders, history: updatedRuns };
  }

  return {
    formatRunStamp: formatRunStamp,
    readCriteria: readCriteria,
    triggerDownload: triggerDownload,
    scanFolders: scanFolders,
    toRenderGroups: toRenderGroups,
    computeSelectionStats: computeSelectionStats,
    buildPreviewCsv: buildPreviewCsv,
    buildRunCsv: buildRunCsv,
    buildEmlBackupZip: buildEmlBackupZip,
    loadHistory: loadHistory,
    saveHistory: saveHistory,
    executeQuarantine: executeQuarantine,
    executeRollback: executeRollback
  };
});
