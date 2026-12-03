# SubmitCheck v1.0 release checklist

## Baseline

The release branch starts at public v0.1 commit `bf096fb4a98dd596466f33797ee9538fa30c1f26`, tree `2a96251d67e375e7d76d693ccb0fffba6d4e25a3`. Before development the local and remote main branches agreed and the worktree was clean, including untracked files. The original tested v0.1 root is `39126bb7b9a2b0b9e2a1a6921367085f078e7223`. Work is isolated on `release/1.0`.

## Local evidence

- [x] Legacy v1 templates and the three v2 presets pass versioned schema and semantic validation tests. Negative cases exercise unsupported rules, duplicates, conflicts, wildcard scope and work limits.
- [x] The bilingual form, JSON editor, ZIP and directory inputs, progress controls and receipts run from local HTML. Regression tests cover invalid files, stale results and cancelled checks.
- [x] Synthetic metadata range tests verify that the ZIP reader skips file bodies. Entry counts, path depth and archive and directory sizes have hard bounds.
- [x] Open the source entry point, serve it over loopback and open the standalone page in isolation. Test keyboard selection, narrow layout, zero requests after selection and the ZIP-only folder fallback.
- [x] Compare the checked-in distribution against a fresh deterministic build. The consumer archive contains HTML, instructions, license, sample rules and two synthetic ZIPs.
- [x] Measure actual standalone page startup and typical and 1,000-entry ZIP checks. See the [methodology and results](docs/BENCHMARK.md).
- [x] Audit the locked development dependencies and scan the release source, generated assets and project-owned examples for private material.

## Promotion and readback

1. Run [SubmitCheck tests](https://github.com/cobalt-otter/submit-check/actions/workflows/ci.yml) on the candidate branch. Require success for Linux/Chromium, Windows/Firefox and macOS/WebKit.
2. Advance main by fast-forward only. Fetch the public commit, compare the exact Git tree and commit IDs, then repeat the direct-open check in the stable local folder.
3. Read the CI result for the pushed main commit. Verify the type and target of any published tag, the [release listing](https://github.com/cobalt-otter/submit-check/releases), and public asset bytes. If a publication surface is unavailable, retain the verified direct downloads in [dist](dist/) and record the missing item in the handoff.

Development-only CI uses read-only repository permissions. The code and offline distribution have no service account, authentication or runtime network dependency.
