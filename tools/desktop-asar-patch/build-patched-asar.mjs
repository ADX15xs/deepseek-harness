import { createHash } from "node:crypto"
import { existsSync, openSync, readFileSync, readSync, closeSync, statSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { parseArgs } from "node:util"

/**
 * Build a patched app.asar for the installed DeepSeek Harness.
 *
 * Replaces only the perf-patched bundles (Desktop main, Host libs, and Client
 * bundles), leaving every other archive entry byte-identical. The build is not
 * reproducible (CSS module class names are randomized per build), so a
 * whole-archive rebuild would introduce thousands of unrelated changes.
 *
 * Run "pnpm run build:artifacts" first (and build @deepseek-ai/dsh-desktop if
 * updating lib/main.js).
 */

const REPLACEMENTS = [
  {
    archivePath: "lib/main.js",
    builtPath: "apps/desktop/lib/main.js",
    markers: ["accept-encoding", "identity", "public, max-age=31536000, immutable"],
  },
  {
    archivePath: "dsh/node_modules/@deepseek-ai/dsh-app-boot/lib/index.js",
    builtPath: "packages/boot/app-boot/lib/index.js",
    markers: ["fastRealpath", "realCache", "return pkg.manifest"],
  },
  {
    archivePath: "dsh/node_modules/@deepseek-ai/dsh-host-directory-picker-auto/lib/index.js",
    builtPath: "packages/host/directory-picker-auto/lib/index.js",
    markers: ["linuxChooser: process.platform"],
  },
  {
    archivePath: "dsh/node_modules/@deepseek-ai/dsh-llm/lib/index.js",
    builtPath: "packages/llm/llm/lib/index.js",
    markers: ["toolsUnchanged", "snapshotAndFreezeTimedChunk", "isPlainDeltaNumber"],
  },
  {
    archivePath: "dsh/node_modules/@deepseek-ai/dsh-llm/lib/types/assistant-stream.js",
    builtPath: "packages/llm/llm/lib/types/assistant-stream.js",
    markers: ["snapshotAndFreezeTimedChunk", "isPlainDeltaNumber"],
  },
  {
    archivePath: "dsh/node_modules/@deepseek-ai/dsh-llm/lib/types/content.js",
    builtPath: "packages/llm/llm/lib/types/content.js",
    markers: ["toolsUnchanged"],
  },
  {
    archivePath: "dsh/node_modules/@deepseek-ai/dsh-util-values/lib/index.js",
    builtPath: "packages/util/values/lib/index.js",
    markers: ["deeplyFrozenObjects"],
  },
  {
    archivePath: "node_modules/@deepseek-ai/dsh-util-values/lib/index.js",
    builtPath: "packages/util/values/lib/index.js",
    markers: ["deeplyFrozenObjects"],
  },
  {
    archivePath: "node_modules/@deepseek-ai/dsh-util-values/lib/types/index.js",
    builtPath: "packages/util/values/lib/types/index.js",
    markers: ["deeplyFrozenObjects"],
  },
  {
    archivePath: "dsh/node_modules/@deepseek-ai/dsh-session-data/lib/index.js",
    builtPath: "packages/core/session-data/lib/index.js",
    markers: ["decodedCache"],
  },
  {
    archivePath: "dsh/node_modules/@deepseek-ai/dsh-session-projection/lib/index.js",
    builtPath: "packages/session/session-projection/lib/index.js",
    markers: ["viewCache", "nullView"],
  },
  {
    archivePath: "dsh/node_modules/@deepseek-ai/dsh-session-projection-cache/lib/index.js",
    builtPath: "packages/session/session-projection-cache/lib/index.js",
    markers: ["putDetached"],
  },
  {
    archivePath: "dsh/node_modules/@deepseek-ai/dsh-attachment-local/lib/index.js",
    builtPath: "packages/attachment/attachment-local/lib/index.js",
    markers: ["knownAlpha", "tryReadCachedRequestImage"],
  },
  {
    archivePath: "dsh/node_modules/@deepseek-ai/dsh-skill-filesystem/lib/index.js",
    builtPath: "packages/skill/skill-filesystem/lib/index.js",
    markers: ["normalizedTarget"],
  },
  {
    archivePath: "dsh/node_modules/@deepseek-ai/dsh-client-ui-chat/lib/client.js",
    builtPath: "packages/client/ui-chat/lib/client.js",
    markers: ["data-chat-head-spacer", "orderMaxAnchor", "appendedKeys", "maxAnchorOf", "appendPlan", "trimHead", "MOUNT_LIVE_TRIM_THRESHOLD", "processActivityIncremental", "findLastParagraphSeparator", "settledPrefix", "heights.has("],
  },
  {
    archivePath: "dsh/node_modules/@deepseek-ai/dsh-client-ui-conversation/lib/client.js",
    builtPath: "packages/client/ui-conversation/lib/client.js",
    markers: ["locationAgnosticUpdate", "restructureTurns", "scopedSeqsByTurn", "ConversationComposerSeat", "transientsByAttempt"],
  },
  {
    archivePath: "dsh/node_modules/@deepseek-ai/dsh-client-ui-tool/lib/client.js",
    builtPath: "packages/client/ui-tool/lib/client.js",
    markers: ["deriveAutoReviewDenial(call.block)!==null"],
  },
  {
    archivePath: "dsh/node_modules/@deepseek-ai/dsh-session-persistence-jsonl/lib/index.js",
    builtPath: "packages/session/session-persistence-jsonl/lib/index.js",
    markers: ["DEFAULT_LIST_CONCURRENCY = 16", "COLD_LOG_MEMO_MAX_BYTES"],
  },
  {
    archivePath: "dsh/node_modules/@deepseek-ai/dsh-session-reference/lib/index.js",
    builtPath: "packages/context/session-reference/lib/index.js",
    markers: ["listedRecordsCache", "LISTED_CACHE_TTL_MS", "candidateSearchCache"],
  },
  {
    archivePath: "dsh/node_modules/@deepseek-ai/dsh-session-reference/lib/types/index.js",
    builtPath: "packages/context/session-reference/lib/types/index.js",
    markers: ["listedRecordsCache", "LISTED_CACHE_TTL_MS", "candidateSearchCache"],
  },
  {
    archivePath: "dsh/node_modules/@deepseek-ai/dsh-file-reference-local/lib/index.js",
    builtPath: "packages/context/file-reference-local/lib/index.js",
    markers: ["READ_ONLY_FILE_SEARCH_TOOLS", "hasHiddenSegment", "toolCallNames", "indexPath"],
  },
  {
    archivePath: "dsh/node_modules/@deepseek-ai/dsh-session-search-sqlite/lib/index.js",
    builtPath: "packages/session-search/session-search-sqlite/lib/index.js",
    markers: ["PRAGMA cache_size = -32768", "LIST_STATES_SQL", "hashEventsAsync", "BATCH_DOC_TEXTS_SQL", "BATCH_TITLE_TEXTS_SQL", "prepareSql", "docs_by_id_time", "/*prefilter*/"],
  },
  {
    archivePath: "dsh/node_modules/@deepseek-ai/dsh-session-search-sqlite/resources/sql/schema.sql",
    builtPath: "packages/session-search/session-search-sqlite/resources/sql/schema.sql",
    markers: ["docs_by_id_time"],
  },
  {
    archivePath: "dsh/node_modules/@deepseek-ai/dsh-session-search-sqlite/resources/sql/search/verify.sql",
    builtPath: "packages/session-search/session-search-sqlite/resources/sql/search/verify.sql",
    markers: ["/*prefilter*/"],
  },
  {
    archivePath: "dsh/node_modules/@deepseek-ai/dsh-client-ui-workspace/lib/client.js",
    builtPath: "packages/client/ui-workspace/lib/client.js",
    markers: ["previousIndexRef", "SearchResultItem=(0,react.memo)(", "SessionNodeItem=(0,react.memo)("],
  },
  {
    archivePath: "dsh/node_modules/@deepseek-ai/dsh-session-stats/lib/index.js",
    builtPath: "packages/session/session-stats/lib/index.js",
    markers: ["statsViewCache", "STATS_VIEW_CACHE_LIMIT"],
  },
  {
    archivePath: "dsh/node_modules/@deepseek-ai/dsh-session-stats/lib/types/projection.js",
    builtPath: "packages/session/session-stats/lib/types/projection.js",
    markers: ["statsViewCache", "STATS_VIEW_CACHE_LIMIT"],
  },
  {
    archivePath: "dsh/node_modules/@deepseek-ai/dsh-api-session-controller/lib/index.js",
    builtPath: "packages/api/session-controller/lib/index.js",
    markers: ["clearAttempt"],
  },
  {
    archivePath: "dsh/node_modules/@deepseek-ai/dsh-api-session-controller/lib/types/assistant-stream.js",
    builtPath: "packages/api/session-controller/lib/types/assistant-stream.js",
    markers: ["clearAttempt"],
  },
  {
    archivePath: "dsh/node_modules/@deepseek-ai/dsh-api-session-controller/lib/client.js",
    builtPath: "packages/api/session-controller/lib/client.js",
    markers: ["hasTransients", "appendToRope", "APPEND_LEAF_CAPACITY", "makeSealedLeaf"],
  },
  {
    archivePath: "dsh/node_modules/@deepseek-ai/dsh-api-session-controller/lib/types/client/contract/events.js",
    builtPath: "packages/api/session-controller/lib/types/client/contract/events.js",
    markers: ["hasTransients", "appendToRope", "APPEND_LEAF_CAPACITY", "makeSealedLeaf"],
  },
  {
    archivePath: "dsh/node_modules/@deepseek-ai/dsh-compaction-basic/lib/index.js",
    builtPath: "packages/compaction/compaction-basic/lib/index.js",
    markers: ["compactionEntryStateCache", "measureTotalTokens"],
  },
  {
    archivePath: "dsh/node_modules/@deepseek-ai/dsh-token-meter/lib/index.js",
    builtPath: "packages/llm/token-meter/lib/index.js",
    markers: ["measureTotalTokens", "priceSurfaceTotal"],
  },
  {
    archivePath: "dsh/node_modules/@deepseek-ai/dsh-token-meter/lib/types/index.js",
    builtPath: "packages/llm/token-meter/lib/types/index.js",
    markers: ["measureTotalTokens", "priceSurfaceTotal"],
  },
  {
    archivePath: "dsh/node_modules/@deepseek-ai/dsh-token-meter/lib/types/route-pricing.js",
    builtPath: "packages/llm/token-meter/lib/types/route-pricing.js",
    markers: ["priceSurfaceTotal"],
  },
  {
    archivePath: "dsh/node_modules/@deepseek-ai/dsh-session-store/lib/index.js",
    builtPath: "packages/core/session-store/lib/index.js",
    markers: ["nextTexts", "nextIds"],
  },
  {
    archivePath: "dsh/node_modules/@deepseek-ai/dsh-agent/lib/index.js",
    builtPath: "packages/core/agent/lib/index.js",
    markers: ['typeof returned === "object" || typeof returned === "function"', "Promise.resolve(returned).catch"],
  },
  {
    archivePath: "dsh/node_modules/@deepseek-ai/dsh-agent/lib/types/dispatch.js",
    builtPath: "packages/core/agent/lib/types/dispatch.js",
    markers: ["typeof returned === 'object' || typeof returned === 'function'", "Promise.resolve(returned).catch"],
  },
  {
    archivePath: "dsh/node_modules/@deepseek-ai/dsh-tools/lib/shared-C64KO75P.js",
    builtPath: "packages/core/tools/lib/shared-BNUlsPr3.js",
    markers: ["isLosslessJsonMemoized", "verifiedJson"],
  },
  {
    archivePath: "dsh/node_modules/@deepseek-ai/dsh-tools/lib/types/json-schema.js",
    builtPath: "packages/core/tools/lib/types/json-schema.js",
    markers: ["isLosslessJsonMemoized", "verifiedJson"],
  },
  {
    archivePath: "dsh/node_modules/@deepseek-ai/dsh-session-format-v3-to-v4/lib/index.js",
    builtPath: "packages/session/session-format-v3-to-v4/lib/index.js",
    markers: ["boundContext", "sourceSet"],
  },
  {
    archivePath: "dsh/node_modules/@deepseek-ai/dsh-api-terminal-controller/lib/index.js",
    builtPath: "packages/api/terminal-controller/lib/index.js",
    markers: ["GRAPHEME_SEGMENTER", "Buffer.byteLength"],
  },
  {
    archivePath: "dsh/node_modules/@deepseek-ai/dsh-api-terminal-controller/lib/types/screen.js",
    builtPath: "packages/api/terminal-controller/lib/types/screen.js",
    markers: ["GRAPHEME_SEGMENTER", "Buffer.byteLength"],
  },
  {
    archivePath: "dsh/node_modules/@deepseek-ai/dsh-tool-fs-search/lib/index.js",
    builtPath: "packages/fs/tool-fs-search/lib/index.js",
    markers: ["index < maxMatches ?", "let low = 1;", "const mid = low + high >>> 1;"],
  },
  {
    archivePath: "dsh/node_modules/@deepseek-ai/dsh-client-ui-deliverables/lib/client.js",
    builtPath: "packages/client/ui-deliverables/lib/client.js",
    markers: ["MAX_HOST_READ_ENTRIES", "accessOrder"],
  },
]

const { values } = parseArgs({
  options: {
    repo: { type: "string" },
    asar: { type: "string" },
    out: { type: "string" },
  },
})

if (!values.repo || !values.asar || !values.out) {
  console.error("usage: node build-patched-asar.mjs --repo <checkout> --asar <app.asar> --out <file>")
  process.exit(2)
}

function readArchive(file) {
  const fd = openSync(file, "r")
  const head = Buffer.alloc(16)
  readSync(fd, head, 0, 16, 0)
  const headerSize = head.readUInt32LE(4)
  const strLen = head.readUInt32LE(12)
  const headerBuf = Buffer.alloc(strLen)
  readSync(fd, headerBuf, 0, strLen, 16)
  const header = JSON.parse(headerBuf.toString("utf8"))
  const dataBase = 8 + headerSize
  const data = Buffer.alloc(statSync(file).size - dataBase)
  readSync(fd, data, 0, data.length, dataBase)
  closeSync(fd)
  return { header: header, data: data }
}

function collect(node, prefix, out) {
  for (const name of Object.keys(node.files || {})) {
    const entry = node.files[name]
    const path = prefix ? prefix + "/" + name : name
    if (entry.files) collect(entry, path, out)
    else if (entry.size !== undefined && entry.offset !== undefined && !entry.unpacked) out.push({ path: path, entry: entry })
  }
  return out
}

const stock = readArchive(values.asar)
const entries = collect(stock.header, "", [])
console.log("archive entries: " + entries.length)

const replacements = new Map()
for (const spec of REPLACEMENTS) {
  const builtFile = join(values.repo, spec.builtPath)
  if (!existsSync(builtFile)) {
    throw new Error("missing build output: " + builtFile + " (run pnpm run build:artifacts)")
  }
  const content = readFileSync(builtFile)
  const text = content.toString("utf8")
  const missing = spec.markers.filter(function (m) { return !text.includes(m) })
  if (missing.length > 0) {
    throw new Error(spec.builtPath + " is not the patched build; missing: " + missing.join(", "))
  }
  let found = false
  for (const e of entries) { if (e.path === spec.archivePath) found = true }
  if (!found) throw new Error("archive entry not found: " + spec.archivePath)
  replacements.set(spec.archivePath, content)
  console.log("  " + spec.builtPath + " -> " + spec.archivePath + " (" + content.length + " bytes)")
}

const chunks = []
let cursor = 0
const replaced = []
for (const item of entries) {
  const start = Number(item.entry.offset)
  let content = stock.data.subarray(start, start + item.entry.size)
  const replacement = replacements.get(item.path)
  if (replacement) { content = replacement; replaced.push(item.path) }
  item.entry.offset = String(cursor)
  item.entry.size = content.length
  const hash = createHash("sha256").update(content).digest("hex")
  item.entry.integrity = { algorithm: "SHA256", hash: hash, blockSize: 4194304, blocks: [hash] }
  chunks.push(content)
  cursor += content.length
}

if (replaced.length !== REPLACEMENTS.length) {
  throw new Error("expected " + REPLACEMENTS.length + " replacements, made " + replaced.length)
}

const data = Buffer.concat(chunks)
const headerJson = Buffer.from(JSON.stringify(stock.header), "utf8")
const aligned = Math.ceil(headerJson.length / 4) * 4
const headerBuf = Buffer.alloc(16 + aligned)
headerBuf.writeUInt32LE(4, 0)
headerBuf.writeUInt32LE(8 + aligned, 4)
headerBuf.writeUInt32LE(aligned + 4, 8)
headerBuf.writeUInt32LE(headerJson.length, 12)
headerJson.copy(headerBuf, 16)

writeFileSync(values.out, Buffer.concat([headerBuf, data]))

const outSha = createHash("sha256").update(readFileSync(values.out)).digest("hex")
console.log("")
console.log("wrote:  " + values.out)
console.log("size:   " + statSync(values.out).size)
console.log("sha256: " + outSha)
console.log("")
console.log("Replaced entries:")
for (const p of replaced) console.log("  " + p)
