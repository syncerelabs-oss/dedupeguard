/* DedupeGuard Thunderbird MV2 MailExtension API adapter (TB 128–153+ ESR).
 * SYNCERELABS LLC — Handles MailFolder/MailFolderId compatibility, safe paginated
 * folder reads, lossless RFC 5322 raw bytes, chunked moves, and quarantine lookup.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.DedupeGuardTB = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const DEFAULT_MOVE_CHUNK_SIZE = 25;
  const INFO_CONCURRENCY = 4;

  function folderKey(folder) {
    if (!folder) return "";
    if (typeof folder.id === "string" && folder.id.length > 0) return folder.id;
    if (folder.accountId && typeof folder.path === "string") {
      return folder.accountId + "::" + folder.path;
    }
    return "";
  }

  function folderApiRef(folder) {
    if (!folder) return null;
    if (typeof folder === "string") return folder;
    if (folder.ref) return folder.ref;
    return folder;
  }

  function folderTargetIdOrObj(folder) {
    const raw = folderApiRef(folder);
    if (raw && typeof raw === "object" && typeof raw.id === "string" && raw.id.length > 0) {
      return raw.id;
    }
    return raw;
  }

  function yieldToUi() {
    return new Promise((resolve) => setTimeout(resolve, 0));
  }

  async function getChildFolders(browserApi, parent) {
    if (parent && Array.isArray(parent.subFolders) && parent.subFolders.length > 0) {
      return parent.subFolders;
    }
    if (browserApi.folders && typeof browserApi.folders.getSubFolders === "function") {
      try {
        const children = await browserApi.folders.getSubFolders(folderTargetIdOrObj(parent), false);
        if (Array.isArray(children)) return children;
      } catch (_err) {
        try {
          const children = await browserApi.folders.getSubFolders(folderApiRef(parent), false);
          if (Array.isArray(children)) return children;
        } catch (_err2) {
          return Array.isArray(parent && parent.folders) ? parent.folders : [];
        }
      }
    }
    if (parent && Array.isArray(parent.folders)) return parent.folders;
    return [];
  }

  function normalizeSpecialUse(folder) {
    if (Array.isArray(folder.specialUse) && folder.specialUse.length > 0) {
      return folder.specialUse.map((s) => String(s).toLowerCase());
    }
    if (typeof folder.type === "string" && folder.type) {
      return [folder.type.toLowerCase()];
    }
    return [];
  }

  async function populateFolderCounts(browserApi, descriptors) {
    if (!browserApi.folders || typeof browserApi.folders.getFolderInfo !== "function") return;
    let cursor = 0;
    async function worker() {
      while (cursor < descriptors.length) {
        const item = descriptors[cursor++];
        try {
          const info = await browserApi.folders.getFolderInfo(folderTargetIdOrObj(item));
          if (info && typeof info.totalMessageCount === "number") {
            item.totalMessageCount = info.totalMessageCount;
          }
        } catch (_err) {
          // Virtual or disconnected folders may omit counts.
        }
      }
    }
    const workers = [];
    const count = Math.min(INFO_CONCURRENCY, descriptors.length);
    for (let i = 0; i < count; i++) workers.push(worker());
    await Promise.all(workers);
  }

  async function listAccountTrees(browserApi, opts) {
    const includeCounts = !(opts && opts.includeCounts === false);
    const accounts = await browserApi.accounts.list(true);
    const folders = [];
    const normalizedAccounts = [];
    const seen = new Set();

    async function walk(account, node, depth) {
      const key = folderKey(node);
      if (!key || seen.has(key)) return;
      seen.add(key);
      const specialUse = normalizeSpecialUse(node);
      const desc = {
        key: key,
        id: typeof node.id === "string" ? node.id : "",
        ref: node,
        accountId: node.accountId || account.id,
        accountName: account.name || account.id,
        accountType: account.type || "unknown",
        name: node.name || (node.path ? node.path.split("/").pop() : "Folder"),
        path: typeof node.path === "string" ? node.path : "/" + (node.name || ""),
        depth: depth,
        type: specialUse[0] || "",
        specialUse: specialUse,
        isAccountRoot: Boolean(node.isRoot),
        totalMessageCount: typeof node.totalMessageCount === "number" ? node.totalMessageCount : null
      };
      folders.push(desc);
      const children = await getChildFolders(browserApi, node);
      for (const child of children) {
        await walk(account, child, depth + 1);
      }
    }

    for (const acc of (accounts || [])) {
      if (acc.type === "nntp" && !(opts && opts.includeNews)) {
        continue;
      }
      normalizedAccounts.push({
        id: acc.id,
        name: acc.name || acc.id,
        type: acc.type || "unknown",
        rootFolder: acc.rootFolder || null,
        ref: acc
      });
      let topFolders = Array.isArray(acc.folders) && acc.folders.length > 0 ? acc.folders : [];
      if (topFolders.length === 0 && acc.rootFolder) {
        topFolders = await getChildFolders(browserApi, acc.rootFolder);
      }
      for (const folder of topFolders) {
        await walk(acc, folder, 0);
      }
    }

    if (includeCounts && folders.length > 0) {
      await populateFolderCounts(browserApi, folders);
    }

    return { accounts: normalizedAccounts, folders: folders };
  }

  function findLocalFoldersAccount(accounts) {
    if (!Array.isArray(accounts)) return null;
    return accounts.find((a) => a && a.type === "none") || null;
  }

  async function listFolderMessages(browserApi, folder, opts) {
    const signal = opts && opts.signal;
    const onPage = opts && opts.onPage;
    const results = [];
    let page;
    try {
      page = await browserApi.messages.list(folderTargetIdOrObj(folder));
    } catch (_err) {
      page = await browserApi.messages.list(folderApiRef(folder));
    }
    let pageNum = 0;
    while (page) {
      if (signal && signal.aborted) {
        return { messages: results, aborted: true };
      }
      if (Array.isArray(page.messages) && page.messages.length > 0) {
        for (const msg of page.messages) {
          results.push(msg);
        }
        if (onPage) onPage(results.length);
      }
      if (!page.id) break;
      pageNum += 1;
      if (pageNum % 3 === 0) await yieldToUi();
      page = await browserApi.messages.continueList(page.id);
    }
    return { messages: results, aborted: false };
  }

  async function readRawMessageBytes(browserApi, messageId) {
    let raw;
    try {
      raw = await browserApi.messages.getRaw(messageId, { data_format: "File" });
    } catch (_err) {
      raw = await browserApi.messages.getRaw(messageId);
    }
    if (raw instanceof Uint8Array) return raw;
    if (raw && typeof raw.arrayBuffer === "function") {
      const buf = await raw.arrayBuffer();
      return new Uint8Array(buf);
    }
    if (raw instanceof ArrayBuffer) {
      return new Uint8Array(raw);
    }
    if (typeof raw === "string") {
      const bytes = new Uint8Array(raw.length);
      for (let i = 0; i < raw.length; i++) {
        bytes[i] = raw.charCodeAt(i) & 0xff;
      }
      return bytes;
    }
    throw new Error("Unsupported raw message payload for message " + String(messageId));
  }

  async function createChildFolderSafe(browserApi, parentRef, childName) {
    const candidates = [folderTargetIdOrObj(parentRef), folderApiRef(parentRef)];
    let lastErr = null;
    for (const target of candidates) {
      if (!target) continue;
      try {
        return await browserApi.folders.create(target, childName);
      } catch (err) {
        lastErr = err;
      }
    }
    throw lastErr || new Error("Failed to create folder " + childName);
  }

  async function listDirectChildrenFresh(browserApi, accountOrFolder) {
    if (browserApi.folders && typeof browserApi.folders.getSubFolders === "function") {
      try {
        const ref = accountOrFolder.rootFolder ? accountOrFolder.rootFolder : accountOrFolder;
        const list = await browserApi.folders.getSubFolders(folderTargetIdOrObj(ref), false);
        if (Array.isArray(list)) return list;
      } catch (_err) {
        // Fall through to accounts.get.
      }
    }
    if (accountOrFolder && accountOrFolder.id && browserApi.accounts && typeof browserApi.accounts.get === "function") {
      try {
        const fresh = await browserApi.accounts.get(accountOrFolder.id, true);
        if (fresh && Array.isArray(fresh.folders)) return fresh.folders;
      } catch (_err) {
        // Ignore fallback error.
      }
    }
    return Array.isArray(accountOrFolder && accountOrFolder.folders) ? accountOrFolder.folders : [];
  }

  async function ensureQuarantineFolder(browserApi, account, rootName, runFolderName) {
    const parentTarget = account.rootFolder || account.ref || account.id;
    let topChildren = await listDirectChildrenFresh(browserApi, account);
    let qRoot = topChildren.find((f) => f && f.name === rootName);
    if (!qRoot) {
      try {
        qRoot = await createChildFolderSafe(browserApi, parentTarget, rootName);
      } catch (_err) {
        topChildren = await listDirectChildrenFresh(browserApi, account);
        qRoot = topChildren.find((f) => f && f.name === rootName);
        if (!qRoot) throw _err;
      }
    }
    const existingRuns = await listDirectChildrenFresh(browserApi, qRoot);
    const usedNames = new Set(existingRuns.map((f) => f && f.name).filter(Boolean));
    let finalName = runFolderName;
    let suffix = 2;
    while (usedNames.has(finalName)) {
      finalName = runFolderName + "-" + suffix;
      suffix += 1;
    }
    const runFolder = await createChildFolderSafe(browserApi, qRoot, finalName);
    return {
      key: folderKey(runFolder),
      id: typeof runFolder.id === "string" ? runFolder.id : "",
      ref: runFolder,
      accountId: runFolder.accountId || account.id,
      accountName: account.name || account.id,
      name: runFolder.name || finalName,
      path: runFolder.path || ("/" + rootName + "/" + finalName)
    };
  }

  async function callMoveCompat(browserApi, ids, destFolder) {
    const dest = folderTargetIdOrObj(destFolder);
    try {
      await browserApi.messages.move(ids, dest, { isUserAction: true });
    } catch (err) {
      const msg = String(err && err.message ? err.message : err);
      if (/incorrect argument|unexpected property|isUserAction/i.test(msg)) {
        await browserApi.messages.move(ids, folderApiRef(destFolder));
      } else {
        throw err;
      }
    }
  }

  async function moveMessagesInChunks(browserApi, messageIds, destFolder, opts) {
    const chunkSize = Math.max(1, Math.min(200, (opts && opts.chunkSize) || DEFAULT_MOVE_CHUNK_SIZE));
    const signal = opts && opts.signal;
    const onProgress = opts && opts.onProgress;
    const movedIds = [];
    const failed = [];
    let aborted = false;

    for (let i = 0; i < messageIds.length; i += chunkSize) {
      if (signal && signal.aborted) {
        aborted = true;
        break;
      }
      const chunk = messageIds.slice(i, i + chunkSize);
      try {
        await callMoveCompat(browserApi, chunk, destFolder);
        for (const id of chunk) movedIds.push(id);
      } catch (_chunkErr) {
        // Isolate single-message failures so one vanished/locked IMAP item does not stall the run.
        for (const id of chunk) {
          if (signal && signal.aborted) {
            aborted = true;
            break;
          }
          try {
            await callMoveCompat(browserApi, [id], destFolder);
            movedIds.push(id);
          } catch (singleErr) {
            failed.push({ id: id, error: String(singleErr && singleErr.message ? singleErr.message : singleErr) });
          }
        }
      }
      if (onProgress) {
        onProgress({ moved: movedIds.length, failed: failed.length, total: messageIds.length });
      }
      await yieldToUi();
    }

    return { movedIds: movedIds, failed: failed, aborted: aborted };
  }

  async function resolveFolderByRecord(browserApi, target) {
    if (!target) return null;
    if (target.folderId && browserApi.folders && typeof browserApi.folders.get === "function") {
      try {
        const found = await browserApi.folders.get(target.folderId, false);
        if (found) {
          return { key: folderKey(found), id: found.id || target.folderId, ref: found, accountId: found.accountId || target.accountId, path: found.path || target.folderPath, name: found.name || "" };
        }
      } catch (_err) {
        // Fall through to full tree match.
      }
    }
    const tree = await listAccountTrees(browserApi, { includeCounts: false });
    return tree.folders.find((f) =>
      (target.folderKey && f.key === target.folderKey) ||
      (target.accountId && target.folderPath && f.accountId === target.accountId && f.path === target.folderPath)
    ) || null;
  }

  return {
    DEFAULT_MOVE_CHUNK_SIZE: DEFAULT_MOVE_CHUNK_SIZE,
    folderKey: folderKey,
    listAccountTrees: listAccountTrees,
    findLocalFoldersAccount: findLocalFoldersAccount,
    listFolderMessages: listFolderMessages,
    readRawMessageBytes: readRawMessageBytes,
    ensureQuarantineFolder: ensureQuarantineFolder,
    moveMessagesInChunks: moveMessagesInChunks,
    resolveFolderByRecord: resolveFolderByRecord
  };
});
