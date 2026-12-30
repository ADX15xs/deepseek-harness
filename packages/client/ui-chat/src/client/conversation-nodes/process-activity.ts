/** Tool-category and live-detail interpretation owned by Chat grouping. */
import { reasoningText } from '../reasoning-text.ts'
import type { ToolArgs } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { ProcessActivity, ProcessActivitySummary, RunningProcessActivity } from '../contract/process-groups.ts'
import type { ChatNode } from '../contract/chat-nodes.ts'
import { isRunningTool } from '../contract/chat-nodes.ts'
import type { ToolCallBlock } from '../contract/snapshot.ts'

function activity(name: string): RunningProcessActivity {
  if (name === 'read') return 'read'
  if (name === 'read_image') return 'readImage'
  if (name === 'grep' || name === 'glob' || name.endsWith('_inspect')) return 'search'
  if (name === 'write') return 'write'
  if (name === 'edit' || name === 'apply_patch') return 'edit'
  if (['bash', 'pwsh', 'exec_command', 'write_stdin'].includes(name) || name.startsWith('terminal_')) return 'commands'
  if (name === 'run_code' || name === 'cua_run_code') return 'code'
  if (name === 'web_search') return 'webSearch'
  if (name === 'web_fetch') return 'webFetch'
  if (name === 'subagent' || name.startsWith('subagent_')) return 'subagents'
  if (['todo_write', 'create_goal', 'update_goal', 'get_goal'].includes(name)) return 'plan'
  if (name === 'ask_user_question' || name === 'request_user_input') return 'questions'
  return 'tools'
}

const LIVE_TOOL_DETAIL_MAX_CHARS = 160
const LIVE_TOOL_DETAIL_PREFIX_CHARS = 512
const LIVE_TOOL_DETAIL_SEGMENTER = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
const LIVE_TOOL_DETAIL_KEYS = [
  'title', 'description', 'objective', 'task', 'task_name', 'name', 'question', 'questions', 'prompt', 'message',
  'command', 'cmd', 'queries', 'query', 'pattern', 'url', 'uri', 'file_path', 'path', 'target', 'action', 'status',
] as const

interface NormalizedDetail {
  readonly text: string
  readonly truncated: boolean
}

function normalizeLiveToolText(text: string): NormalizedDetail {
  const normalized = text.replace(/\s+/g, ' ').trim()
  if (normalized.length <= LIVE_TOOL_DETAIL_MAX_CHARS) return { text: normalized, truncated: false }
  const chars: string[] = []
  for (const { segment } of LIVE_TOOL_DETAIL_SEGMENTER.segment(normalized)) {
    if (chars.length === LIVE_TOOL_DETAIL_MAX_CHARS) {
      return {
        text: `${chars.slice(0, LIVE_TOOL_DETAIL_MAX_CHARS - 1).join('').trimEnd()}…`,
        truncated: true,
      }
    }
    chars.push(segment)
  }
  return { text: normalized, truncated: false }
}

function normalizeLiveToolDetail(value: unknown): string {
  const text = typeof value === 'string'
    ? value
    : Array.isArray(value) && value.every(item => typeof item === 'string')
      ? value.join(', ')
      : ''
  return normalizeLiveToolText(text).text
}

function argumentTextDetail(args: ToolArgs, key: string): string | undefined {
  let limit = LIVE_TOOL_DETAIL_PREFIX_CHARS
  while (true) {
    let prefix = args.textPrefix(key, limit)
    if (prefix === undefined) return undefined
    const last = prefix.charCodeAt(prefix.length - 1)
    if (last >= 0xd800 && last <= 0xdbff) {
      // The extra prefix read also observes a low surrogate arriving in a later delta.
      const extended = args.textPrefix(key, limit + 1) as string
      const next = extended.charCodeAt(prefix.length)
      if (next >= 0xdc00 && next <= 0xdfff) {
        prefix = extended
        limit++
      } else if (extended.length === prefix.length && !args.isSealed && !args.complete(key)) {
        prefix = prefix.slice(0, -1)
      }
    }
    const detail = normalizeLiveToolText(prefix)
    if (detail.truncated || !args.stringExceeds(key, limit)) return detail.text
    limit *= 2
  }
}

function questionDetail(value: unknown): string {
  if (!Array.isArray(value)) return ''
  for (const item of value) {
    if (item === null || typeof item !== 'object') continue
    const detail = normalizeLiveToolDetail(Reflect.get(item, 'question'))
    if (detail !== '') return detail
  }
  return ''
}

