# Changelog

## 1.1.0

- Round 3: Added strict receipt backup JSON round-tripping (`validateBackup`, `serializeBackup`, 32-receipt and 512 KiB limits, dangerous-key/depth/surrogate checks) with an in-memory backup panel, and RFC 5545 `.ics` deadline reminders (`toIcs`) with a deadline picker and button. Kept version 1.1.0 and rebuilt offline dist artifacts.

- Round 2: Added a **Download repair checklist** button backed by `SubmitReceipt.repairText(receipt)` (deterministic plain-text list of failing/unchecked items), and hardened `toCsv` against NUL/control characters and oversized cells (32 KiB cap with truncation marker). Rebuilt offline dist artifacts.

- Added a downloadable CSV validation receipt (`#receipt-csv`) with BOM, RFC 4180 quoting and spreadsheet formula-injection neutralization for leading `=`, `+`, `-` or `@` values.
- Rebuilt the standalone HTML and distribution ZIP from current sources (including the current license and nonportable-extension rule checks) so `scripts/build.py --check` passes again. Kept the earlier 1.0.0 and 1.0.1 ZIPs for historical reference.

## Unreleased

- Both rule versions now reject wildcards and other nonportable filename characters in allowed extensions. Use `.pdf` for the suffix and `*.pdf` in a v2 pattern.

## 1.0.1

- Rule drafts and imported rules now flag Windows reserved names before a submission is selected. The form returns keyboard focus to the affected field so the name can be corrected.
- The Rules card explains how to start a check with a built-in preset in either interface language.

## 1.0.0

- Added versioned rule definitions, reproducible presets, a form editor and an advanced JSON editor. Existing v0.1 rule files remain usable.
- Added required, optional and forbidden path patterns, declared aggregate size, entry count and directory depth checks.
- Added browser folder selection where available, with explicit limits on observable files and ZIP-specific checks.
- Added bilingual onboarding and results, keyboard controls, progress and cancellation, and self-contained validation receipts in text and JSON.
- Added a directly openable offline HTML distribution and reproducible ZIP with synthetic examples.
- Expanded acceptance coverage to served and local-file workflows and added a cross-platform browser matrix and benchmarks.

## 0.1.0

Original offline ZIP metadata validator, editable JSON rules, Chinese instructions, keyboard-accessible pickers, synthetic examples, browser network checks and CI. [Verified v0.1 source](https://github.com/cobalt-otter/submit-check/tree/bf096fb4a98dd596466f33797ee9538fa30c1f26)
