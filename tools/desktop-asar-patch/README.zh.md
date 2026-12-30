# 桌面 app.asar 性能补丁

[English](README.md) | 中文

## 概述

已安装的 Desktop 宿主运行的是构建好的 `app.asar`，不是仓库源码，因此源码层的性能补丁只有在重建后的 bundle 被注入归档之后才会生效。本目录放的是 perf-patch 分支使用的注入脚本（`build-patched-asar.mjs`）、安装脚本（`install-patched-asar.ps1`），以及一次 rebase 的审计清单。rebase 或重新安装补丁之前先读这份说明。

## 目录

- [脚本做什么](#what-the-scripts-do)
- [Rebase 并发布新版本](#rebase-and-release-a-new-version)
- [复用仓库 skill 与门禁](#reuse-repo-skills-and-gates)
- [验证注入结果](#verify-the-injected-archive)
- [为回归与注入审计 rebase](#audit-the-rebase-for-regressions-and-injection)
- [注意事项](#pitfalls)
- [开发备注](#dev-note)

<a id="what-the-scripts-do"></a>

## 脚本做什么

| 文件 | 作用 |
|---|---|
| `build-patched-asar.mjs` | 读取 `REPLACEMENTS` 中列出的构建产物，确认每个都包含其标记字符串，然后写出一个新归档，其余条目逐字节原样复制。 |
| `install-patched-asar.ps1` | 校验补丁归档的标记，宿主运行中拒绝执行，备份 `app.asar`、替换、复核，失败时自动回滚。 |

构建不可复现：CSS 模块类名每次构建随机生成，整包重建会改动数万个无关条目。因此注入器只替换 `REPLACEMENTS` 点名的 bundle，其余每个条目都与已安装的 stock 归档逐字节一致。

两个脚本都按符号而不是按哈希校验，因为同一份源码在不同机器上构建出的哈希不同。`REPLACEMENTS` 与 `$markerSpecs` 必须描述同一组归档条目及其标记；补丁增删 bundle 时，两个清单要一起改。

<a id="rebase-and-release-a-new-version"></a>

## Rebase 并发布新版本

1. 确认宿主与仓库版本一致：根目录 `package.json` 的版本和宿主 UI 版本都必须等于上游发布 tag。不要把为其他版本构建的补丁装上去。
2. 准备构建环境：`pnpm install --frozen-lockfile`，再跑 `pnpm run build:artifacts` 与 `pnpm run build:check`。只有缺少 .NET SDK 的机器才设置 `DSH_SKIP_CUA_HELPER_BUILD=1`；门禁会报告它跳过了什么。
3. 把 perf 提交 rebase 到新 tag 上（`git rebase --onto <new-tag> <old-tag> <perf-branch>` 或用 `git am` 重放）。解决冲突时保留上游改动，再在新位置重新应用优化。跑 `git range-diff` 记录每个提交是否原样重放。
4. 更新提交信息里的版本引用，以及任何随版本变化的路径或标记。确认没有改到预期包之外的源码。
5. 跑门禁与探针（见下文），再为新出现或变化的 bundle 更新 `REPLACEMENTS` 与 `$markerSpecs`。先重建，再生成归档：

   ```sh
   node tools/desktop-asar-patch/build-patched-asar.mjs --repo . --asar <install>/resources/app.asar --out ./app.asar.patched
   ```

6. 关闭所有 DeepSeek Harness 进程（包括托盘图标），然后用新归档路径和安装目录运行安装脚本。脚本里的默认 `InstallDir` 只是本机方便值，要传实际目录。
7. 重新打开宿主并验证（见下一节）。

<a id="reuse-repo-skills-and-gates"></a>

## 复用仓库 skill 与门禁

本说明只放 asar 补丁独有的东西；通用规则交给仓库已有的 owner，不在这里重写：

| 步骤 | 用的现有资产 |
|---|---|
| 列改动范围 | `pnpm --silent run change-scope --base <上游 tag>`（输出 JSON 路径清单）；`git range-diff` |
| 选最少检查 | [dsh-pre-push-checks](../../.agents/skills/dsh-pre-push-checks/SKILL.md) |
| 性能测量与基准 | [dsh-speed-up-perf](../../.agents/skills/dsh-speed-up-perf/SKILL.md) |
| 并发/超时/内存失败判读 | [dsh-ci-test-reliability](../../.agents/skills/dsh-ci-test-reliability/SKILL.md) |
| rebase 后审查 | [dsh-code-review](../../.agents/skills/dsh-code-review/SKILL.md) |
| 改说明文档 | [dsh-doc-writing](../../.agents/skills/dsh-doc-writing/SKILL.md)；`pnpm run test:docs` |
| 源码/构建门禁 | `pnpm run typecheck`、`pnpm run build:artifacts`、`pnpm run build:check` |

这些 skill 覆盖的是「怎么测、怎么选检查、怎么审」，不覆盖 asar 注入与标记清单本身；那部分在本说明里。仓库里目前还没有针对 `tools/desktop-asar-patch/` 两个脚本的 spec 或门禁，验证靠本说明的审计步骤。

<a id="verify-the-injected-archive"></a>

## 验证注入结果

- 整包哈希：把已安装的 `app.asar` 与构建出的 `app.asar.patched` 对比，必须完全一致；把大小与 sha256 记进发布说明。
- 备份：`app.asar.bak-before-perf-patch` 必须是没有补丁标记的原始 stock 归档；关闭宿主后用它可以撤销补丁。
- 标记：用 `install-patched-asar.ps1` 的校验逻辑检查已安装归档，标记必须全部命中，而 stock 备份必须不命中。
- 与 stock 的条目差异：每个有差异的条目都必须出现在 `REPLACEMENTS` 里，`REPLACEMENTS` 的每个条目也都必须有差异；条目总数和其余条目必须完全一致。如果出现声明清单之外的差异，先停下审计，不要使用宿主。
- 构建内容：每个被替换条目都必须与对应的 `builtPath` 文件逐字节一致；这能发现过期的 `lib` 目录或来自旧 checkout 的归档。
- 运行时检查：重新打开后，在 DevTools Console 跑 `document.querySelectorAll('[data-chat-head-spacer]').length`，长会话中应报告补丁渲染的头部 spacer（`>= 1`）。

<a id="audit-the-rebase-for-regressions-and-injection"></a>

## 为回归与注入审计 rebase

- 范围：用 `git diff --stat <upstream-tag> HEAD` 列出每个改动文件，每个都必须属于预期的包或测试。改动 prompt、skill 文本、权限规则、sandbox 路径、依赖、lockfile、CI workflow 或配置都是危险信号。
- 历史：对新旧两段分支跑 `git range-diff`；每个提交的注释应与旧版一致，冲突只应是已报告的那些。
- 可疑代码：在新增行里搜索网络 API、进程启动、动态代码求值、环境读取、base64 块与非 ASCII 零宽字符。任何意外内容都要检查，不能因为它是「性能改动」就放过。
- 标记与清单：确认 `REPLACEMENTS` 与 `$markerSpecs` 是相等集合，且每个标记都出现在构建产物里。只存在于注释或测试里的标记不能当运行时校验用。
- 测试：跑改动过的 spec、`ui-chat` + `ui-conversation` 全量 client 测试、`typecheck`、`build:artifacts`、`build:check`。记录失败时要带上错误文本；高负载下的超时不能直接当成代码失败。
- 性能：在同机上安静时段交替跑基线版和补丁版 checkout 的 `packages/client/ui-conversation/tests/single-turn-projection.perf.client.ts`（A/B 交错），报告每步增长比与累计耗时；同时与上一轮补丁对比，确认某条路径的收益没有掩盖别处的回归。
- 回归判断：读新增的缓存与快路径，检查状态过期、无界增长、失效逻辑变化，以及是否在校验前走了快路径。新增测试不能删除已有断言。

<a id="pitfalls"></a>

## 注意事项

- 脚本参数写错可能是破坏性的：`build-patched-asar.mjs` 用 `--out` 指定输出；绝不能把 asar 路径当输出参数传入。写文件前先核对解析后的路径，宿主运行时绝不要覆盖已安装的 `app.asar`。
- 本仓库高并发跑测试可能耗尽 Node 堆（vitest 以 out-of-memory 崩溃退出）。先降低 `--maxWorkers` 或单独跑一个 spec 文件，再判定是否真的失败。
- 生成归档前先重建：`lib` 目录可能停留在旧提交。`build-patched-asar.mjs` 缺少标记就拒绝执行，过期的构建会大声失败。
- Windows 测试套件有一个环境性 symlink 失败（`present-open.host.spec.ts` 的 `EPERM`）；确认错误文本后再算数。

<a id="dev-note"></a>

## 开发备注

这两个脚本是这条流程唯一的工具。脚本里的两个清单是「补丁拥有哪些归档条目」的唯一真相；同一提交里一起改。本说明放在脚本旁边，让每次 rebase 从同一个目录开始。
