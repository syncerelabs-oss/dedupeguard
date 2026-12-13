"use strict";
/* DedupeGuard automated unit + integration test suite (zero external deps, Node.js). */
const assert = require("assert");
const fs = require("fs");
const path = require("path");

const Config = require("../ext/lib/config.js");
const Engine = require("../ext/lib/dedupe-engine.js");
const ZipSha = require("../ext/lib/zip-sha.js");
const License = require("../ext/lib/polar-license.js");
const TB = require("../ext/lib/tb-adapter.js");
const UI = require("../ext/ui/ui-helpers.js");
const Render = require("../ext/ui/app-render.js");
const Ops = require("../ext/ui/app-ops.js");
const App = require("../ext/ui/app.js");

function createMockBrowser() {
  const storage = {};
  let nextFolderNum = 100;
  const foldersById = new Map();
  const messagesByFolder = new Map();
  const rawById = new Map();
  const fullById = new Map();
  const attachmentsById = new Map();
  const listeners = [];
  let permGranted = true;

  function addFolder(f) {
    foldersById.set(f.id, f);
    if (!messagesByFolder.has(f.id)) messagesByFolder.set(f.id, []);
    return f;
  }

  const inbox = addFolder({ id: "acc1:/Inbox", accountId: "acc1", name: "Inbox", path: "/Inbox", type: "inbox", specialUse: ["inbox"], subFolders: [] });
  const archive = addFolder({ id: "acc1:/Archive", accountId: "acc1", name: "Archive", path: "/Archive", type: "archive", specialUse: ["archive"], subFolders: [] });
  const trash = addFolder({ id: "acc1:/Trash", accountId: "acc1", name: "Trash", path: "/Trash", type: "trash", specialUse: ["trash"], subFolders: [] });
  const localRoot = addFolder({ id: "local:/", accountId: "local", name: "Local Folders", path: "/", isRoot: true, subFolders: [] });

  const accounts = [
    { id: "acc1", name: "Work IMAP", type: "imap", folders: [inbox, archive, trash], rootFolder: { id: "acc1:/", accountId: "acc1", subFolders: [inbox, archive, trash] } },
    { id: "local", name: "Local Folders", type: "none", folders: [], rootFolder: localRoot }
  ];

  function seedMessage(folderId, msg, rawText, fullPart, atts) {
    messagesByFolder.get(folderId).push(msg);
    if (rawText !== undefined) rawById.set(msg.id, rawText);
    if (fullPart !== undefined) fullById.set(msg.id, fullPart);
    if (atts !== undefined) attachmentsById.set(msg.id, atts);
  }

  const api = {
    _seedMessage: seedMessage,
    _setPermGranted: function (v) { permGranted = v; },
    _messagesByFolder: messagesByFolder,
    _storage: storage,
    accounts: {
      list: async function () { return accounts; },
      get: async function (id) { return accounts.find(function (a) { return a.id === id; }) || null; }
    },
    folders: {
      get: async function (id) { return foldersById.get(id) || null; },
      getSubFolders: async function (parent) {
        const id = typeof parent === "string" ? parent : parent.id;
        const f = foldersById.get(id);
        return f ? (f.subFolders || []) : [];
      },
      getFolderInfo: async function (folder) {
        const id = typeof folder === "string" ? folder : folder.id;
        return { totalMessageCount: (messagesByFolder.get(id) || []).length };
      },
      create: async function (parent, name) {
        const pid = typeof parent === "string" ? parent : parent.id;
        const p = foldersById.get(pid);
        if (!p) throw new Error("Parent not found: " + pid);
        const childPath = (p.path === "/" ? "" : p.path) + "/" + name;
        const child = addFolder({ id: p.accountId + ":" + childPath + "#" + (++nextFolderNum), accountId: p.accountId, name: name, path: childPath, subFolders: [] });
        p.subFolders.push(child);
        if (p === localRoot) accounts[1].folders.push(child);
        return child;
      }
    },
    messages: {
      list: async function (folder) {
        const id = typeof folder === "string" ? folder : folder.id;
        return { id: null, messages: (messagesByFolder.get(id) || []).slice() };
      },
      continueList: async function () { return { id: null, messages: [] }; },
      getRaw: async function (id) {
        const txt = rawById.get(id) || ("Message-ID: <fallback-" + id + "@example.com>\r\nSubject: Test\r\n\r\nBody " + id);
        return new TextEncoder().encode(txt);
      },
      getFull: async function (id) {
        return fullById.get(id) || { headers: { "message-id": ["<id-" + id + ">"] }, parts: [{ contentType: "text/plain", body: "Body " + id }] };
      },
      listAttachments: async function (id) { return attachmentsById.get(id) || []; },
      move: async function (ids, dest) {
        const destId = typeof dest === "string" ? dest : dest.id;
        const destList = messagesByFolder.get(destId);
        if (!destList) throw new Error("Unknown dest folder: " + destId);
        for (const id of ids) {
          let found = null;
          for (const [fid, list] of messagesByFolder.entries()) {
            const idx = list.findIndex(function (m) { return m.id === id; });
            if (idx !== -1) { found = list.splice(idx, 1)[0]; break; }
          }
          if (!found) throw new Error("Message not found: " + id);
          // Simulate IMAP reassigning internal message ID on move!
          const movedCopy = Object.assign({}, found, { id: found.id + 10000 });
          destList.push(movedCopy);
        }
      }
    },
    storage: {
      local: {
        get: async function (key) {
          if (typeof key === "string") return { [key]: storage[key] };
          return Object.assign({}, storage);
        },
        set: async function (obj) { Object.assign(storage, obj); },
        remove: async function (key) { delete storage[key]; }
      }
    },
    permissions: {
      contains: async function () { return permGranted; },
      request: async function () { return permGranted; }
    },
    runtime: {
      onMessage: { addListener: function (fn) { listeners.push(fn); } }
    }
  };
  return api;
}

