---
name: dsh-desktop-asar-patch
description: Use when rebasing, reinstalling, or auditing the DeepSeek Harness desktop app.asar performance patch in this repository: rebuild the perf bundles for a new version, inject them into the installed host, verify markers and entries, and check the rebase for regressions or hidden injection.
---

# Desktop app.asar performance patch

Read [the guide](../../../tools/desktop-asar-patch/README.zh.md) first; it owns the workflow: rebase, build, inject, verify, audit. This skill is only the discovery entry point, not a second copy of the procedure.

## Fast orientation

- `tools/desktop-asar-patch/build-patched-asar.mjs` writes a new archive replacing only the entries in its `REPLACEMENTS` list (every other entry is copied byte for byte; the build is not reproducible).
- `tools/desktop-asar-patch/install-patched-asar.ps1` verifies markers, stops while the host is running, backs up, swaps, rechecks and rolls back on failure.
- `REPLACEMENTS` and the installer's `$markerSpecs` list the same archive entries and must stay in sync (currently 45 entries). When a patch adds or removes a bundle, update both.
- Never pass an asar path as `--out`: the build script writes exactly that file. Never overwrite the installed `app.asar` while the host runs.

## Verify after installing

- installed archive hash equals the built patched file;
- every marker hits and the stock backup hits none;
- the entry diff against stock equals `REPLACEMENTS`, and each replaced entry is byte-identical to its `builtPath` file;
- the guide's audit list covers regression and injection checks; the general repository skills it names own measurement, check selection, and review.
