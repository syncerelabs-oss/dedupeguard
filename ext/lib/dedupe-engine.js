"use strict";

(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  } else {
    root.DedupeEngine = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  const FREE_BATCH_LIMIT = 100;
  const FREE_CSV_LIMIT = 250;
  const QUARANTINE_ROOT_NAME = "DedupeGuard-Quarantine";
  const EXCLUDED_SPECIAL_TYPES = new Set([
    "drafts",
    "outbox",
    "templates",
    "trash",
    "junk"
  ]);
  const SUBJECT_PREFIX_RE = /^(?:(?:re|fwd|fw|aw|wg|tr|sv|vs|odp|r|rif|enc|res)\s*(?:\[\d+\])?\s*:\s*)+/i;
  const VOLATILE_HEADERS = new Set([
    "received",
    "delivered-to",
    "x-received",
    "x-original-to",
    "return-path",
    "x-mozilla-status",
    "x-mozilla-status2",
    "x-mozilla-keys",
    "arc-seal",
    "arc-message-signature",
    "arc-authentication-results",
    "authentication-results",
    "dkim-signature",
    "domainkey-signature",
    "x-gm-message-state",
    "x-gm-gg",
    "x-google-smtp-source",
    "x-ms-exchange-organization-authas",
    "x-ms-exchange-organization-authsource",
    "x-ms-exchange-crosstenant-id",
    "x-forefront-antispam-report",
    "x-spam-score",
    "x-spam-status",
    "x-spam-flag",
    "status",
    "x-status",
    "x-uid",
    "x-uidl"
  ]);

  function normalizeMessageId(raw) {
    if (typeof raw !== "string") return "";
    let s = raw.trim().toLowerCase();
    if (!s) return "";
    if (s.startsWith("<") && s.endsWith(">")) {
      s = s.slice(1, -1).trim();
    }
    s = s.replace(/\s+/g, "");
    return s;
  }

  function normalizeAddress(raw) {
    if (typeof raw !== "string") return "";
    const s = raw.trim().toLowerCase();
    if (!s) return "";
    const angle = s.match(/<([^<>\s]+@[^<>\s]+)>/);
    if (angle) return angle[1];
    return s.replace(/\s+/g, " ");
  }

  function normalizeAddressList(list) {
    if (!Array.isArray(list)) return normalizeAddress(list || "");
    return list.map(normalizeAddress).filter(Boolean).sort().join(",");
  }

  function normalizeSubject(raw, stripPrefixes) {
    if (typeof raw !== "string") return "";
    let s = raw.normalize("NFKC").trim().replace(/\s+/g, " ");
    if (stripPrefixes) {
      s = s.replace(SUBJECT_PREFIX_RE, "").trim();
    }
    return s.toLowerCase();
  }

  function toTimestampMs(dateVal) {
    if (dateVal instanceof Date) {
      const t = dateVal.getTime();
      return Number.isFinite(t) ? t : 0;
    }
    if (typeof dateVal === "number") return Number.isFinite(dateVal) ? dateVal : 0;
    if (typeof dateVal === "string" && dateVal.trim()) {
      const t = Date.parse(dateVal);
      return Number.isFinite(t) ? t : 0;
    }
    return 0;
  }

  function formatDateBucket(ms, mode) {
    if (!ms || mode === "ignore") return "";
    if (mode === "second") return String(Math.floor(ms / 1000));
    if (mode === "minute") return String(Math.floor(ms / 60000));
    if (mode === "day") return String(Math.floor(ms / 86400000));
    return String(Math.floor(ms / 1000));
  }

  function formatSizeBucket(size, mode) {
    const n = Number(size) || 0;
    if (mode === "ignore") return "";
    if (mode === "exact") return String(n);
    if (mode === "approx2") {
      if (n <= 512) return "small:" + Math.round(n / 64);
      const step = Math.max(128, Math.round(n * 0.02));
      return "approx:" + Math.round(n / step);
    }
    return String(n);
  }

  function isQuarantineFolder(folder) {
    if (!folder) return false;
    const path = String(folder.path || folder.name || "").toLowerCase();
    return path.includes(QUARANTINE_ROOT_NAME.toLowerCase());
  }

  function isExcludedByDefault(folder) {
    if (!folder) return true;
    if (isQuarantineFolder(folder)) return true;
    const special = Array.isArray(folder.specialUse)
      ? folder.specialUse
      : (folder.type ? [folder.type] : []);
    for (const t of special) {
      if (EXCLUDED_SPECIAL_TYPES.has(String(t).toLowerCase())) return true;
    }
    return false;
  }

  function stripVolatileMimeHeaders(rawText) {
    if (typeof rawText !== "string") return "";
    const unified = rawText.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    const splitIdx = unified.indexOf("\n\n");
    const headerBlock = splitIdx === -1 ? unified : unified.slice(0, splitIdx);
    const bodyBlock = splitIdx === -1 ? "" : unified.slice(splitIdx + 2);
    const kept = [];
    const lines = headerBlock.split("\n");
    let skipping = false;
    for (const line of lines) {
      if (/^[ \t]/.test(line)) {
        if (!skipping) kept.push(line.trim());
        continue;
      }
      const colon = line.indexOf(":");
      if (colon === -1) {
        skipping = false;
        kept.push(line.trim());
        continue;
      }
      const key = line.slice(0, colon).trim().toLowerCase();
      if (VOLATILE_HEADERS.has(key)) {
        skipping = true;
      } else {
        skipping = false;
        kept.push(key + ": " + line.slice(colon + 1).trim());
      }
    }
    kept.sort();
    return kept.join("\n") + "\n\n" + bodyBlock.trimEnd();
  }

  function extractCanonicalText(messagePart) {
    const textParts = [];
    const attachMeta = [];
    function walk(part) {
      if (!part || typeof part !== "object") return;
      const ctype = String(part.contentType || "").toLowerCase().split(";")[0].trim();
      const name = String(part.name || "").trim().toLowerCase();
      if (name && ctype !== "text/plain" && ctype !== "text/html") {
        attachMeta.push(name + ":" + (Number(part.size) || 0));
      }
      if (typeof part.body === "string" && part.body.length > 0) {
        if (ctype === "text/plain" || ctype === "text/html" || !ctype) {
          const cleaned = ctype === "text/html"
            ? part.body.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ")
            : part.body;
          textParts.push(cleaned.replace(/\s+/g, " ").trim().toLowerCase());
        }
      }
      if (Array.isArray(part.parts)) {
        for (const child of part.parts) walk(child);
      }
    }
    walk(messagePart);
    attachMeta.sort();
    return "BODY:" + textParts.join("\n") + "\nATT:" + attachMeta.join("|");
  }

  function buildMatchKey(msg, criteria) {
    const mode = criteria.mode || "message-id";
    if (mode === "message-id") {
      const mid = normalizeMessageId(msg.headerMessageId);
      if (!mid) return null;
      return "mid:" + mid;
    }
    if (mode === "raw-sha256") {
      return msg.rawSha256 ? "raw:" + msg.rawSha256 : null;
    }
    if (mode === "content-sha256") {
      if (!msg.contentSha256) return null;
      const parts = ["cnt:" + msg.contentSha256];
      if (criteria.useSubject !== false) {
        parts.push("s:" + normalizeSubject(msg.subject, Boolean(criteria.stripSubjectPrefixes)));
      }
      if (criteria.useAuthor !== false) {
        parts.push("a:" + normalizeAddress(msg.author));
      }
      return parts.join("\u001f");
    }
    if (mode === "rss-feed") {
      const subj = normalizeSubject(msg.subject, false);
      const link = String(msg.contentBase || "").trim().toLowerCase();
      if (!subj && !link && !msg.contentSha256) return null;
      return ["rss", subj, link || normalizeAddress(msg.author), msg.contentSha256 || ""].join("\u001f");
    }
    // Custom header signature mode
    const parts = [];
    if (criteria.useMessageId) {
      const mid = normalizeMessageId(msg.headerMessageId);
      if (!mid) return null;
      parts.push("mid:" + mid);
    }
    if (criteria.useAuthor) {
      parts.push("a:" + normalizeAddress(msg.author));
    }
    if (criteria.useRecipients) {
      parts.push("r:" + normalizeAddressList(msg.recipients));
    }
    if (criteria.useSubject) {
      parts.push("s:" + normalizeSubject(msg.subject, Boolean(criteria.stripSubjectPrefixes)));
    }
    if (criteria.dateMode && criteria.dateMode !== "ignore") {
      const db = formatDateBucket(toTimestampMs(msg.date), criteria.dateMode);
      if (!db) return null;
      parts.push("d:" + db);
    }
    if (criteria.sizeMode && criteria.sizeMode !== "ignore") {
      parts.push("z:" + formatSizeBucket(msg.size, criteria.sizeMode));
    }
    if (criteria.useAttachments) {
      const att = Array.isArray(msg.attachmentSig) ? msg.attachmentSig.join(",") : "";
      parts.push("att:" + att);
    }
    if (parts.length === 0) return null;
    // Avoid collapsing completely empty metadata tuples.
    const hasNonEmptyValue = parts.some((p) => p.slice(p.indexOf(":") + 1).length > 0);
    return hasNonEmptyValue ? "hdr:" + parts.join("\u001f") : null;
  }

  function compareForKeep(a, b, keepRule, folderPriorityMap) {
    if (keepRule === "folder-priority" && folderPriorityMap) {
      const ra = folderPriorityMap.has(a.folderKey) ? folderPriorityMap.get(a.folderKey) : 1e9;
      const rb = folderPriorityMap.has(b.folderKey) ? folderPriorityMap.get(b.folderKey) : 1e9;
      if (ra !== rb) return ra - rb;
    } else if (keepRule === "newest") {
      const diff = toTimestampMs(b.date) - toTimestampMs(a.date);
      if (diff !== 0) return diff;
    } else if (keepRule === "largest") {
      const diff = (Number(b.size) || 0) - (Number(a.size) || 0);
      if (diff !== 0) return diff;
    } else if (keepRule === "prefer-read") {
      if (Boolean(a.read) !== Boolean(b.read)) return a.read ? -1 : 1;
    } else if (keepRule === "prefer-flagged") {
      if (Boolean(a.flagged) !== Boolean(b.flagged)) return a.flagged ? -1 : 1;
    } else if (keepRule === "most-attachments") {
      const diff = (Number(b.attachmentCount) || 0) - (Number(a.attachmentCount) || 0);
      if (diff !== 0) return diff;
    } else if (keepRule === "most-tags") {
      const ta = Array.isArray(a.tags) ? a.tags.length : 0;
      const tb = Array.isArray(b.tags) ? b.tags.length : 0;
      if (tb !== ta) return tb - ta;
    }
    // Deterministic tie-breakers: oldest date -> largest size -> smallest numeric id
    const dt = toTimestampMs(a.date) - toTimestampMs(b.date);
    if (dt !== 0) return dt;
    const sz = (Number(b.size) || 0) - (Number(a.size) || 0);
    if (sz !== 0) return sz;
    return String(a.id).localeCompare(String(b.id), undefined, { numeric: true });
  }

  function groupDuplicates(messages, options) {
    const criteria = (options && options.criteria) || { mode: "message-id" };
    const keepRule = (options && options.keepRule) || "oldest";
    const protectFlagged = options && options.protectFlagged !== undefined ? Boolean(options.protectFlagged) : true;
    const protectTagged = Boolean(options && options.protectTagged);
    const priorityOrder = Array.isArray(options && options.folderPriority) ? options.folderPriority : [];
    const folderPriorityMap = new Map();
    priorityOrder.forEach((fk, idx) => folderPriorityMap.set(fk, idx));

    const buckets = new Map();
    let skippedNoKey = 0;
    for (const msg of messages) {
      const key = buildMatchKey(msg, criteria);
      if (!key) {
        skippedNoKey += 1;
        continue;
      }
      let arr = buckets.get(key);
      if (!arr) {
        arr = [];
        buckets.set(key, arr);
      }
      arr.push(msg);
    }

    const groups = [];
    let totalDuplicates = 0;
    let recoverableBytes = 0;
    let protectedSkipped = 0;

    let groupIndex = 0;
    for (const [key, list] of buckets.entries()) {
      if (list.length < 2) continue;
      const sorted = list.slice().sort((a, b) => compareForKeep(a, b, keepRule, folderPriorityMap));
      // Keep index 0 strictly guaranteed.
      const keepId = sorted[0].id;
      const items = sorted.map((msg, idx) => {
        const isProtected = idx > 0 && (
          (protectFlagged && Boolean(msg.flagged)) ||
          (protectTagged && Array.isArray(msg.tags) && msg.tags.length > 0)
        );
        if (isProtected) protectedSkipped += 1;
        const selectedForQuarantine = idx > 0 && !isProtected;
        if (selectedForQuarantine) {
          totalDuplicates += 1;
          recoverableBytes += Number(msg.size) || 0;
        }
        return {
          msg,
          isKeep: idx === 0,
          isProtected,
          selectedForQuarantine
        };
      });
      groupIndex += 1;
      groups.push({
        groupId: "G" + groupIndex,
        key,
        keepId,
        count: items.length,
        items
      });
    }

    return {
      groups,
      scannedCount: messages.length,
      skippedNoKey,
      groupCount: groups.length,
      totalDuplicates,
      recoverableBytes,
      protectedSkipped
    };
  }

  function setGroupKeeper(group, newKeepId) {
    if (!group || !Array.isArray(group.items)) return false;
    if (!group.items.some((it) => it.msg.id === newKeepId)) return false;
    group.keepId = newKeepId;
    for (const it of group.items) {
      if (it.msg.id === newKeepId) {
        it.isKeep = true;
        it.selectedForQuarantine = false;
      } else {
        it.isKeep = false;
        it.selectedForQuarantine = !it.isProtected;
      }
    }
    return true;
  }

  function collectQuarantinePlan(groups, entitlement) {
    const isPro = Boolean(entitlement && entitlement.isPro);
    const multiFolder = Boolean(entitlement && entitlement.multiFolder);
    const selected = [];
    for (const g of groups) {
      const keptCount = g.items.filter((it) => it.isKeep || !it.selectedForQuarantine).length;
      if (keptCount < 1) {
        throw new Error("Safety invariant violation: group " + g.groupId + " would quarantine every copy.");
      }
      for (const it of g.items) {
        if (!it.isKeep && it.selectedForQuarantine) {
          selected.push({ groupId: g.groupId, keepId: g.keepId, msg: it.msg });
        }
      }
    }
    if (!isPro && multiFolder) {
      return {
        allowed: [],
        deferredCount: selected.length,
        reason: "multi-folder-pro-required",
        totalSelected: selected.length
      };
    }
    if (!isPro && selected.length > FREE_BATCH_LIMIT) {
      return {
        allowed: selected.slice(0, FREE_BATCH_LIMIT),
        deferredCount: selected.length - FREE_BATCH_LIMIT,
        reason: "free-batch-limit",
        totalSelected: selected.length
      };
    }
    return {
      allowed: selected,
      deferredCount: 0,
      reason: "ok",
      totalSelected: selected.length
    };
  }

  function rollbackFingerprint(entry) {
    return [
      normalizeMessageId(entry.headerMessageId),
      normalizeSubject(entry.subject, false),
      Math.floor(toTimestampMs(entry.date) / 1000),
      Number(entry.size) || 0
    ].join("\u001f");
  }

  function matchRollbackMessages(records, quarantineMessages) {
    // IMAP re-assigns numeric message IDs upon move; consume 1-to-1 by header fingerprint.
    const poolByFp = new Map();
    const poolByMid = new Map();
    for (const qm of quarantineMessages) {
      const fp = rollbackFingerprint(qm);
      if (!poolByFp.has(fp)) poolByFp.set(fp, []);
      poolByFp.get(fp).push(qm);
      const mid = normalizeMessageId(qm.headerMessageId);
      if (mid) {
        if (!poolByMid.has(mid)) poolByMid.set(mid, []);
        poolByMid.get(mid).push(qm);
      }
    }
    const usedIds = new Set();
    const take = (arr) => {
      if (!arr) return null;
      while (arr.length > 0) {
        const cand = arr.shift();
        if (!usedIds.has(cand.id)) {
          usedIds.add(cand.id);
          return cand;
        }
      }
      return null;
    };
    const matchedByTarget = new Map();
    const unmatched = [];
    for (const rec of records) {
      const fp = rollbackFingerprint(rec);
      let found = take(poolByFp.get(fp));
      if (!found) {
        const mid = normalizeMessageId(rec.headerMessageId);
        if (mid) found = take(poolByMid.get(mid));
      }
      if (found) {
        if (!matchedByTarget.has(rec.originalFolderId)) {
          matchedByTarget.set(rec.originalFolderId, []);
        }
        matchedByTarget.get(rec.originalFolderId).push(found.id);
      } else {
        unmatched.push(rec);
      }
    }
    return { matchedByTarget, unmatched, matchedCount: usedIds.size };
  }

  return {
    FREE_BATCH_LIMIT,
    FREE_CSV_LIMIT,
    QUARANTINE_ROOT_NAME,
    normalizeMessageId,
    normalizeAddress,
    normalizeAddressList,
    normalizeSubject,
    toTimestampMs,
    formatDateBucket,
    formatSizeBucket,
    isQuarantineFolder,
    isExcludedByDefault,
    stripVolatileMimeHeaders,
    extractCanonicalText,
    buildMatchKey,
    groupDuplicates,
    setGroupKeeper,
    collectQuarantinePlan,
    rollbackFingerprint,
    matchRollbackMessages
  };
});