function isSettledTool(tool: ToolCallBlock): boolean {
  if (isRunningTool(tool)) return false
  for (const child of tool.subCalls) {
    if (!isSettledTool(child)) return false
  }
  return true
}

function isSettledMember(node: ChatNode): boolean {
  if (node.kind === 'tool-call') return isSettledTool(node.data.root)
  if (node.kind === 'assistant-step') return node.data.status !== 'running'
  return true
}

function isHorizontalWhitespace(code: number): boolean {
  return code === 9 || code === 32
}

/**
 * Scan backwards from `end` for the last paragraph separator matching
 * `/\r?\n[\t ]*\r?\n/`. Returns the `[sepStart, sepEnd)` offsets, or
 * `undefined` when no separator precedes `end`.
 */
function findLastParagraphSeparator(text: string, end: number): { readonly start: number; readonly end: number } | undefined {
  let pos = end - 1
  while (pos >= 0) {
    const lf2 = text.lastIndexOf('\n', pos)
    if (lf2 < 0) return undefined
    const secondStart = lf2 > 0 && text.charCodeAt(lf2 - 1) === 13 ? lf2 - 1 : lf2
    let scan = secondStart - 1
    while (scan >= 0 && isHorizontalWhitespace(text.charCodeAt(scan))) scan--
    if (scan >= 0 && text.charCodeAt(scan) === 10) {
      const firstStart = scan > 0 && text.charCodeAt(scan - 1) === 13 ? scan - 1 : scan
      return { start: firstStart, end: lf2 + 1 }
    }
    pos = lf2 - 1
  }
  return undefined
}

function liveReasoningDetail(nodes: readonly ChatNode[], fromIndex = 0): string {
  for (let nodeIndex = nodes.length - 1; nodeIndex >= fromIndex; nodeIndex--) {
    const node = nodes[nodeIndex]
    if (node?.kind !== 'assistant-step' || node.data.status !== 'running') continue
    for (let blockIndex = node.data.blocks.length - 1; blockIndex >= 0; blockIndex--) {
      const block = node.data.blocks[blockIndex]
      if (block?.kind !== 'reasoning') continue
      const text = reasoningText(block.text)
      let paragraphEnd = text.length
      for (;;) {
        const separator = findLastParagraphSeparator(text, paragraphEnd)
        const paragraphStart = separator === undefined ? 0 : separator.end
        const raw = text.slice(paragraphStart, paragraphEnd)
        if (raw !== '') {
          const detail = normalizeLiveToolDetail(raw.replaceAll('**', ''))
          if (detail !== '') return detail
        }
        if (separator === undefined) break
        paragraphEnd = separator.start
      }
    }
  }
  return ''
}

/**
 * One-line task detail from the argument view, read the same way while the
 * arguments stream and after dispatch: the first detail key present with text
 * so far or a closed value. Without one, the tool name stands in once no further
 * field can arrive; a field still to come is not named early.
 */
function liveToolDetail(name: string, args: ToolArgs): string {
  for (const key of LIVE_TOOL_DETAIL_KEYS) {
    if (!args.has(key)) continue
    const detail = key === 'questions'
      ? questionDetail(args.value(key))
      : argumentTextDetail(args, key) ?? normalizeLiveToolDetail(args.value(key))
    if (detail !== '') return detail
  }
  return args.closed() ? normalizeLiveToolDetail(name) : ''
}

/** Cached settled leading prefix used by {@link processActivityIncremental}. */
export interface ProcessActivityPrefix {
  readonly nodes: readonly ChatNode[]
  readonly counts: ReadonlyMap<ProcessActivity, number>
  readonly seen: ReadonlySet<string>
  readonly allContext: boolean
}

function summarizeCounts(counts: ReadonlyMap<ProcessActivity, number>, allContext: boolean, totalNodes: number): {
  readonly counts: ProcessActivitySummary['counts']
} {
  if (totalNodes > 0 && allContext) {
    const withContext = new Map(counts)
    withContext.set('context', totalNodes)
    return { counts: [...withContext].map(([kind, count]) => ({ kind, count })).sort((a, b) => b.count - a.count) }
  }
  return { counts: [...counts].map(([kind, count]) => ({ kind, count })).sort((a, b) => b.count - a.count) }
}

