# DedupeGuard — addons.thunderbird.net (ATN) Listing & Reviewer Notes

## Metadata

- **Name:** DedupeGuard — Safe Duplicate Email Quarantine & Rollback
- **Add-on ID:** `dedupeguard@syncerelabs.com`
- **Version:** `1.0.3`
- **Compatibility:** Mozilla Thunderbird 128.0 ESR and newer (`strict_min_version: 128.0`, tested through Thunderbird 140+ / 153+ ESR)
- **Categories:** Folders and Filters, Message and News Reading
- **License:** MIT License (source code published unminified)
- **Publisher:** SYNCERELABS LLC
- **Homepage:** https://dedupeguard.pages.dev
- **Privacy Policy:** https://dedupeguard.pages.dev/privacy.html
- **Support / Issue Tracker:** https://github.com/syncerelabs-oss/dedupeguard/issues
- **Support Email:** iris@mail.syncerelabs.com

---

## Summary (ATN short tagline, <= 250 chars)

Find and safely quarantine duplicate emails across local and IMAP folders without ever deleting messages. Includes 5 match rules, one-click rollback, keeper protection, CSV audit logs, and optional Pro cross-folder/ZIP backups.

---

## Full Description (ATN Listing)

Mailbox migrations, flaky IMAP syncs, and Gmail All Mail imports often leave hundreds or thousands of duplicate emails scattered across Thunderbird folders. Legacy duplicate removers either stopped working after recent Thunderbird ESR updates or delete messages outright without an undo trail.

**DedupeGuard** scans your folders locally inside Thunderbird and moves duplicates into a timestamped quarantine folder (`DedupeGuard-Quarantine`) — it **never permanently deletes** your email.

### Key Features

- **Never Deletes Mail (Quarantine-First):** Every cleanup moves selected duplicates into a dedicated `DedupeGuard-Quarantine` subfolder while enforcing a hard safety check so at least one copy in every duplicate group is always kept.
- **One-Click Rollback (IMAP-Safe):** Undo any quarantine run from the History tab. DedupeGuard matches messages by header fingerprint so rollback works even after IMAP servers reassign numeric message IDs during folder moves.
- **5 Matching Modes:**
  1. `Message-ID` (fast exact header match)
  2. `Message-ID + Subject + Date` (stricter header confirmation)
  3. `Subject + Sender + Date + Size` (catches copies with missing or rewritten Message-IDs)
  4. `Canonical Body Hash` (strips volatile `Received`, `ARC-*`, `DKIM-Signature`, and `X-*` transport headers before hashing)
  5. `Strict Full Headers + Body Hash` (exact content and metadata verification)
- **Flexible Keeper Rules & Protections:** Automatically keep the newest, oldest, largest, already-read, or folder-priority copy. Protect starred/flagged messages and tagged messages from being moved, or override the keeper per group.
- **Header Inspector:** Inspect normalized headers and metadata side-by-side before moving a single email.
- **Audit Trail & Lossless Backups:** Export a CSV audit log of every quarantine run for bookkeeping or legal review, or (Pro) archive quarantined duplicates into a lossless `.eml` ZIP bundle complete with a SHA-256 checksum manifest.

### 100% Local Email Processing

All scanning, hashing, quarantine moves, CSV exports, and ZIP backups happen strictly inside Thunderbird on your computer. DedupeGuard contains zero analytics, zero telemetry, zero remote scripts, and never uploads or reads your email content over the network.

### Free vs. Pro (Optional One-Time License)

DedupeGuard is useful out of the box for free:

- **Free (no account or key needed):**
  - Unlimited read-only preview scans across all 5 match modes (single folder and cross-folder)
  - Safe quarantine & one-click rollback for up to 100 duplicate messages per single-folder run
  - CSV audit log export up to 250 rows
- **Pro ($29 USD one-time license — no subscription):**
  - Unlimited messages per quarantine run
  - Cross-folder quarantine cleanup with custom folder priority ordering
  - Unlimited CSV audit log exports
  - Lossless `.eml` ZIP backup bundles with SHA-256 verification manifests

If you choose to purchase and enter a Pro license key in the License tab, DedupeGuard makes a single HTTPS request to Polar (`https://api.polar.sh/v1/customer-portal/license-keys/...`) containing only your license key and device label. No email content, addresses, subjects, or folder names are ever sent. If you never enter a license key, DedupeGuard makes zero network requests.

Published by **SYNCERELABS LLC**. Source code and issue tracker: https://github.com/syncerelabs-oss/dedupeguard

---

## Release Notes (v1.0.3)
- Updated manifest compatibility metadata for Thunderbird 128.0 ESR and newer (omitted maximum version cap per Thunderbird MailExtension guidelines).

Initial public release for Thunderbird 128 ESR and newer:
- 5 local duplicate matching modes (Message-ID, Header composite, Subject/Sender/Date/Size, Canonical Body Hash, Strict Body + Headers)
- Quarantine-first move engine with hard keep-at-least-one safety invariant
- One-click rollback resilient to IMAP UID reassignment
- Keeper rules (newest, oldest, largest, read, folder priority) plus flagged/tagged protection
- History log with CSV audit export and Pro lossless `.eml` ZIP + SHA-256 manifest export
- Optional one-time Pro license activation (strictly user-initiated)

---

## Reviewer Notes (For Mozilla / Thunderbird Add-on Reviewers)

1. **Unminified Source & Deterministic Build:** All JavaScript, HTML, and CSS inside the `.xpi` is plain, unminified, human-readable source code with zero bundlers, zero external CDN/script loads, and zero minified third-party libraries. The exact `.xpi` is built deterministically from the public repository (`https://github.com/syncerelabs-oss/dedupeguard`) via `python3 scripts/build_xpi.py`.
2. **DOM Safety:** All UI rendering uses safe DOM creation helpers (`document.createElement`, `textContent`, `replaceChildren`) in `ext/ui/ui-helpers.js` and `ext/ui/app-render.js`. There are zero uses of `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `document.write`, `eval`, or `new Function`.
3. **Permissions Justification:**
   - `accountsRead`, `accountsFolders`, `messagesRead`, `messagesMove`: Required to enumerate folders, inspect message headers/bodies locally for duplicate detection, create the `DedupeGuard-Quarantine` subfolder, move duplicates into quarantine, and restore them on rollback.
   - `menus`: Adds a right-click folder context menu item ("Scan folder with DedupeGuard").
   - `storage`: Persists user settings, quarantine rollback history, and optional cached license status in `browser.storage.local`.
   - `https://api.polar.sh/*` (declared in `optional_permissions`, used strictly for `https://api.polar.sh/v1/customer-portal/license-keys/*`): Used strictly when the user clicks Activate, Re-verify, or Deactivate in the License tab. Sends only `organization_id`, `key`, and `label`/`activation_id` to Polar's public customer-portal license API. Zero requests are sent during installation, startup, scanning, quarantining, or rollback.
4. **How to Test:**
   - Click the DedupeGuard toolbar button (or right-click any folder -> "Scan folder with DedupeGuard") to open the workspace tab.
   - Select one or more folders, choose a match mode, and click "Scan selected folders".
   - Review duplicate groups, inspect headers, adjust keepers if desired, and click "Quarantine selected" to move duplicates into `DedupeGuard-Quarantine/<timestamp>`.
   - Open the History tab to export a CSV audit log or click "Rollback" to restore all moved messages back to their original folders.
