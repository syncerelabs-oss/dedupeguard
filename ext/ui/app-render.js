/* DedupeGuard UI render helpers (safe DOM nodes only via DedupeUI).
 * SYNCERELABS LLC — Unminified, zero HTML parsing, offline-only.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory(require("./ui-helpers.js"));
  } else {
    root.DedupeRender = factory(root.DedupeUI);
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function (UI) {
  "use strict";

  const EXCLUDED_SPECIAL = new Set(["trash", "junk", "drafts", "templates"]);
  const BANNER_KINDS = new Set(["info", "warn", "ok", "err"]);

  function setBanner(node, kind, message) {
    if (!node) return;
    UI.clear(node);
    const text = message ? String(message).trim() : "";
    if (!text) {
      node.className = "banner banner-info hidden";
      return;
    }
    const safeKind = BANNER_KINDS.has(kind) ? kind : "info";
    node.className = "banner banner-" + safeKind;
    node.textContent = text;
  }

  function getSpecialTags(folder) {
    const raw = [];
    if (folder && Array.isArray(folder.specialUse)) {
      for (const s of folder.specialUse) {
        if (s) raw.push(String(s).toLowerCase());
      }
    } else if (folder && typeof folder.type === "string" && folder.type) {
      raw.push(folder.type.toLowerCase());
    }
    return raw;
  }

  function isExcludedFolder(folder) {
    const tags = getSpecialTags(folder);
    return tags.some(function (t) { return EXCLUDED_SPECIAL.has(t); });
  }

  function isQuarantineFolder(folder, rootName) {
    const marker = String(rootName || "DedupeGuard-Quarantine").toLowerCase();
    const path = String((folder && folder.path) || "").toLowerCase();
    const name = String((folder && folder.name) || "").toLowerCase();
    return name === marker || path.includes("/" + marker) || path === marker;
  }

  function setSafeLink(anchor, url) {
    if (!anchor) return;
    if (UI.isSafeHref(url)) {
      anchor.setAttribute("href", url);
      anchor.classList.remove("hidden");
    } else {
      anchor.removeAttribute("href");
      anchor.classList.add("hidden");
    }
  }

  function renderFolderTree(container, state, handlers) {
    UI.clear(container);
    const accounts = Array.isArray(state.accounts) ? state.accounts : [];
    const folders = Array.isArray(state.folders) ? state.folders : [];
    const selected = state.selectedKeys instanceof Set ? state.selectedKeys : new Set();
    const showExcluded = Boolean(state.showExcluded);
    const isScanning = Boolean(state.isScanning);
    const rootName = state.quarantineRootName || "DedupeGuard-Quarantine";

    const byAccount = new Map();
    const accountOrder = [];
    for (const acc of accounts) {
      byAccount.set(acc.id, { id: acc.id, name: acc.name || acc.id, type: acc.type || "", items: [] });
      accountOrder.push(acc.id);
    }
    for (const f of folders) {
      if (!f || f.isAccountRoot) continue;
      if (!showExcluded && isExcludedFolder(f) && !selected.has(f.key)) continue;
      if (!byAccount.has(f.accountId)) {
        byAccount.set(f.accountId, {
          id: f.accountId,
          name: f.accountName || f.accountId || "Account",
          type: f.accountType || "",
          items: []
        });
        accountOrder.push(f.accountId);
      }
      byAccount.get(f.accountId).items.push(f);
    }

    let renderedAccounts = 0;
    for (const accId of accountOrder) {
      const group = byAccount.get(accId);
      if (!group || group.items.length === 0) continue;
      renderedAccounts += 1;

      const selectableKeys = group.items
        .filter(function (f) { return !isQuarantineFolder(f, rootName) && !isExcludedFolder(f); })
        .map(function (f) { return f.key; });
      const allKeys = group.items.map(function (f) { return f.key; });

      const btnAll = UI.el("button", {
        type: "button",
        className: "btn-link",
        text: "All",
        disabled: isScanning || selectableKeys.length === 0,
        on: {
          click: function () {
            if (handlers && handlers.onSelectAccount) handlers.onSelectAccount(selectableKeys, true);
          }
        }
      });
      const btnNone = UI.el("button", {
        type: "button",
        className: "btn-link",
        text: "None",
        disabled: isScanning,
        on: {
          click: function () {
            if (handlers && handlers.onSelectAccount) handlers.onSelectAccount(allKeys, false);
          }
        }
      });

      container.appendChild(UI.el("div", { className: "account-head" }, [
        UI.el("span", { text: UI.truncate(group.name, 26), title: group.name }),
        UI.el("span", {}, [btnAll, " · ", btnNone])
      ]));

      for (const f of group.items) {
        const depth = Math.max(0, Math.min(6, Number(f.depth) || 0));
        const qFolder = isQuarantineFolder(f, rootName);
        const specials = getSpecialTags(f);
        const tagParts = [];
        if (qFolder) {
          tagParts.push("quarantine");
        } else if (specials.length > 0 && specials[0] !== "folder") {
          tagParts.push(specials[0]);
        }
        if (typeof f.totalMessageCount === "number" && f.totalMessageCount >= 0) {
          tagParts.push(String(f.totalMessageCount));
        }

        const cb = UI.el("input", {
          type: "checkbox",
          checked: selected.has(f.key),
          disabled: isScanning,
          on: {
            change: function (ev) {
              if (handlers && handlers.onToggleFolder) {
                handlers.onToggleFolder(f.key, Boolean(ev.target.checked));
              }
            }
          }
        });
        const row = UI.el("label", {
          className: "folder-row",
          title: (group.name ? group.name + " / " : "") + (f.path || f.name)
        }, [
          cb,
          UI.el("span", { className: "f-name", text: f.name || f.path || f.key }),
          tagParts.length > 0 ? UI.el("span", { className: "f-tag", text: tagParts.join(" · ") }) : null
        ]);
        row.style.paddingLeft = (6 + depth * 12) + "px";
        container.appendChild(row);
      }
    }

    if (renderedAccounts === 0) {
      container.appendChild(UI.el("div", {
        className: "empty",
        text: "No mail folders found. Click Refresh after checking your Thunderbird accounts."
      }));
    }
  }

  function renderFolderPriority(container, priorityKeys, folderMap, handlers) {
    UI.clear(container);
    if (!Array.isArray(priorityKeys) || priorityKeys.length < 2) {
      container.appendChild(UI.el("div", {
        className: "subtitle",
        text: "Select two or more folders to set keep order."
      }));
      return;
    }
    for (let i = 0; i < priorityKeys.length; i += 1) {
      const key = priorityKeys[i];
      const info = folderMap.get(key);
      const label = info ? (info.accountName + " / " + (info.path || info.name)) : key;
      const upBtn = UI.el("button", {
        type: "button",
        className: "btn btn-sm",
        text: "↑",
        "aria-label": "Move folder up: " + label,
        disabled: i === 0,
        on: { click: function () { if (handlers && handlers.onMove) handlers.onMove(i, -1); } }
      });
      const downBtn = UI.el("button", {
        type: "button",
        className: "btn btn-sm",
        text: "↓",
        "aria-label": "Move folder down: " + label,
        disabled: i === priorityKeys.length - 1,
        on: { click: function () { if (handlers && handlers.onMove) handlers.onMove(i, 1); } }
      });
      container.appendChild(UI.el("div", { className: "folder-row" }, [
        UI.el("span", { className: "f-name", text: (i + 1) + ". " + UI.truncate(label, 28), title: label }),
        upBtn,
        downBtn
      ]));
    }
  }

  function formatFlags(item) {
    const parts = [];
    if (item.read === false) parts.push("Unread");
    if (item.flagged) parts.push("Starred");
    if (Array.isArray(item.tags) && item.tags.length > 0) {
      parts.push(item.tags.length === 1 ? "1 tag" : item.tags.length + " tags");
    }
    if (typeof item.attachmentCount === "number" && item.attachmentCount > 0) {
      parts.push(item.attachmentCount + " att");
    }
    return parts.length > 0 ? parts.join(", ") : "—";
  }

  function renderResults(container, opts, handlers) {
    UI.clear(container);
    const expandBtn = opts.expandMoreBtn;
    if (expandBtn) expandBtn.classList.add("hidden");

    if (!opts.hasScanned) {
      container.appendChild(UI.el("div", {
        className: "empty",
        text: "Select one or more folders on the left and click \"Scan selected folders\". Scans are read-only and never delete messages."
      }));
      return;
    }
    if (!opts.totalGroups) {
      container.appendChild(UI.el("div", {
        className: "empty",
        text: "No duplicate messages found with the current matching rule."
      }));
      return;
    }
    const groups = Array.isArray(opts.groups) ? opts.groups : [];
    if (groups.length === 0) {
      container.appendChild(UI.el("div", {
        className: "empty",
        text: "No duplicate groups match filter \"" + String(opts.filterQuery || "") + "\"."
      }));
      return;
    }

    const limit = Math.max(1, Number(opts.visibleLimit) || 50);
    const slice = groups.slice(0, limit);
    const isBusy = Boolean(opts.isBusy);

    for (const group of slice) {
      const qCount = group.items.filter(function (it) { return it.action === "quarantine"; }).length;
      const subj = group.subject || "(No subject)";
      const head = UI.el("div", { className: "group-head" }, [
        UI.el("div", {}, [
          UI.el("div", { className: "group-subj", text: UI.truncate(subj, 110), title: subj }),
          UI.el("div", {
            className: "subtitle",
            text: group.items.length + " copies · " + qCount + " selected to quarantine · " + group.matchMode
          })
        ])
      ]);

      const tbody = UI.el("tbody");
      for (const item of group.items) {
        const isKeep = item.action === "keep";
        const isQuarantine = item.action === "quarantine";
        const badge = isKeep
          ? UI.el("span", { className: "badge badge-keep", text: "Keep" })
          : isQuarantine
            ? UI.el("span", { className: "badge badge-dupe", text: "Quarantine" })
            : UI.el("span", {
              className: "badge badge-warn",
              text: "Protected",
              title: item.protectedReason || "Kept safe from quarantine"
            });

        const keepRadio = UI.el("input", {
          type: "radio",
          name: "keep-" + group.id,
          checked: isKeep,
          disabled: isBusy,
          "aria-label": "Keep copy in " + item.folderLabel,
          on: {
            change: function () {
              if (handlers && handlers.onSetKeeper) handlers.onSetKeeper(group.id, item.uid);
            }
          }
        });
        const qCheck = UI.el("input", {
          type: "checkbox",
          checked: isQuarantine,
          disabled: isBusy || isKeep,
          "aria-label": "Select copy for quarantine in " + item.folderLabel,
          on: {
            change: function (ev) {
              if (handlers && handlers.onToggleAction) {
                handlers.onToggleAction(group.id, item.uid, Boolean(ev.target.checked));
              }
            }
          }
        });
        const inspectBtn = UI.el("button", {
          type: "button",
          className: "btn-link",
          text: "Inspect",
          on: {
            click: function () {
              if (handlers && handlers.onViewHeaders) handlers.onViewHeaders(item);
            }
          }
        });

        tbody.appendChild(UI.el("tr", { className: isKeep ? "is-keeper" : "" }, [
          UI.el("td", {}, badge),
          UI.el("td", {}, keepRadio),
          UI.el("td", {}, qCheck),
          UI.el("td", { text: UI.truncate(item.folderLabel, 36), title: item.folderLabel }),
          UI.el("td", { text: UI.truncate(item.author || "—", 28), title: item.author || "" }),
          UI.el("td", { className: "mono", text: UI.formatDate(item.dateMs) }),
          UI.el("td", { className: "mono", text: UI.formatBytes(item.size) }),
          UI.el("td", { text: formatFlags(item) }),
          UI.el("td", {}, inspectBtn)
        ]));
      }

      const table = UI.el("table", { className: "msg-table" }, [
        UI.el("thead", {}, UI.el("tr", {}, [
          UI.el("th", { text: "Status" }),
          UI.el("th", { text: "Keep" }),
          UI.el("th", { text: "Move" }),
          UI.el("th", { text: "Folder" }),
          UI.el("th", { text: "Sender" }),
          UI.el("th", { text: "Date" }),
          UI.el("th", { text: "Size" }),
          UI.el("th", { text: "Flags" }),
          UI.el("th", { text: "Headers" })
        ])),
        tbody
      ]);

      container.appendChild(UI.el("article", { className: "group-card" }, [head, table]));
    }

    if (expandBtn && groups.length > slice.length) {
      const remaining = groups.length - slice.length;
      expandBtn.textContent = "Show more groups (" + remaining + " remaining)";
      expandBtn.classList.remove("hidden");
    }
  }

  function renderHistory(container, runs, opts, handlers) {
    UI.clear(container);
    const list = Array.isArray(runs) ? runs : [];
    const isBusy = Boolean(opts && opts.isBusy);
    if (list.length === 0) {
      container.appendChild(UI.el("div", {
        className: "empty",
        text: "No quarantine runs recorded yet. Completed runs stay listed here with one-click rollback and CSV ledger export."
      }));
      return;
    }

    for (const run of list) {
      const entries = Array.isArray(run.entries) ? run.entries : [];
      const remaining = entries.filter(function (e) { return e.status !== "restored"; }).length;
      const restored = entries.length - remaining;
      let badge;
      if (entries.length > 0 && remaining === 0) {
        badge = UI.el("span", { className: "badge badge-keep", text: "Restored" });
      } else if (restored > 0) {
        badge = UI.el("span", { className: "badge badge-warn", text: "Partial restore" });
      } else {
        badge = UI.el("span", { className: "badge badge-dupe", text: "Quarantined" });
      }

      const restoreBtn = UI.el("button", {
        type: "button",
        className: "btn btn-sm btn-primary",
        text: restored > 0 ? "Restore remaining (" + remaining + ")" : "Rollback run",
        disabled: isBusy || remaining === 0,
        on: {
          click: function () {
            if (handlers && handlers.onRollback) handlers.onRollback(run.runId);
          }
        }
      });
      const csvBtn = UI.el("button", {
        type: "button",
        className: "btn btn-sm",
        text: "Download CSV",
        disabled: isBusy || entries.length === 0,
        on: {
          click: function () {
            if (handlers && handlers.onExportCsv) handlers.onExportCsv(run.runId);
          }
        }
      });

      const samples = [];
      const seenSubj = new Set();
      for (const entry of entries) {
        const s = (entry.subject || "(No subject)").trim();
        if (!seenSubj.has(s)) {
          seenSubj.add(s);
          samples.push(UI.truncate(s, 48));
          if (samples.length >= 3) break;
        }
      }

      const meta = [UI.formatDate(Date.parse(run.createdAt)), "mode: " + (run.matchMode || "—")];
      meta.push((run.totalMoved || entries.length) + " moved (" + UI.formatBytes(run.totalBytes || 0) + ")");
      if (restored > 0) meta.push(restored + " restored");
      if (run.totalFailed > 0) meta.push(run.totalFailed + " failed");

      const body = UI.el("div", { className: "panel" }, [
        UI.el("div", { className: "subtitle", text: "Quarantine folder: " + (run.quarantineLabel || "—") }),
        UI.el("div", { className: "subtitle", text: meta.join(" · ") }),
        samples.length > 0
          ? UI.el("div", { className: "subtitle", text: "Sample subjects: " + samples.join(" | ") })
          : null
      ]);

      const head = UI.el("div", { className: "group-head" }, [
        UI.el("div", { className: "btn-row" }, [
          UI.el("strong", { className: "mono", text: run.runId }),
          badge
        ]),
        UI.el("div", { className: "btn-row" }, [csvBtn, restoreBtn])
      ]);
      container.appendChild(UI.el("article", { className: "group-card" }, [head, body]));
    }
  }

  function renderLicensePanel(els, licenseState, config) {
    const isPro = Boolean(licenseState && licenseState.isPro);
    const rec = licenseState ? licenseState.record : null;

    if (els.badge) {
      els.badge.className = isPro ? "badge badge-pro" : "badge badge-free";
      els.badge.textContent = isPro ? "Pro" : "Free";
    }
    if (els.summary) {
      UI.clear(els.summary);
      if (isPro && rec) {
        const expiry = rec.expires_at ? String(rec.expires_at).slice(0, 10) : "Lifetime (no expiration)";
        const checked = rec.validated_at ? UI.formatDate(Date.parse(rec.validated_at)) : "—";
        els.summary.appendChild(UI.el("p", {}, [
          UI.el("span", { className: "badge badge-pro", text: "Pro Active" }),
          " Key ",
          UI.el("span", { className: "mono", text: rec.display_key || "Active" })
        ]));
        els.summary.appendChild(UI.el("p", {
          className: "subtitle",
          text: "Device label: " + (rec.activation_label || "Thunderbird Desktop") + " · Expiry: " + expiry + " · Last verified: " + checked
        }));
      } else if (rec) {
        els.summary.appendChild(UI.el("p", {}, [
          UI.el("span", { className: "badge badge-warn", text: "Inactive" }),
          " Cached key ",
          UI.el("span", { className: "mono", text: rec.display_key || "" }),
          " is not active (status: " + String(rec.status || "expired") + "). Free tier limits apply."
        ]));
      } else {
        const batchLim = (config && config.FREE_BATCH_LIMIT) || 100;
        const csvLim = (config && config.FREE_CSV_LIMIT) || 250;
        els.summary.appendChild(UI.el("p", {
          className: "subtitle",
          text: "Current plan: Free. Preview scans across all 5 match modes are unlimited. Free quarantine covers up to " + batchLim + " messages per single-folder run and " + csvLim + " CSV rows."
        }));
      }
    }
    const hasRecord = Boolean(rec);
    if (els.btnReverify) els.btnReverify.classList.toggle("hidden", !hasRecord);
    if (els.btnDeactivate) els.btnDeactivate.classList.toggle("hidden", !hasRecord);

    if (config) {
      if (els.linkBuy) {
        els.linkBuy.textContent = "Get Pro (" + (config.PRO_PRICE_LABEL || "$29 one-time") + ")";
        setSafeLink(els.linkBuy, config.POLAR_CHECKOUT_URL);
      }
      if (els.publisherName) els.publisherName.textContent = config.VENDOR_NAME || "SYNCERELABS LLC";
      setSafeLink(els.linkHomepage, config.HOMEPAGE_URL);
      setSafeLink(els.linkPrivacy, config.PRIVACY_URL);
      setSafeLink(els.linkSupport, config.SUPPORT_EMAIL ? "mailto:" + config.SUPPORT_EMAIL : config.SUPPORT_URL);
    }
  }

  function formatHeadersDump(item, headersObj) {
    const lines = [
      "Folder: " + (item.folderLabel || "—"),
      "Thunderbird Message ID: " + String(item.id),
      "Size: " + UI.formatBytes(item.size) + " (" + String(item.size || 0) + " bytes)",
      "Date: " + UI.formatDate(item.dateMs),
      "Message-ID: " + (item.headerMessageId || "(none)"),
      "------------------------------------------------------------"
    ];
    if (headersObj && typeof headersObj === "object") {
      const names = Object.keys(headersObj).sort();
      for (const name of names) {
        const vals = Array.isArray(headersObj[name]) ? headersObj[name] : [headersObj[name]];
        for (const v of vals) {
          lines.push(name + ": " + String(v == null ? "" : v));
        }
      }
    } else {
      lines.push("(Full MIME headers unavailable for this message.)");
    }
    return lines.join("\n");
  }

  return {
    setDocument: UI.setDocument,
    setBanner: setBanner,
    isExcludedFolder: isExcludedFolder,
    isQuarantineFolder: isQuarantineFolder,
    renderFolderTree: renderFolderTree,
    renderFolderPriority: renderFolderPriority,
    renderResults: renderResults,
    renderHistory: renderHistory,
    renderLicensePanel: renderLicensePanel,
    formatHeadersDump: formatHeadersDump
  };
});