function createMockDocument(htmlPath) {
  const html = fs.readFileSync(htmlPath, "utf8");
  const byId = new Map();
  function makeEl(tag, id) {
    const classes = new Set();
    const attrs = {};
    const listeners = {};
    const node = {
      tagName: String(tag || "DIV").toUpperCase(),
      id: id || "", value: "", checked: false, disabled: false, textContent: "", href: "", title: "", type: "", name: "",
      style: {}, dataset: {}, children: [], childNodes: [], parentNode: null,
      get firstChild() { return this.childNodes[0] || null; },
      classList: {
        add: function () { for (let i = 0; i < arguments.length; i++) classes.add(arguments[i]); },
        remove: function () { for (let i = 0; i < arguments.length; i++) classes.delete(arguments[i]); },
        toggle: function (c, force) { const on = force !== undefined ? Boolean(force) : !classes.has(c); if (on) classes.add(c); else classes.delete(c); return on; },
        contains: function (c) { return classes.has(c); }
      },
      get className() { return Array.from(classes).join(" "); },
      set className(v) { classes.clear(); String(v || "").split(/\s+/).filter(Boolean).forEach(function (c) { classes.add(c); }); },
      setAttribute: function (k, v) { attrs[k] = String(v); if (k === "href") this.href = String(v); },
      getAttribute: function (k) { return attrs[k] !== undefined ? attrs[k] : null; },
      removeAttribute: function (k) { delete attrs[k]; },
      appendChild: function (c) {
        if (c && c._isFragment) { c.childNodes.slice().forEach(this.appendChild.bind(this)); c.childNodes = []; return c; }
        c.parentNode = this; this.childNodes.push(c); if (c.tagName) this.children.push(c); return c;
      },
      removeChild: function (c) {
        this.childNodes = this.childNodes.filter(function (x) { return x !== c; });
        this.children = this.children.filter(function (x) { return x !== c; });
        c.parentNode = null; return c;
      },
      addEventListener: function (ev, fn) { if (!listeners[ev]) listeners[ev] = []; listeners[ev].push(fn); },
      click: function () { (listeners.click || []).forEach(function (fn) { fn({ target: node, preventDefault: function () {} }); }); }
    };
    return node;
  }
  const re = /<([a-zA-Z0-9-]+)([^>]*?)id="([^"]+)"([^>]*)>/g;
  let m;
  while ((m = re.exec(html)) !== null) {
    const el = makeEl(m[1], m[3]);
    if (/\bchecked\b/.test(m[2] + m[4])) el.checked = true;
    if (m[3] === "match-mode") el.value = "message-id";
    if (m[3] === "keep-rule") el.value = "oldest";
    if (m[3] === "quarantine-target") el.value = "local";
    if (m[3] === "crit-date-mode") el.value = "second";
    if (m[3] === "crit-size-mode") el.value = "ignore";
    byId.set(m[3], el);
  }
  return {
    body: makeEl("body", ""),
    getElementById: function (id) { return byId.get(id) || null; },
    createElement: function (tag) { return makeEl(tag, ""); },
    createTextNode: function (txt) { return { textContent: String(txt) }; },
    createDocumentFragment: function () {
      const f = makeEl("#fragment", ""); f._isFragment = true; return f;
    },
    addEventListener: function () {}
  };
}

