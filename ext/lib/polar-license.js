/* DedupeGuard optional Pro license client (Polar Customer Portal Public API).
 * SYNCERELABS LLC — Zero background calls. Network requests to api.polar.sh
 * execute ONLY when a user explicitly clicks Activate, Re-verify, or Deactivate.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.DedupeGuardLicense = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const API_BASE = "https://api.polar.sh/v1/customer-portal/license-keys";
  const STORAGE_KEY = "dg_pro_license_v1";
  const POLAR_ORIGIN = "https://api.polar.sh/*";
  const REQUEST_TIMEOUT_MS = 15000;

  function normalizeKey(raw) {
    return String(raw == null ? "" : raw).trim();
  }

  function validateKeyFormat(key) {
    if (!key) return "Please enter your DedupeGuard Pro license key.";
    if (key.length < 8 || key.length > 200) {
      return "License key length looks invalid. Paste the full key from your Polar receipt.";
    }
    if (!/^[\x21-\x7E]+$/.test(key)) {
      return "License key contains spaces or unsupported characters. Check for copy/paste extras.";
    }
    return null;
  }

  function maskLicenseKey(key) {
    const clean = normalizeKey(key);
    if (clean.length <= 10) return "\u2022\u2022\u2022\u2022" + clean.slice(-4);
    const prefixEnd = clean.indexOf("-");
    const prefix = prefixEnd > 0 && prefixEnd <= 10 ? clean.slice(0, prefixEnd + 1) : clean.slice(0, 4) + "-";
    return prefix + "\u2022\u2022\u2022\u2022-\u2022\u2022\u2022\u2022-" + clean.slice(-5);
  }

  function isLicenseActiveLocal(record, nowMs) {
    if (!record || typeof record !== "object") return false;
    if (record.status !== "granted") return false;
    if (record.expires_at) {
      const exp = Date.parse(record.expires_at);
      if (!Number.isFinite(exp) || exp <= (nowMs == null ? Date.now() : nowMs)) {
        return false;
      }
    }
    return true;
  }

  function extractErrorMessage(data, fallback) {
    if (!data || typeof data !== "object") return fallback;
    if (typeof data.detail === "string" && data.detail.trim()) return data.detail.trim();
    if (Array.isArray(data.detail) && data.detail.length > 0) {
      const first = data.detail[0];
      if (first && typeof first.msg === "string") return first.msg;
    }
    if (typeof data.error_description === "string") return data.error_description;
    if (typeof data.error === "string") return data.error;
    return fallback;
  }

  async function postJson(url, body, fetchImpl) {
    const fn = fetchImpl || (typeof fetch === "function" ? fetch.bind(globalThis) : null);
    if (!fn) {
      throw new Error("Fetch API is unavailable in this environment.");
    }
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    const timer = controller ? setTimeout(function () { controller.abort(); }, REQUEST_TIMEOUT_MS) : null;
    try {
      const res = await fn(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Accept": "application/json"
        },
        body: JSON.stringify(body),
        signal: controller ? controller.signal : undefined
      });
      let data = null;
      try {
        if (typeof res.json === "function") {
          data = await res.json();
        } else if (typeof res.text === "function") {
          const rawText = await res.text();
          data = rawText ? JSON.parse(rawText) : null;
        }
      } catch (_err) {
        data = null;
      }
      return { ok: res.ok, status: res.status, data: data };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  function verifyLicensePayload(lk, orgId, expectedBenefitId, nowMs) {
    if (!lk || typeof lk !== "object") {
      return "Unexpected response format from Polar license server.";
    }
    if (orgId && lk.organization_id && lk.organization_id !== orgId) {
      return "This license key belongs to a different organization.";
    }
    if (expectedBenefitId && lk.benefit_id && lk.benefit_id !== expectedBenefitId) {
      return "This license key is for a different SYNCERELABS product, not DedupeGuard Pro.";
    }
    if (lk.status !== "granted") {
      return "This license key is no longer active (status: " + String(lk.status || "unknown") + ").";
    }
    if (lk.expires_at) {
      const exp = Date.parse(lk.expires_at);
      if (!Number.isFinite(exp) || exp <= nowMs) {
        return "This license key expired on " + String(lk.expires_at).slice(0, 10) + ".";
      }
    }
    return null;
  }

  function buildStoredRecord(key, lk, activationId, label, nowMs) {
    return {
      key: key,
      display_key: (lk && lk.display_key) ? String(lk.display_key) : maskLicenseKey(key),
      status: String(lk.status),
      license_key_id: lk.id ? String(lk.id) : "",
      benefit_id: lk.benefit_id ? String(lk.benefit_id) : "",
      organization_id: lk.organization_id ? String(lk.organization_id) : "",
      activation_id: activationId ? String(activationId) : "",
      activation_label: label ? String(label) : "",
      limit_activations: typeof lk.limit_activations === "number" ? lk.limit_activations : null,
      expires_at: lk.expires_at ? String(lk.expires_at) : null,
      validated_at: new Date(nowMs).toISOString()
    };
  }

  function hasNetworkPermission(browserApi) {
    if (!browserApi || !browserApi.permissions || typeof browserApi.permissions.contains !== "function") {
      return Promise.resolve(true);
    }
    try {
      return Promise.resolve(browserApi.permissions.contains({ origins: [POLAR_ORIGIN] })).then(Boolean, function () { return false; });
    } catch (_err) {
      return Promise.resolve(false);
    }
  }

  /* Call synchronously inside a click/submit handler BEFORE any await so
   * Thunderbird/Firefox preserves the transient user-input activation flag.
   */
  function requestNetworkPermission(browserApi) {
    if (!browserApi || !browserApi.permissions || typeof browserApi.permissions.request !== "function") {
      return Promise.resolve({ granted: true });
    }
    try {
      return Promise.resolve(browserApi.permissions.request({ origins: [POLAR_ORIGIN] })).then(
        function (granted) {
          return { granted: Boolean(granted) };
        },
        function (err) {
          return {
            granted: false,
            error: String(err && err.message ? err.message : err)
          };
        }
      );
    } catch (err) {
      return Promise.resolve({
        granted: false,
        error: String(err && err.message ? err.message : err)
      });
    }
  }

  async function deactivateLicense(opts) {
    const key = normalizeKey(opts && opts.key);
    const orgId = normalizeKey(opts && opts.organizationId);
    const activationId = normalizeKey(opts && opts.activationId);
    const fetchImpl = opts && opts.fetchImpl;
    if (!key || !orgId || !activationId) {
      return { ok: true, remoteReleased: false };
    }
    try {
      const res = await postJson(API_BASE + "/deactivate", {
        key: key,
        organization_id: orgId,
        activation_id: activationId
      }, fetchImpl);
      return { ok: true, remoteReleased: res.ok || res.status === 204 };
    } catch (_err) {
      return { ok: true, remoteReleased: false };
    }
  }

  async function activateOrValidateLicense(opts) {
    const key = normalizeKey(opts && opts.key);
    const orgId = normalizeKey(opts && opts.organizationId);
    const expectedBenefitId = normalizeKey(opts && (opts.benefitId || opts.expectedBenefitId));
    const existingActivationId = normalizeKey(opts && opts.activationId);
    const label = String((opts && opts.label) || "Thunderbird Desktop").trim().slice(0, 120) || "Thunderbird Desktop";
    const nowMs = opts && typeof opts.nowFn === "function" ? opts.nowFn() : Date.now();
    const fetchImpl = opts && opts.fetchImpl;

    const fmtErr = validateKeyFormat(key);
    if (fmtErr) return { ok: false, code: "invalid_format", transient: false, message: fmtErr };
    if (!orgId) {
      return { ok: false, code: "missing_config", transient: false, message: "License configuration error: missing Polar organization ID." };
    }

    const validateBody = { key: key, organization_id: orgId };
    if (existingActivationId) validateBody.activation_id = existingActivationId;

    let valRes;
    try {
      valRes = await postJson(API_BASE + "/validate", validateBody, fetchImpl);
    } catch (err) {
      const isAbort = err && err.name === "AbortError";
      return {
        ok: false,
        code: isAbort ? "timeout" : "network_error",
        transient: true,
        message: isAbort
          ? "License check timed out connecting to api.polar.sh. Check your internet connection and retry."
          : "Could not reach api.polar.sh. Check your internet connection and retry."
      };
    }

    if (valRes.ok && valRes.data) {
      const preErr = verifyLicensePayload(valRes.data, orgId, expectedBenefitId, nowMs);
      if (preErr) {
        return { ok: false, code: "rejected", transient: false, message: preErr };
      }
      const mustActivate = typeof valRes.data.limit_activations === "number" && valRes.data.limit_activations > 0 && !existingActivationId;
      if (!mustActivate) {
        return {
          ok: true,
          mode: "validated",
          record: buildStoredRecord(key, valRes.data, existingActivationId, label, nowMs)
        };
      }
    }

    const shouldActivate = !existingActivationId && (
      valRes.ok || valRes.status === 404 || valRes.status === 422
    );

    if (shouldActivate) {
      let actRes;
      try {
        actRes = await postJson(API_BASE + "/activate", {
          key: key,
          organization_id: orgId,
          label: label
        }, fetchImpl);
      } catch (err) {
        const isAbort = err && err.name === "AbortError";
        return {
          ok: false,
          code: isAbort ? "timeout" : "network_error",
          transient: true,
          message: isAbort
            ? "Activation timed out connecting to api.polar.sh."
            : "Could not reach api.polar.sh to activate this device."
        };
      }
      if (actRes.ok && actRes.data) {
        const lk = actRes.data.license_key || actRes.data;
        const newActivationId = actRes.data.license_key ? actRes.data.id : "";
        const activationId = newActivationId || existingActivationId;
        const invalidReason = verifyLicensePayload(lk, orgId, expectedBenefitId, nowMs);
        if (invalidReason) {
          if (newActivationId) {
            await deactivateLicense({ key: key, organizationId: orgId, activationId: newActivationId, fetchImpl: fetchImpl });
          }
          return { ok: false, code: "rejected", transient: false, message: invalidReason };
        }
        return {
          ok: true,
          mode: "activated",
          record: buildStoredRecord(key, lk, activationId, label, nowMs)
        };
      }
      if (actRes.status === 403) {
        const detail = extractErrorMessage(actRes.data, "");
        if (/does not support activation|not require activation|activation.*disabled/i.test(detail)) {
          return {
            ok: false,
            code: "not_found",
            transient: false,
            message: "License key not found, revoked, or expired. Double-check your Polar receipt."
          };
        }
        return {
          ok: false,
          code: "forbidden",
          transient: false,
          message: detail || "License activation limit reached or license disabled. Manage devices in your Polar Customer Portal."
        };
      }
      if (actRes.status === 404) {
        return {
          ok: false,
          code: "not_found",
          transient: false,
          message: "License key not found. Double-check the full key from your Polar receipt."
        };
      }
      if (actRes.status >= 500 || actRes.status === 429) {
        return {
          ok: false,
          code: "server_error",
          transient: true,
          message: "Polar license service is temporarily busy (HTTP " + actRes.status + "). Please try again shortly."
        };
      }
      return {
        ok: false,
        code: "activation_failed",
        transient: false,
        message: extractErrorMessage(actRes.data, "License activation failed (HTTP " + actRes.status + ").")
      };
    }

    if (valRes.status === 404) {
      return {
        ok: false,
        code: "not_found",
        transient: false,
        message: "License key not found, revoked, or device activation was removed in Polar Customer Portal."
      };
    }
    if (valRes.status >= 500 || valRes.status === 429) {
      return {
        ok: false,
        code: "server_error",
        transient: true,
        message: "Polar license service is temporarily busy (HTTP " + valRes.status + "). Please try again shortly."
      };
    }
    return {
      ok: false,
      code: "validation_failed",
      transient: false,
      message: extractErrorMessage(valRes.data, "License check failed (HTTP " + valRes.status + ").")
    };
  }

  async function loadStoredLicense(browserApi) {
    const data = await browserApi.storage.local.get(STORAGE_KEY);
    return data && data[STORAGE_KEY] ? data[STORAGE_KEY] : null;
  }

  async function saveStoredLicense(browserApi, record) {
    await browserApi.storage.local.set({ [STORAGE_KEY]: record });
  }

  async function clearStoredLicense(browserApi) {
    await browserApi.storage.local.remove(STORAGE_KEY);
  }

  return {
    API_BASE: API_BASE,
    STORAGE_KEY: STORAGE_KEY,
    POLAR_ORIGIN: POLAR_ORIGIN,
    normalizeKey: normalizeKey,
    validateKeyFormat: validateKeyFormat,
    maskLicenseKey: maskLicenseKey,
    isLicenseActiveLocal: isLicenseActiveLocal,
    hasNetworkPermission: hasNetworkPermission,
    requestNetworkPermission: requestNetworkPermission,
    ensureNetworkPermission: requestNetworkPermission,
    activateOrValidateLicense: activateOrValidateLicense,
    deactivateLicense: deactivateLicense,
    loadStoredLicense: loadStoredLicense,
    saveStoredLicense: saveStoredLicense,
    clearStoredLicense: clearStoredLicense
  };
});