function visitToolBlock(
  tool: ToolCallBlock,
  counts: Map<ProcessActivity, number>,
  hasSeen: (callId: string) => boolean,
  markSeen: (callId: string) => void,
  runningState: {
    running: RunningProcessActivity | undefined
    runningDetail: string
    runningTime: number
    preparing: boolean | undefined
  },
): void {
  if (hasSeen(tool.callId)) return
  markSeen(tool.callId)
  const call = isRunningTool(tool) ? tool : tool.call
  if (call !== null) {
    const kind = activity(call.name)
    if (isRunningTool(tool) && tool.time >= runningState.runningTime) {
      runningState.running = kind
      runningState.preparing = tool.phase === 'preparing'
      runningState.runningDetail = liveToolDetail(tool.name, tool.args)
      runningState.runningTime = tool.time
    }
    counts.set(kind, (counts.get(kind) ?? 0) + 1)
  }
  for (const child of tool.subCalls) visitToolBlock(child, counts, hasSeen, markSeen, runningState)
}

/**
 * Compute process activity incrementally by reusing the leading settled prefix
 * when consecutive nodes match by reference. Returns the same summary as
 * {@link processActivity} along with the updated prefix cache.
 * @param nodes - process members, including recursive tools.
 * @param previous - settled prefix from a prior call for the same group.
 * @returns the activity summary and updated settled prefix.
 */
export function processActivityIncremental(
  nodes: readonly ChatNode[],
  previous?: ProcessActivityPrefix,
): { readonly summary: ProcessActivitySummary; readonly prefix: ProcessActivityPrefix } {
  let startIndex = 0
  if (previous !== undefined && previous.nodes.length > 0 && previous.nodes.length <= nodes.length) {
    let matches = true
    for (let index = 0; index < previous.nodes.length; index++) {
      if (nodes[index] !== previous.nodes[index]) {
        matches = false
        break
      }
    }
    if (matches) startIndex = previous.nodes.length
  }
  const reuse = startIndex > 0 && previous !== undefined
  const counts = reuse ? new Map(previous.counts) : new Map<ProcessActivity, number>()
  let prefixSeen: ReadonlySet<string> | undefined = reuse ? previous.seen : undefined
  let allContext = reuse ? previous.allContext : true
  let settledEnd = startIndex
  while (settledEnd < nodes.length && isSettledMember(nodes[settledEnd] as ChatNode)) settledEnd++

  const runningState = {
    running: undefined as RunningProcessActivity | undefined,
    runningDetail: '',
    runningTime: -Infinity,
    preparing: undefined as boolean | undefined,
  }

  let nextPrefix: ProcessActivityPrefix
  if (settledEnd > startIndex) {
    const newPrefixSeen = new Set(prefixSeen)
    const markPrefix = (callId: string): void => { newPrefixSeen.add(callId) }
    const hasPrefix = (callId: string): boolean => newPrefixSeen.has(callId)
    for (let index = startIndex; index < settledEnd; index++) {
      const node = nodes[index] as ChatNode
      if (node.kind !== 'context') allContext = false
      if (node.kind === 'tool-call') visitToolBlock(node.data.root, counts, hasPrefix, markPrefix, runningState)
    }
    prefixSeen = newPrefixSeen
    nextPrefix = {
      nodes: nodes.slice(0, settledEnd),
      counts: new Map(counts),
      seen: newPrefixSeen,
      allContext,
    }
  } else if (reuse) {
    nextPrefix = previous
  } else {
    nextPrefix = {
      nodes: [],
      counts: new Map(),
      seen: new Set(),
      allContext: true,
    }
  }

  const tailSeen = new Set<string>()
  const hasAny = (callId: string): boolean => prefixSeen?.has(callId) === true || tailSeen.has(callId)
  const markTail = (callId: string): void => { tailSeen.add(callId) }
  for (let index = settledEnd; index < nodes.length; index++) {
    const node = nodes[index] as ChatNode
    if (node.kind !== 'context') allContext = false
    if (node.kind === 'tool-call') visitToolBlock(node.data.root, counts, hasAny, markTail, runningState)
  }

  const runningDetail = runningState.running === undefined
    ? liveReasoningDetail(nodes, settledEnd)
    : runningState.runningDetail
  const summary: ProcessActivitySummary = {
    ...summarizeCounts(counts, allContext, nodes.length),
    running: runningState.running,
    runningDetail,
    ...runningState.preparing ? { preparing: true } : {},
  }
  return { summary, prefix: nextPrefix }
}

/**
 * Rank categories by distinct call count, breaking ties by first appearance.
 * A group whose members are all Context reports one `context` category counting those members; Context beside other members adds no count.
 * @param nodes - process members, including recursive tools.
 * @returns all ranked categories and the latest running tool category and bounded task detail.
 */
export function processActivity(nodes: readonly ChatNode[]): ProcessActivitySummary {
  return processActivityIncremental(nodes).summary
}
