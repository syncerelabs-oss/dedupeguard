(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.DedupeUI = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const SAFE_PROTOCOLS = new Set(['https:', 'mailto:']);
  let activeDoc = null;

  function setDocument(doc) {
    activeDoc = doc || null;
  }

  function getDoc() {
    if (activeDoc) return activeDoc;
    if (typeof document !== 'undefined') return document;
    throw new Error('DedupeUI: document is not available');
  }

  function isSafeHref(url) {
    if (typeof url !== 'string' || !url.trim()) return false;
    try {
      const parsed = new URL(url);
      return SAFE_PROTOCOLS.has(parsed.protocol);
    } catch (_) {
      return false;
    }
  }

  function clear(node) {
    while (node && node.firstChild) {
      node.removeChild(node.firstChild);
    }
  }

  function appendChildSafe(parent, child) {
    if (child === null || child === undefined || child === false) return;
    if (Array.isArray(child)) {
      for (const item of child) appendChildSafe(parent, item);
    } else if (typeof child === 'string' || typeof child === 'number') {
      parent.appendChild(getDoc().createTextNode(String(child)));
    } else {
      parent.appendChild(child);
    }
  }

  function el(tag, attrs, children) {
    const node = getDoc().createElement(tag);
    if (attrs && typeof attrs === 'object') {
      for (const [key, val] of Object.entries(attrs)) {
        if (val === undefined || val === null) continue;
        if (key === 'className') {
          node.className = String(val);
        } else if (key === 'text') {
          node.textContent = String(val);
        } else if (key === 'dataset' && typeof val === 'object') {
          for (const [dk, dv] of Object.entries(val)) {
            node.dataset[dk] = String(dv);
          }
        } else if (key === 'on' && typeof val === 'object') {
          for (const [ev, fn] of Object.entries(val)) {
            if (typeof fn === 'function') node.addEventListener(ev, fn);
          }
        } else if (key === 'disabled' || key === 'checked' || key === 'selected' || key === 'hidden' || key === 'indeterminate') {
          node[key] = Boolean(val);
        } else if (key === 'value') {
          node.value = String(val);
        } else if (key === 'href' || key === 'src') {
          if (isSafeHref(String(val))) node.setAttribute(key, String(val));
        } else if (!key.toLowerCase().startsWith('on')) {
          node.setAttribute(key, String(val));
        }
      }
    }
    appendChildSafe(node, children);
    return node;
  }

  function formatBytes(bytes) {
    const n = Number(bytes);
    if (!Number.isFinite(n) || n <= 0) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let i = 0;
    let v = n;
    while (v >= 1024 && i < units.length - 1) {
      v /= 1024;
      i += 1;
    }
    return (i === 0 ? Math.round(v) : v.toFixed(v >= 100 ? 0 : 1)) + ' ' + units[i];
  }

  function formatDate(val) {
    const ms = val instanceof Date ? val.getTime() : Number(val);
    if (!Number.isFinite(ms) || ms <= 0) return '—';
    const d = new Date(ms);
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function truncate(str, maxLen) {
    const s = String(str == null ? '' : str);
    if (s.length <= maxLen) return s;
    return s.slice(0, Math.max(0, maxLen - 1)) + '…';
  }

  function csvEscape(val) {
    let s = String(val == null ? '' : val).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    if (/^[=+\-@\t]/.test(s)) {
      s = "'" + s;
    }
    if (/[",\n]/.test(s)) {
      return '"' + s.replace(/"/g, '""') + '"';
    }
    return s;
  }

  function buildAuditCsv(headers, rows) {
    const lines = [headers.map(csvEscape).join(',')];
    for (const row of rows) {
      lines.push(headers.map((h) => csvEscape(row[h])).join(','));
    }
    return '\uFEFF' + lines.join('\r\n') + '\r\n';
  }

  return {
    setDocument,
    isSafeHref,
    clear,
    el,
    formatBytes,
    formatDate,
    truncate,
    csvEscape,
    buildAuditCsv
  };
});
