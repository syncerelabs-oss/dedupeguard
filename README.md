# DedupeGuard — Safe Duplicate Email Quarantine & Rollback for Thunderbird

**DedupeGuard** is a 100% offline, unminified Mozilla Thunderbird MailExtension (Manifest V2, Thunderbird 128.0 ESR and newer) published by **SYNCERELABS LLC**.

Instead of permanently deleting duplicate emails, DedupeGuard moves selected duplicates into a timestamped `DedupeGuard-Quarantine` subfolder with a hard keep-at-least-one safety invariant and IMAP-safe one-click rollback.

- **Homepage:** https://dedupeguard.pages.dev
- **Privacy Policy:** https://dedupeguard.pages.dev/privacy.html
- **Support & Issue Tracker:** https://github.com/syncerelabs-oss/dedupeguard/issues
- **Support Email:** iris@mail.syncerelabs.com
- **Optional Pro License ($29 one-time):** https://buy.polar.sh/polar_cl_TkEyjuezob1Y7eLs7eWPbEUTUQ07aHn0KULMN0qxqiy

## Key Capabilities

- **Quarantine-First (Never Deletes Mail):** Moves duplicates into `DedupeGuard-Quarantine/<timestamp>` while ensuring at least one copy in every duplicate group is always retained.
- **IMAP-Safe One-Click Rollback:** Matches quarantined emails by normalized header fingerprint so rollback works even when IMAP servers reassign numeric UIDs across folder moves.
- **5 Matching Modes:** `Message-ID`, `Message-ID + Subject + Date`, `Subject + Sender + Date + Size`, `Canonical Body Hash` (strips volatile transport headers), and `Strict Full Headers + Body Hash`.
- **Keeper Rules & Protections:** Keep newest, oldest, largest, already-read, or folder-priority copy; protect starred/flagged and tagged messages; override keeper per group; inspect headers side-by-side.
- **Audit Trail & Lossless Backups:** Export CSV audit ledgers or (Pro) lossless `.eml` ZIP archives with a `SHA256SUMS.txt` manifest.

## Free vs. Pro

| Capability | Free | Pro ($29 one-time) |
| --- | --- | --- |
| Read-only preview scans (all 5 modes, single & cross-folder) | Unlimited | Unlimited |
| Safe quarantine & one-click rollback | Up to 100 duplicates / single-folder run | Unlimited + cross-folder cleanup & folder priority |
| CSV audit log export | Up to 250 rows | Unlimited |
| Lossless `.eml` ZIP backup + SHA-256 manifest | — | Included |

## Privacy & Network Policy

All scanning, hashing, quarantine moves, rollback, CSV exports, and `.eml` ZIP packaging run 100% locally inside Thunderbird with zero telemetry, zero analytics, and zero remote scripts.

The optional host permission `https://api.polar.sh/*` is used **only** if you explicitly click Activate, Re-verify, or Deactivate in the License tab to call Polar's public customer-portal license API (`https://api.polar.sh/v1/customer-portal/license-keys/*`) with your license key, organization ID, and device label. No email content, headers, addresses, or folder names ever leave your machine.

## Verify & Reproducibly Build from Source

All extension source files live unminified in `ext/` with zero bundlers or third-party dependencies.

```bash
# Run automated test suite (5 suites: ZIP/SHA-256/CSV, dedupe engine, rollback, Polar license client, UI/DOM smoke)
node tests/run_tests.js

# Deterministically build dist/dedupeguard-1.0.2.xpi and run ATN static checks
python3 scripts/build_xpi.py
```

## License

MIT License — Copyright (c) 2026 SYNCERELABS LLC. See [LICENSE](LICENSE).