async function runAllTests() {
  let passed = 0;
  async function test(name, fn) {
    await fn();
    passed += 1;
    console.log("PASS:", name);
  }

  await test("1. Zip + SHA-256 + CSV formula neutralization", async function () {
    const data = new TextEncoder().encode("From: a@example.com\r\n\r\nHello");
    const hash = await ZipSha.sha256Hex(data);
    assert.strictEqual(hash.length, 64);
    const zip = ZipSha.buildStoredZip([{ name: "emails/0001_test.eml", data: data }]);
    assert.strictEqual(zip.entryCount, 1);
    assert.strictEqual(zip.bytes[0], 0x50); // 'P'
    assert.strictEqual(zip.bytes[1], 0x4b); // 'K'
    const csv = ZipSha.buildCsv(["sub"], [["=CMD()", "+123", "normal"]], true);
    assert.ok(csv.includes("'=CMD()"), "Formula cell must be neutralized");
  });

  await test("2. All 5 dedupe match modes + starred protection + Free vs Pro limits", async function () {
    const b = createMockBrowser();
    const d1 = new Date("2026-01-10T10:00:00Z");
    const d2 = new Date("2026-01-10T10:05:00Z");
    const rawA = "Received: by mx1\r\nX-Mozilla-Status: 0001\r\nMessage-ID: <m1@ex.com>\r\nSubject: Invoice 42\r\n\r\nTotal $500";
    const rawB = "Received: by mx2\r\nX-Mozilla-Status: 0019\r\nMessage-ID: <m1@ex.com>\r\nSubject: Invoice 42\r\n\r\nTotal $500";
    const bodyPart = { headers: { "content-base": ["https://feed.example/1"] }, parts: [{ contentType: "text/plain", body: "Total $500" }] };
    b._seedMessage("acc1:/Inbox", { id: 1, headerMessageId: "<m1@ex.com>", subject: "Invoice 42", author: "billing@acme.test", date: d1, size: 1200, read: true, flagged: false, tags: [] }, rawA, bodyPart, []);
    b._seedMessage("acc1:/Inbox", { id: 2, headerMessageId: "<m1@ex.com>", subject: "Invoice 42", author: "billing@acme.test", date: d2, size: 1200, read: false, flagged: false, tags: [] }, rawB, bodyPart, []);
    b._seedMessage("acc1:/Inbox", { id: 3, headerMessageId: "<m1@ex.com>", subject: "Invoice 42", author: "billing@acme.test", date: d2, size: 1200, read: false, flagged: true, tags: [] }, rawB, bodyPart, []);
    b._seedMessage("acc1:/Archive", { id: 4, headerMessageId: "<m1@ex.com>", subject: "Invoice 42", author: "billing@acme.test", date: d2, size: 1200, read: true, flagged: false, tags: [] }, rawB, bodyPart, []);

    const tree = await TB.listAccountTrees(b);
    const inboxDesc = tree.folders.find(function (f) { return f.id === "acc1:/Inbox"; });
    const archiveDesc = tree.folders.find(function (f) { return f.id === "acc1:/Archive"; });

    for (const mode of ["message-id", "raw-sha256", "content-sha256", "rss-feed", "custom"]) {
      const res = await Ops.scanFolders(b, [inboxDesc], {
        criteria: { mode: mode, useAuthor: true, useSubject: true, stripSubjectPrefixes: true, dateMode: "day", sizeMode: "ignore" },
        keepRule: "oldest", protectFlagged: true, protectTagged: false
      });
      assert.strictEqual(res.grouped.groupCount, 1, "Expected 1 group in mode " + mode);
      const items = res.grouped.groups[0].items;
      assert.strictEqual(items.find(function (x) { return x.msg.id === 1; }).isKeep, true, "Oldest kept in " + mode);
      assert.strictEqual(items.find(function (x) { return x.msg.id === 3; }).isProtected, true, "Starred protected in " + mode);
      assert.strictEqual(items.find(function (x) { return x.msg.id === 2; }).selectedForQuarantine, true, "Dupe selected in " + mode);
    }

    // Cross-folder scan: free preview works, free quarantine blocked, pro allowed
    const cross = await Ops.scanFolders(b, [inboxDesc, archiveDesc], { criteria: { mode: "message-id" }, keepRule: "oldest", protectFlagged: true });
    const stats = Ops.computeSelectionStats(cross.grouped.groups);
    assert.strictEqual(stats.multiFolder, true);
    const freePlan = Engine.collectQuarantinePlan(cross.grouped.groups, { isPro: false, multiFolder: true });
    assert.strictEqual(freePlan.allowed.length, 0);
    const proPlan = Engine.collectQuarantinePlan(cross.grouped.groups, { isPro: true, multiFolder: true });
    assert.strictEqual(proPlan.allowed.length, 2);
  });

  await test("3. Quarantine + EML ZIP backup + IMAP ID-reassigned Rollback", async function () {
    const b = createMockBrowser();
    const d = new Date("2026-02-01T08:00:00Z");
    b._seedMessage("acc1:/Inbox", { id: 10, headerMessageId: "<k@ex.com>", subject: "Report Q1", author: "cfo@ex.com", date: d, size: 500, read: true, flagged: false, tags: [] }, "Message-ID: <k@ex.com>\r\nSubject: Report Q1\r\n\r\nBody");
    b._seedMessage("acc1:/Inbox", { id: 11, headerMessageId: "<k@ex.com>", subject: "Report Q1", author: "cfo@ex.com", date: new Date(d.getTime() + 60000), size: 500, read: false, flagged: false, tags: [] }, "Message-ID: <k@ex.com>\r\nSubject: Report Q1\r\n\r\nBody");
    const tree = await TB.listAccountTrees(b);
    const inboxDesc = tree.folders.find(function (f) { return f.id === "acc1:/Inbox"; });
    const scan = await Ops.scanFolders(b, [inboxDesc], { criteria: { mode: "message-id" }, keepRule: "oldest", protectFlagged: true });

    const qRes = await Ops.executeQuarantine(b, {
      config: Config, engineGroups: scan.grouped.groups, accounts: tree.accounts,
      isPro: true, quarantineTarget: "local", exportCsv: true, exportZip: true, matchMode: "message-id"
    });
    assert.strictEqual(qRes.ok, true);
    assert.strictEqual(qRes.runRecord.totalMoved, 1);
    assert.ok(qRes.zipResult && qRes.zipResult.entryCount === 3, "ZIP must contain 1 EML + manifest + SHA256SUMS");
    assert.strictEqual(b._messagesByFolder.get("acc1:/Inbox").length, 1);

    const rb = await Ops.executeRollback(b, qRes.runRecord.runId, Config);
    assert.strictEqual(rb.ok, true);
    assert.strictEqual(rb.restoredCount, 1, "Rollback must match message even after IMAP reassigned ID +10000");
    assert.strictEqual(b._messagesByFolder.get("acc1:/Inbox").length, 2);
  });

  await test("4. Polar license activation, wrong-benefit rejection, and offline transient grace", async function () {
    let calls = [];
    function jsonResp(status, obj) {
      const txt = obj === null ? "" : JSON.stringify(obj);
      return {
        ok: status >= 200 && status < 300,
        status: status,
        json: async function () { return obj; },
        text: async function () { return txt; }
      };
    }
    const mockFetch = async function (url, init) {
      calls.push(url);
      const body = JSON.parse(init.body);
      if (url.endsWith("/validate")) {
        if (body.key === "DGUARD-WRONG-PROD-0001") {
          return jsonResp(200, { status: "granted", organization_id: Config.POLAR_ORG_ID, benefit_id: "other-benefit", limit_activations: 3 });
        }
        return jsonResp(200, { status: "granted", organization_id: Config.POLAR_ORG_ID, benefit_id: Config.POLAR_BENEFIT_ID, limit_activations: 3, display_key: "DGUARD-****-9999" });
      }
      if (url.endsWith("/activate")) {
        return jsonResp(200, { id: "act-123", license_key: { status: "granted", organization_id: Config.POLAR_ORG_ID, benefit_id: Config.POLAR_BENEFIT_ID, display_key: "DGUARD-****-9999" } });
      }
      return jsonResp(204, null);
    };

    const bad = await License.activateOrValidateLicense({ key: "DGUARD-WRONG-PROD-0001", organizationId: Config.POLAR_ORG_ID, benefitId: Config.POLAR_BENEFIT_ID, fetchImpl: mockFetch });
    assert.strictEqual(bad.ok, false);
    assert.strictEqual(bad.code, "rejected", "Wrong-benefit key must return rejected");

    const good = await License.activateOrValidateLicense({ key: "DGUARD-VALID-TEST-9999", organizationId: Config.POLAR_ORG_ID, benefitId: Config.POLAR_BENEFIT_ID, label: "TB-Test", fetchImpl: mockFetch });
    assert.strictEqual(good.ok, true);
    assert.strictEqual(good.mode, "activated");
    assert.strictEqual(good.record.activation_id, "act-123");
    assert.strictEqual(License.isLicenseActiveLocal(good.record, Date.now()), true);

    const reverified = await License.activateOrValidateLicense({ key: "DGUARD-VALID-TEST-9999", organizationId: Config.POLAR_ORG_ID, benefitId: Config.POLAR_BENEFIT_ID, activationId: "act-123", fetchImpl: mockFetch });
    assert.strictEqual(reverified.ok, true);
    assert.strictEqual(reverified.mode, "validated");

    const offline = await License.activateOrValidateLicense({ key: "DGUARD-VALID-TEST-9999", organizationId: Config.POLAR_ORG_ID, expectedBenefitId: Config.POLAR_BENEFIT_ID, activationId: "act-123", fetchImpl: async function () { throw new Error("offline"); } });
    assert.strictEqual(offline.ok, false);
    assert.strictEqual(offline.transient, true);
  });

  await test("5. Full App UI controller boot + scan + license UI integration", async function () {
    const b = createMockBrowser();
    b._seedMessage("acc1:/Inbox", { id: 21, headerMessageId: "<ui@ex.com>", subject: "Welcome", author: "a@b.com", date: new Date("2026-03-01T10:00:00Z"), size: 300, read: true, flagged: false, tags: [] });
    b._seedMessage("acc1:/Inbox", { id: 22, headerMessageId: "<ui@ex.com>", subject: "Welcome", author: "a@b.com", date: new Date("2026-03-01T10:01:00Z"), size: 300, read: false, flagged: false, tags: [] });
    b._storage[Config.STORAGE_KEYS.PENDING_SELECTION] = { folderKeys: ["acc1:/Inbox"], ts: Date.now() };
    const doc = createMockDocument(path.join(__dirname, "..", "ext", "ui", "app.html"));
    const downloads = [];
    const app = App.initApp({ document: doc, browserApi: b, downloadEnv: { onDownload: function (d) { downloads.push(d); } } });
    await app.ready;
    assert.strictEqual(app.state.selectedKeys.has("acc1:/Inbox"), true, "Pending folder selection applied on boot");
    await app.runScan();
    assert.strictEqual(app.state.engineGroups.length, 1);
    assert.strictEqual(doc.getElementById("kpi-groups").textContent, "1");
    doc.getElementById("btn-export-preview-csv").click();
    assert.strictEqual(downloads.length, 1);
    assert.ok(downloads[0].filename.endsWith(".csv"));
  });

  console.log("ALL " + passed + " TEST SUITES PASSED");
}

runAllTests().catch(function (err) {
  console.error("TEST FAILURE:", err);
  process.exit(1);
});
