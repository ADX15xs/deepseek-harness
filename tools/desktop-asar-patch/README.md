# Desktop app.asar performance patch

English | [中文](README.zh.md)

## Summary

The installed Desktop host runs the built `app.asar`, not the checkout, so source-level performance patches take effect only after their rebuilt bundles are injected into the archive. This directory holds the injector (`build-patched-asar.mjs`) and the installer (`install-patched-asar.ps1`) used by the perf-patch branch, plus the audit checklist for a rebase. Read this before rebasing or reinstalling the patch.

## Table of Contents

- [What the scripts do](#what-the-scripts-do)
- [Rebase and release a new version](#rebase-and-release-a-new-version)
- [Reuse repository skills and gates](#reuse-repo-skills-and-gates)
- [Verify the injected archive](#verify-the-injected-archive)
- [Audit the rebase for regressions and injection](#audit-the-rebase-for-regressions-and-injection)
- [Pitfalls](#pitfalls)
- [Dev Note](#dev-note)

<a id="what-the-scripts-do"></a>

## What the scripts do

| File | Job |
|---|---|
| `build-patched-asar.mjs` | Reads the built bundles listed in `REPLACEMENTS`, checks each contains its marker strings, and writes a new archive with every other entry copied byte for byte. |
| `install-patched-asar.ps1` | Verifies the patched archive's markers, refuses while the host is running, backs up `app.asar`, swaps, rechecks, and rolls back on failure. |

The build is not reproducible: CSS module class names are randomized per build, so a whole-archive rebuild would change tens of thousands of unrelated entries. The injector therefore replaces only the bundles named in `REPLACEMENTS`; every other entry stays byte-identical to the installed stock archive.

Both scripts verify by symbol, not by hash, because hashes differ across machines for the same source. `REPLACEMENTS` and `$markerSpecs` must describe the same archive entries with the same markers; keep the two lists in sync whenever a patch adds or removes a bundle.

<a id="rebase-and-release-a-new-version"></a>

## Rebase and release a new version

1. Confirm the installed host and the checkout agree on the version: the root `package.json` version and the host UI version must match the upstream release tag. Do not install a patch built for another version.
2. Harden the build environment: `pnpm install --frozen-lockfile`, then `pnpm run build:artifacts` and `pnpm run build:check`. Set `DSH_SKIP_CUA_HELPER_BUILD=1` only on machines without the .NET SDK; the gate reports what it skipped.
3. Rebase the perf commits onto the new tag (`git rebase --onto <new-tag> <old-tag> <perf-branch>` or replay them with `git am`). Resolve conflicts by keeping the upstream change and re-applying the optimization in its new location. Run `git range-diff` to record that each commit replayed identically.
4. Update the commit messages' version references and any version-dependent path or marker that changed. Check that no source file outside the intended packages was touched.
5. Run the gates and the probes (see below), then update `REPLACEMENTS` and `$markerSpecs` for any new or changed bundle. Rebuild first, then build the archive:

   ```sh
   node tools/desktop-asar-patch/build-patched-asar.mjs --repo . --asar <install>/resources/app.asar --out ./app.asar.patched
   ```

6. Close every DeepSeek Harness process (including the tray icon), then run the installer with the new archive path and the installation directory. The default `InstallDir` in the script is only a machine convenience; pass the actual directory.
7. Reopen the host and verify (next section).

<a id="reuse-repo-skills-and-gates"></a>

## Reuse repository skills and gates

This guide owns only the asar-patch-specific parts; general rules stay with their repository owners:

| Step | Existing asset |
|---|---|
| List the change scope | `pnpm --silent run change-scope --base <upstream tag>` (JSON path list); `git range-diff` |
| Select the smallest checks | [dsh-pre-push-checks](../../.agents/skills/dsh-pre-push-checks/SKILL.md) |
| Performance measurement and benchmarks | [dsh-speed-up-perf](../../.agents/skills/dsh-speed-up-perf/SKILL.md) |
| Concurrency, timeout, and memory failure triage | [dsh-ci-test-reliability](../../.agents/skills/dsh-ci-test-reliability/SKILL.md) |
| Review after the rebase | [dsh-code-review](../../.agents/skills/dsh-code-review/SKILL.md) |
| Edit documentation | [dsh-doc-writing](../../.agents/skills/dsh-doc-writing/SKILL.md); `pnpm run test:docs` |
| Source and build gates | `pnpm run typecheck`, `pnpm run build:artifacts`, `pnpm run build:check` |

Those skills cover how to measure, which checks to select, and how to review; they do not cover asar injection or the marker lists. The repository has no spec or gate for the two scripts in `tools/desktop-asar-patch/` yet; verification is the audit in this guide.

<a id="verify-the-injected-archive"></a>

## Verify the injected archive

- Whole-archive hash: compare the installed `app.asar` with the built `app.asar.patched`; they must be identical. Record the size and sha256 in the release note.
- Backup: `app.asar.bak-before-perf-patch` must be the untouched stock archive, with no patch marker. Restore it while the host is closed to undo the patch.
- Markers: run the marker check from `install-patched-asar.ps1` against the installed archive; all markers must be present, and the stock backup must fail the check.
- Entry diff against stock: every differing entry must appear in `REPLACEMENTS`, and every `REPLACEMENTS` entry must differ. The archive entry count and every other entry must be identical. If anything differs beyond the declared list, stop and audit before using the host.
- Built content: each replaced entry must be byte-identical to the corresponding `builtPath` file; this catches a stale `lib` directory or an archive built from an older checkout.
- Runtime check: after reopening, the DevTools console check `document.querySelectorAll('[data-chat-head-spacer]').length` reports the head spacer the patch renders (`>= 1` in a long session).

<a id="audit-the-rebase-for-regressions-and-injection"></a>

## Audit the rebase for regressions and injection

- Scope: list every changed file with `git diff --stat <upstream-tag> HEAD`. Every changed file must be in an expected package or test. A modified prompt, skill text, permission rule, sandbox path, dependency, lockfile, CI workflow or config is a red flag.
- History: use `git range-diff` on the old and new branch ranges; each commit comment should match the old one, and conflicts should only be the reported ones.
- Suspicious code: search added lines for network APIs, process spawning, dynamic code evaluation, environment reads, base64 blobs and non-ASCII zero-width characters. Inspect anything unexpected rather than accepting it as performance work.
- Markers and lists: confirm `REPLACEMENTS` and `$markerSpecs` are equal sets and that every marker occurs in the built artifact. A marker that only exists in a comment or in a test is not a valid runtime check.
- Tests: run the changed spec files, the whole `ui-chat` + `ui-conversation` client suites, `typecheck`, `build:artifacts` and `build:check`. Record failures with their error text; a timeout under load is not proof of a code failure.
- Performance: run `packages/client/ui-conversation/tests/single-turn-projection.perf.client.ts` on both the baseline and the patched checkout in an interleaved A/B sequence on the same quiet machine, and report the per-step growth ratio and cumulative time. Also compare against the previous patch wave so a change that helps one path is not hiding a regression elsewhere.
- Regression judgement: read the new caches and fast paths for stale state, unbounded growth, changed invalidation, and use of the fast path before validation. A new test must not delete an existing assertion.

<a id="pitfalls"></a>

## Pitfalls

- A script argument mistake can be destructive: `build-patched-asar.mjs` uses `--out` for its output; never pass an asar path as an output argument. Verify resolved paths before writing, and never overwrite the installed `app.asar` while the host is running.
- High test concurrency can exhaust the Node heap on this repository (vitest exits with an out-of-memory crash). Reduce `--maxWorkers` or run one spec file alone before calling it a failure.
- Rebuild before building the archive: `lib` directories can be stale from an earlier commit. `build-patched-asar.mjs` rejects missing markers, so a stale build fails loudly.
- The Windows test suite has an environment-only symlink failure (`EPERM` in `present-open.host.spec.ts`); confirm the failure text before counting it.

<a id="dev-note"></a>

## Dev Note

The scripts are the only tooling for this workflow. The two lists in them are the source of truth for which archive entries the patch owns; update both in the same commit. This guide lives beside the scripts so a rebase starts from the same directory.
