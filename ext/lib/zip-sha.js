"use strict";

/*
 * DedupeGuard — Zero-dependency STORED ZIP builder, SHA-256 digest helper,
 * and formula-safe RFC 4180 CSV serializer.
 * Unminified, offline-only. Works in Thunderbird WebExtension pages and Node 18+.
 */
(function initZipSha(globalScope) {
  const textEncoder = new TextEncoder();
  const MAX_ZIP32_BYTES = 0xe8000000; // ~3.89 GB safety ceiling below 4 GiB ZIP32 limit

  const CRC_TABLE = (function buildCrcTable() {
    const table = new Uint32Array(256);
    for (let i = 0; i < 256; i += 1) {
      let c = i;
      for (let k = 0; k < 8; k += 1) {
        c = (c & 1) !== 0 ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
      }
      table[i] = c >>> 0;
    }
    return table;
  })();

  function toUint8Array(input) {
    if (input instanceof Uint8Array) {
      return input;
    }
    if (input instanceof ArrayBuffer) {
      return new Uint8Array(input);
    }
    if (ArrayBuffer.isView(input)) {
      return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    }
    if (typeof input === "string") {
      return textEncoder.encode(input);
    }
    return textEncoder.encode(String(input == null ? "" : input));
  }

  function crc32(input) {
    const bytes = toUint8Array(input);
    let crc = 0xffffffff;
    for (let i = 0; i < bytes.length; i += 1) {
      crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
  }

  function bytesToHex(bytes) {
    let out = "";
    for (let i = 0; i < bytes.length; i += 1) {
      out += bytes[i].toString(16).padStart(2, "0");
    }
    return out;
  }

  async function sha256Hex(input) {
    const bytes = toUint8Array(input);
    if (globalScope.crypto && globalScope.crypto.subtle) {
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      const digest = await globalScope.crypto.subtle.digest("SHA-256", copy.buffer);
      return bytesToHex(new Uint8Array(digest));
    }
    if (typeof module !== "undefined" && typeof module.require === "function") {
      const nodeCrypto = module.require("crypto");
      return nodeCrypto.createHash("sha256").update(bytes).digest("hex");
    }
    throw new Error("SHA-256 digest API unavailable in this runtime.");
  }

  function dosDateTime(dateInput) {
    const d = dateInput instanceof Date && !Number.isNaN(dateInput.getTime())
      ? dateInput
      : new Date(2026, 0, 1, 0, 0, 0);
    const rawYear = d.getUTCFullYear();
    const year = Math.min(2107, Math.max(1980, rawYear));
    const month = d.getUTCMonth() + 1;
    const day = d.getUTCDate();
    const hours = d.getUTCHours();
    const minutes = d.getUTCMinutes();
    const seconds = Math.floor(d.getUTCSeconds() / 2);
    const dosTime = (hours << 11) | (minutes << 5) | seconds;
    const dosDate = ((year - 1980) << 9) | (month << 5) | day;
    return { dosTime: dosTime & 0xffff, dosDate: dosDate & 0xffff };
  }

  function safeFilename(raw, maxLen) {
    const limit = typeof maxLen === "number" && maxLen >= 8 ? maxLen : 64;
    const cleaned = String(raw == null ? "" : raw)
      .normalize("NFKC")
      .replace(/[\u0000-\u001f\u007f<>:"/\\|?*]+/g, "_")
      .replace(/\s+/g, "_")
      .replace(/_+/g, "_")
      .replace(/^[._\s]+|[._\s]+$/g, "");
    const base = cleaned || "item";
    const reserved = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(base) ? "_" + base : base;
    return reserved.slice(0, limit).replace(/[._]+$/g, "") || "item";
  }

  function sanitizeZipPath(rawPath, seenLower) {
    const parts = String(rawPath || "file.bin")
      .replace(/\\+/g, "/")
      .split("/")
      .filter((seg) => seg && seg !== "." && seg !== "..")
      .map((seg, idx, arr) => {
        const isLeaf = idx === arr.length - 1;
        if (!isLeaf) {
          return safeFilename(seg, 48);
        }
        const dot = seg.lastIndexOf(".");
        if (dot > 0 && dot >= seg.length - 10) {
          const stem = safeFilename(seg.slice(0, dot), 72);
          const ext = seg.slice(dot + 1).replace(/[^a-zA-Z0-9]/g, "").toLowerCase().slice(0, 8);
          return ext ? stem + "." + ext : stem;
        }
        return safeFilename(seg, 80);
      });
    const normalized = parts.length > 0 ? parts.join("/") : "file.bin";
    let candidate = normalized;
    let counter = 2;
    while (seenLower.has(candidate.toLowerCase())) {
      const slash = normalized.lastIndexOf("/");
      const dir = slash >= 0 ? normalized.slice(0, slash + 1) : "";
      const leaf = slash >= 0 ? normalized.slice(slash + 1) : normalized;
      const dot = leaf.lastIndexOf(".");
      if (dot > 0) {
        candidate = dir + leaf.slice(0, dot) + "_" + counter + leaf.slice(dot);
      } else {
        candidate = dir + leaf + "_" + counter;
      }
      counter += 1;
    }
    seenLower.add(candidate.toLowerCase());
    return candidate;
  }

  function buildStoredZip(entries) {
    if (!Array.isArray(entries)) {
      throw new TypeError("entries must be an array");
    }
    if (entries.length > 0xfffe) {
      throw new RangeError("ZIP32 entry limit exceeded (max 65,534 files per archive).");
    }
    const seen = new Set();
    const prepared = [];
    let localTotal = 0;
    let centralTotal = 0;

    for (let i = 0; i < entries.length; i += 1) {
      const entry = entries[i] || {};
      const name = sanitizeZipPath(entry.name || "entry_" + (i + 1) + ".bin", seen);
      const nameBytes = textEncoder.encode(name);
      const dataBytes = toUint8Array(entry.data);
      const { dosTime, dosDate } = dosDateTime(entry.date);
      const checksum = crc32(dataBytes);
      const offset = localTotal;

      localTotal += 30 + nameBytes.length + dataBytes.length;
      centralTotal += 46 + nameBytes.length;
      if (localTotal + centralTotal + 22 > MAX_ZIP32_BYTES) {
        throw new RangeError("Archive exceeds ZIP32 size safety ceiling. Export in smaller batches.");
      }
      prepared.push({
        name,
        nameBytes,
        dataBytes,
        dosTime,
        dosDate,
        checksum,
        offset
      });
    }

    const totalSize = localTotal + centralTotal + 22;
    const out = new Uint8Array(totalSize);
    const view = new DataView(out.buffer);
    const UTF8_FLAG = 0x0800;

    let pos = 0;
    for (const item of prepared) {
      view.setUint32(pos, 0x04034b50, true); // Local file header signature
      view.setUint16(pos + 4, 20, true);     // Version needed: 2.0
      view.setUint16(pos + 6, UTF8_FLAG, true);
      view.setUint16(pos + 8, 0, true);      // Method 0: STORE
      view.setUint16(pos + 10, item.dosTime, true);
      view.setUint16(pos + 12, item.dosDate, true);
      view.setUint32(pos + 14, item.checksum, true);
      view.setUint32(pos + 18, item.dataBytes.length, true);
      view.setUint32(pos + 22, item.dataBytes.length, true);
      view.setUint16(pos + 26, item.nameBytes.length, true);
      view.setUint16(pos + 28, 0, true);     // Extra field length
      out.set(item.nameBytes, pos + 30);
      pos += 30 + item.nameBytes.length;
      out.set(item.dataBytes, pos);
      pos += item.dataBytes.length;
    }

    const centralStart = pos;
    for (const item of prepared) {
      view.setUint32(pos, 0x02014b50, true); // Central directory signature
      view.setUint16(pos + 4, (3 << 8) | 20, true); // Version made by: Unix, 2.0
      view.setUint16(pos + 6, 20, true);
      view.setUint16(pos + 8, UTF8_FLAG, true);
      view.setUint16(pos + 10, 0, true);
      view.setUint16(pos + 12, item.dosTime, true);
      view.setUint16(pos + 14, item.dosDate, true);
      view.setUint32(pos + 16, item.checksum, true);
      view.setUint32(pos + 20, item.dataBytes.length, true);
      view.setUint32(pos + 24, item.dataBytes.length, true);
      view.setUint16(pos + 28, item.nameBytes.length, true);
      view.setUint16(pos + 30, 0, true);
      view.setUint16(pos + 32, 0, true);
      view.setUint16(pos + 34, 0, true);
      view.setUint16(pos + 36, 0, true);
      view.setUint32(pos + 38, 0x81a40000, true); // Regular file rw-r--r--
      view.setUint32(pos + 42, item.offset, true);
      out.set(item.nameBytes, pos + 46);
      pos += 46 + item.nameBytes.length;
    }

    const centralSize = pos - centralStart;
    view.setUint32(pos, 0x06054b50, true); // End of central directory
    view.setUint16(pos + 4, 0, true);
    view.setUint16(pos + 6, 0, true);
    view.setUint16(pos + 8, prepared.length, true);
    view.setUint16(pos + 10, prepared.length, true);
    view.setUint32(pos + 12, centralSize, true);
    view.setUint32(pos + 16, centralStart, true);
    view.setUint16(pos + 20, 0, true);

    return {
      bytes: out,
      names: prepared.map((item) => item.name),
      entryCount: prepared.length,
      byteLength: out.byteLength
    };
  }

  function csvCell(value) {
    if (value === null || value === undefined) {
      return "";
    }
    if (typeof value === "number" || typeof value === "boolean") {
      return String(value);
    }
    let str = String(value);
    // Neutralize spreadsheet formula injection when opening untrusted email headers
    if (/^[=+\-@\t\r]/.test(str)) {
      str = "'" + str;
    }
    if (/[",\r\n]/.test(str)) {
      return "\"" + str.replace(/"/g, "\"\"") + "\"";
    }
    return str;
  }

  function buildCsv(headers, rows, includeBom) {
    const useBom = includeBom !== false;
    const lines = [headers.map(csvCell).join(",")];
    for (let i = 0; i < rows.length; i += 1) {
      const row = rows[i];
      lines.push(row.map(csvCell).join(","));
    }
    return (useBom ? "\uFEFF" : "") + lines.join("\r\n") + "\r\n";
  }

  const api = {
    crc32,
    sha256Hex,
    dosDateTime,
    safeFilename,
    sanitizeZipPath,
    buildStoredZip,
    csvCell,
    buildCsv
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  } else {
    globalScope.DedupeZipSha = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : self);
