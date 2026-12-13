import { createHash } from "node:crypto"
import { existsSync, openSync, readFileSync, readSync, closeSync, statSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { parseArgs } from "node:util"

/**
 * Build a patched app.asar for the installed DeepSeek Harness.
 *
 * Replaces only the two client bundles the perf patch touches, leaving every
 * other archive entry byte-identical. The build is not reproducible (CSS module
 * class names are randomized per build), so a whole-archive rebuild would
 * introduce thousands of unrelated changes; this keeps the diff to two files.
 *
 * Run "pnpm run build:artifacts" in the repo first.
 */

const REPLACEMENTS = [
  {
    archivePath: "dsh/node_modules/@deepseek-ai/dsh-client-ui-chat/lib/client.js",
    builtPath: "packages/client/ui-chat/lib/client.js",
    markers: ["data-chat-head-spacer", "orderMaxAnchor", "appendedKeys", "maxAnchorOf", "appendPlan"],
  },
  {
    archivePath: "dsh/node_modules/@deepseek-ai/dsh-client-ui-conversation/lib/client.js",
    builtPath: "packages/client/ui-conversation/lib/client.js",
    markers: ["locationAgnosticUpdate", "restructureTurns", "scopedSeqsByTurn"],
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