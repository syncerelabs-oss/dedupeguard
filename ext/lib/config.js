"use strict";

/*
 * DedupeGuard runtime configuration — SYNCERELABS LLC.
 * Public identifiers only: Polar's customer-portal license API is intentionally
 * unauthenticated and requires only the public organization_id plus the user's
 * purchased license key. No private API tokens are bundled in this add-on.
 */
(function initDedupeConfig(globalScope) {
  const config = Object.freeze({
    APP_NAME: "DedupeGuard",
    APP_VERSION: "1.0.3",
    ADDON_ID: "dedupeguard@syncerelabs.com",
    VENDOR_NAME: "SYNCERELABS LLC",
    SUPPORT_EMAIL: "iris@mail.syncerelabs.com",
    HOMEPAGE_URL: "https://dedupeguard.pages.dev",
    PRIVACY_URL: "https://dedupeguard.pages.dev/privacy.html",
    SUPPORT_URL: "https://github.com/syncerelabs-oss/dedupeguard/issues",
    REPO_URL: "https://github.com/syncerelabs-oss/dedupeguard",

    // Public Polar.sh Merchant of Record storefront identifiers
    POLAR_API_BASE: "https://api.polar.sh",
    POLAR_ORG_SLUG: "syncerelabs-llc",
    POLAR_ORG_ID: "98b5fb89-6d29-4ffe-b919-2bd982f9ec34",
    POLAR_PRODUCT_ID: "23dd8c97-197d-4a74-adee-bd74891c3e81",
    POLAR_PRICE_ID: "1d04cce1-0744-4c2e-a32c-3885fe5f8c22",
    POLAR_BENEFIT_ID: "7ef70c3d-2332-4e5c-8b0f-f8513aa5ceb9",
    POLAR_CHECKOUT_URL: "https://buy.polar.sh/polar_cl_TkEyjuezob1Y7eLs7eWPbEUTUQ07aHn0KULMN0qxqiy",
    PRO_PRICE_LABEL: "$29 USD one-time",
    LICENSE_PREFIX: "DGUARD",

    // Free tier limits (matched verbatim to Polar product listing and ATN description)
    FREE_BATCH_LIMIT: 100,
    FREE_CSV_LIMIT: 250,

    // Quarantine folder root and browser.storage.local keys
    QUARANTINE_ROOT_NAME: "DedupeGuard-Quarantine",
    MOVE_CHUNK_SIZE: 25,
    MAX_HISTORY_RUNS: 40,
    STORAGE_KEYS: Object.freeze({
      PENDING_SELECTION: "dg_pending_selection",
      HISTORY: "dg_quarantine_history",
      SETTINGS: "dg_settings",
      LICENSE: "dg_polar_license"
    })
  });

  if (typeof module !== "undefined" && module.exports) {
    module.exports = config;
  } else {
    globalScope.DedupeConfig = config;
  }
})(typeof globalThis !== "undefined" ? globalThis : self);
