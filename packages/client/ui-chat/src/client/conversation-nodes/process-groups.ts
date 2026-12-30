/** Chat-owned segmentation and incremental summaries over materialized Node inputs. */
import { brandString } from '@deepseek-ai/dsh-brand'
import type {
  ConversationGroupDefinition, ConversationGroupInput, GroupKey, GroupSnapshot,
  GroupUpdate, NodeKey, NodeReference, RenderEntry,
} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { ChatConversationViewNode, ChatNode } from '../contract/chat-nodes.ts'
import type { ProcessActivitySummary, ProcessGroupData } from '../contract/process-groups.ts'
import { hasAssistantReplyContent } from '../contract/assistant-content.ts'
import { isVisibleChatNode } from '../contract/chat-visibility.ts'
import { isAtOrOutside } from '../contract/group-tree.ts'
import { processActivityIncremental, type ProcessActivityPrefix } from './process-activity.ts'

type ProcessInput = ConversationGroupInput<ChatConversationViewNode>

const EMPTY_KEYS: readonly NodeKey[] = []

function turnOf(node: ChatNode): number | undefined {
  const location = node.location
  return location.kind === 'turn' || location.kind === 'step' ? location.turn.turn : undefined
}

function reasoning(node: ChatNode): boolean {
  return node.kind === 'assistant-step'
    && node.data.blocks.some(block => block.kind === 'reasoning' && block.text.trim() !== '')
}

function reply(node: ChatNode): boolean {
  return node.kind === 'assistant-step' && hasAssistantReplyContent(node.data.blocks)
}

function sameSummary(left: ProcessActivitySummary, right: ProcessActivitySummary): boolean {
  return left.running === right.running && left.runningDetail === right.runningDetail
    && left.preparing === right.preparing
    && left.counts.length === right.counts.length && left.counts.every((value, index) =>
    value.kind === right.counts[index]?.kind && value.count === right.counts[index].count)
}

function sameMembers(left: readonly NodeReference[], right: readonly NodeReference[]): boolean {
  return left.length === right.length && left.every((value, index) =>
    value.key === right[index]?.key && value.groupPart === right[index].groupPart)
}

function structureChanged(previous: ChatNode | undefined, current: ChatNode): boolean {
  if (!isVisibleChatNode(current) && (previous === undefined || !isVisibleChatNode(previous))) return false
  return previous === undefined || previous.kind !== current.kind
    || turnOf(previous) !== turnOf(current)
    || isVisibleChatNode(previous) !== isVisibleChatNode(current)
    || previous.groupTree !== current.groupTree
    || reasoning(previous) !== reasoning(current) || reply(previous) !== reply(current)
}

function readNode(input: ProcessInput, key: NodeKey): ChatNode {
  const node = input.readNode(key) as ChatNode | undefined
  if (node === undefined) throw new Error(`Chat grouping input is missing Node ${key}`)
  return node
}

/** One group's members and cached summary, refreshed together when its content changes. */
class ProcessGroup {
  private nodes: readonly ChatNode[] = []
  private activityPrefix: ProcessActivityPrefix | undefined
  snapshot: GroupSnapshot<ProcessGroupData>

  constructor(
    readonly key: GroupKey,
    readonly turn: number,
    readonly members: readonly NodeReference[],
    initialPrefix?: ProcessActivityPrefix,
  ) {
    this.activityPrefix = initialPrefix
    this.snapshot = { key, members, data: { turn, closed: false, summary: { counts: [], running: undefined, runningDetail: '' } } }
  }

  settledPrefix(): ProcessActivityPrefix | undefined {
    return this.activityPrefix
  }

  refresh(input: ProcessInput, closed: boolean): void {
    const nodes = this.members.map(member => readNode(input, member.key))
    const unchanged = nodes.length === this.nodes.length && nodes.every((node, index) => node === this.nodes[index])
    const previous = this.snapshot.data
    let activity = previous.summary
    if (!unchanged || previous.closed !== closed) {
      const next = processActivityIncremental(nodes, this.activityPrefix)
      activity = next.summary
      this.activityPrefix = next.prefix
    }
    const summary = closed ? { counts: activity.counts, running: undefined, runningDetail: '' } : activity
    this.nodes = nodes
    if (previous.closed !== closed || !sameSummary(previous.summary, summary)) {
      this.snapshot = {
        key: this.key, members: this.members,
        data: { turn: this.turn, closed, summary },
      }
    }
  }
}

/** One Turn's grouping result and member lookup; summaries stay with their groups. */
class TurnGroups {
  private groups = new Map<GroupKey, ProcessGroup>()
  private membership = new Map<NodeKey, GroupKey>()
  private roots = new Map<NodeKey, readonly RenderEntry[]>()
  private pendingTail: NodeReference[] = []
  private tailKey: NodeKey | undefined

  constructor(readonly turn: number) {}

  references(key: NodeKey): readonly RenderEntry[] {
    return this.roots.get(key) ?? []
  }

  snapshots(): GroupSnapshot<ProcessGroupData>[] {
    return [...this.groups.values()].map(group => group.snapshot)
  }

  refresh(input: ProcessInput, changed: ReadonlySet<NodeKey>): GroupSnapshot<ProcessGroupData>[] {
    const dirty = new Set<GroupKey>()
    for (const node of changed) {
      const group = this.membership.get(node)
      if (group !== undefined) dirty.add(group)
    }
    const ended = input.timeline.turns.get(this.turn)?.status === 'closed'
    if (ended) {
      for (const group of this.groups.values()) {
        if (!group.snapshot.data.closed) dirty.add(group.key)
      }
    }
    const upserts: GroupSnapshot<ProcessGroupData>[] = []
    for (const key of dirty) {
      const group = this.groups.get(key) as ProcessGroup
      const previous = group.snapshot
      group.refresh(input, previous.data.closed || ended)
      if (group.snapshot !== previous) upserts.push(group.snapshot)
    }
    return upserts
  }

  rebuild(input: ProcessInput, added: ReadonlySet<NodeKey>): { upserts: GroupSnapshot<ProcessGroupData>[]; removes: GroupKey[] } {
    const roots = new Map<NodeKey, readonly RenderEntry[]>()
    const groups = new Map<GroupKey, ProcessGroup>()
    const membership = new Map<NodeKey, GroupKey>()
    const upserts = this.walk(input, added, roots, groups, membership, input.readTurn(this.turn))
    const removes = [...this.groups.keys()].filter(key => !groups.has(key))
    this.groups = groups
    this.membership = membership
    this.roots = roots
    return { upserts, removes }
  }

  /**
   * Extend the Turn's grouping from keys appended after the last grouped key.
   * @param input - projected Node changes with position readers.
   * @param keys - keys appended after the Turn's previously grouped keys.
   * @param added - keys that became visible in this batch.
   * @returns group upserts produced by the appended keys, or undefined when the
   * previous grouping cannot continue; the caller then rebuilds the Turn.
   */
  appendKeys(
    input: ProcessInput, keys: readonly NodeKey[], appended: readonly NodeKey[],
    added: ReadonlySet<NodeKey>,
  ): GroupSnapshot<ProcessGroupData>[] | undefined {
    if (appended.length === 0) return undefined
    const start = keys.length - appended.length
    if (this.tailKey !== undefined) {
      const position = readPosition(input, this.tailKey)
      if (position.next !== keys[start]) return undefined
      // A first-grouped Turn without a tail key still owns the earlier keys.
    } else if (start > 0) return undefined
    return this.walk(input, added, this.roots, this.groups, this.membership, keys, start)
  }

  /**
   * Segment one contiguous key run into groups, writing roots, membership, and
   * group identity in place. A run ending with an unclosed member run keeps it
   * as the Turn's pending tail so a later append extends the same group.
   */
  private walk(
    input: ProcessInput, added: ReadonlySet<NodeKey>,
    roots: Map<NodeKey, readonly RenderEntry[]>, groups: Map<GroupKey, ProcessGroup>,
    membership: Map<NodeKey, GroupKey>, keys: readonly NodeKey[], start = 0,
  ): GroupSnapshot<ProcessGroupData>[] {
    let pending: NodeReference[] = start > 0 ? [...this.pendingTail] : []
    const upserts: GroupSnapshot<ProcessGroupData>[] = []
    // Re-emitting an extended tail group replaces that group's entry; an
    // assistant-step head keeps its group entry beside its own response row.
    const emit = (key: NodeKey, entry: RenderEntry): void => {
      const installed = roots.get(key)
      if (installed === undefined || installed.length === 0) {
        roots.set(key, [entry])
        return
      }
      const part = 'groupPart' in entry ? entry.groupPart ?? null : null
      const next = installed.filter(item =>
        item.kind !== entry.kind || item.key !== entry.key
        || ('groupPart' in item ? item.groupPart ?? null : null) !== part)
      roots.set(key, [...next, entry])
    }
    const flush = (closed: boolean): readonly NodeReference[] | undefined => {
      const first = pending[0]
      if (first === undefined) return undefined
      const retained = this.extendedGroup(pending, added)
      const key = retained?.key ?? brandString<GroupKey>(JSON.stringify(['process', first.key, first.groupPart ?? null]))
      const previous = this.groups.get(key)
      const before = previous?.snapshot
      const exactMembers = previous !== undefined && sameMembers(previous.members, pending)
      let prefixLength = 0
      if (!exactMembers && previous !== undefined && previous.members.length < pending.length) {
        let matches = true
        for (let index = 0; index < previous.members.length; index++) {
          const prevMember = previous.members[index] as NodeReference
          const nextMember = pending[index] as NodeReference
          if (prevMember.key !== nextMember.key || prevMember.groupPart !== nextMember.groupPart) {
            matches = false
            break
          }
        }
        if (matches) prefixLength = previous.members.length
      }
      const group = exactMembers
        ? previous
        : new ProcessGroup(key, this.turn, pending, prefixLength > 0 ? previous?.settledPrefix() : undefined)
      group.refresh(input, closed || input.timeline.turns.get(this.turn)?.status === 'closed')
      groups.set(group.key, group)
      emit(first.key, { kind: 'group', key: group.key })
      const memberStart = start > 0 && membership === this.membership && prefixLength > 0 ? prefixLength : 0
      for (let index = memberStart; index < pending.length; index++) {
        membership.set((pending[index] as NodeReference).key, group.key)
      }
      if (group.snapshot !== before) upserts.push(group.snapshot)
      const flushed = pending
      pending = []
      return flushed
    }
    let previous: NodeKey | undefined
    let followed = false
    for (let index = start; index < keys.length; index++) {
      const key = keys[index] as NodeKey
      const position = readPosition(input, key)
      if (previous !== undefined && position.previous !== previous) flush(true)
      previous = key
      followed = position.next !== undefined
      const node = readNode(input, key)
      if (isAtOrOutside(node, 'process')) {
        flush(true)
        emit(key, { kind: 'node', key })
      } else if (node.kind === 'assistant-step') {
        // One Node, two rows: reasoning joins the step run, a reply stands outside it.
        if (reasoning(node)) pending.push({ kind: 'node', key, groupPart: 'reasoning' })
        if (reply(node)) {
          flush(true)
          emit(key, { kind: 'node', key, groupPart: 'response' })
        }
      } else pending.push({ kind: 'node', key })
    }
    const final = flush(followed)
    // An unclosed final run stays reachable so a later append extends its group.
    this.pendingTail = followed || final === undefined ? [] : [...final]
    this.tailKey = keys[keys.length - 1]
    return upserts
  }

  private extendedGroup(members: readonly NodeReference[], added: ReadonlySet<NodeKey>): ProcessGroup | undefined {
    // Reuse identity only while the complete old group remains between newly visible members.
    const offset = members.findIndex(member => !added.has(member.key))
    const first = members[offset]
    if (first === undefined) return undefined
    const key = this.membership.get(first.key)
    const previous = key === undefined ? undefined : this.groups.get(key)
    if (previous === undefined || offset + previous.members.length > members.length) return undefined
    for (let index = 0; index < previous.members.length; index++) {
      const before = previous.members[index] as NodeReference
      const after = members[offset + index] as NodeReference
      if (before.key !== after.key || before.groupPart !== after.groupPart) return undefined
    }
    for (let index = offset + previous.members.length; index < members.length; index++) {
      if (!added.has((members[index] as NodeReference).key)) return undefined
    }
    return previous
  }
}

function readPosition(input: ProcessInput, key: NodeKey) {
  const position = input.readPosition(key)
  if (position === undefined) throw new Error(`Chat grouping order is missing position for Node ${key}`)
  return position
}

/** Session-local Turn results; ordinary updates never read other Turns' Node contents. */
export class ProcessState {
  private turns = new Map<number, TurnGroups>()
  private order: readonly NodeKey[] = []
  private pending: GroupUpdate<ProcessGroupData> | null = null
  /** Entry references matching the current root order; valid until the order reorders or a Turn rebuilds. */
  private entriesCache: readonly RenderEntry[] | undefined

  /**
   * Consume one synchronous Builder input without retaining its readers.
   * @param input - projected Node changes, indexed positions, and Turn lifecycle.
   */
  accept(input: ProcessInput): void {
    if (input.kind === 'replace') {
      const previousKeys = new Set(this.order)
      const added = new Set(input.order.filter(key => !previousKeys.has(key)))
      const turns = new Map<number, TurnGroups>()
      for (const key of input.order) {
        const turn = readPosition(input, key).turn
        if (turn === undefined || turns.has(turn)) continue
        const groups = this.turns.get(turn) ?? new TurnGroups(turn)
        groups.rebuild(input, added)
        turns.set(turn, groups)
      }
      this.turns = turns
      this.order = input.order
      this.entriesCache = this.rootEntries(input)
      this.pending = {
        entries: this.entriesCache,
        groups: { kind: 'replace', snapshots: [...turns.values()].flatMap(turn => turn.snapshots()) },
      }
      return
    }

    const regroup = new Set(input.changedTurnOrders)
    const added = new Set<NodeKey>()
    const changed = new Map<number, Set<NodeKey>>()
    const touch = (turn: number): Set<NodeKey> => {
      let keys = changed.get(turn)
      if (keys === undefined) {
        keys = new Set()
        changed.set(turn, keys)
      }
      return keys
    }
    for (const change of input.changes) {
      const before = change.previous as ChatNode | undefined
      const after = change.current as ChatNode
      const turn = turnOf(after)
      if (before === undefined || !isVisibleChatNode(before)) added.add(after.key as NodeKey)
      if (structureChanged(before, after)) {
        const previousTurn = before === undefined ? undefined : turnOf(before)
        if (previousTurn !== undefined) regroup.add(previousTurn)
        if (turn !== undefined) regroup.add(turn)
      }
      if (turn !== undefined) touch(turn).add(after.key as NodeKey)
    }
    for (const turn of input.changedTurns) touch(turn)

    const upserts: GroupSnapshot<ProcessGroupData>[] = []
    const removes: GroupKey[] = []
    const appendedKeys = input.appendedKeys === undefined ? EMPTY_KEYS : input.appendedKeys
    const byTurn = new Map<number, NodeKey[]>()
    for (const key of appendedKeys) {
      const turn = readPosition(input, key).turn
      if (turn === undefined) continue
      const keys = byTurn.get(turn)
      if (keys === undefined) byTurn.set(turn, [key])
      else keys.push(key)
    }
    let rebuilt = false
    for (const turn of regroup) {
      const groups = this.turns.get(turn) ?? new TurnGroups(turn)
      const keys = input.readTurn(turn)
      const tailKeys = byTurn.get(turn)
      const appended = tailKeys !== undefined && tailKeys.length > 0
        ? groups.appendKeys(input, keys, tailKeys, added)
        : undefined
      if (appended === undefined) rebuilt = true
      const update = appended !== undefined
        ? { upserts: appended, removes: [] as GroupKey[] }
        : groups.rebuild(input, added)
      upserts.push(...update.upserts)
      removes.push(...update.removes)
      if (keys.length === 0) this.turns.delete(turn)
      else this.turns.set(turn, groups)
    }
    for (const [turn, keys] of changed) {
      if (!regroup.has(turn)) upserts.push(...this.turns.get(turn)?.refresh(input, keys) ?? [])
    }
    // Vouched pure append: every regrouped Turn continued its grouping from the
    // keys already installed, so the cached root references stay valid and only
    // the appended keys contribute entries. A Turn whose grouping could not
    // continue sets `rebuilt`, which still re-derives the root from the order.
    const pureAppend = appendedKeys.length > 0 && !rebuilt
    const reordered = pureAppend ? false : input.order !== this.order || regroup.size > 0
    this.order = input.order
    const installed = new Set(upserts.map(group => group.key))
    const refreshed = rebuilt || reordered
    let entries: readonly RenderEntry[] | undefined
    let appendedEntries: readonly RenderEntry[] | undefined
    if (!refreshed && appendedKeys.length > 0 && this.entriesCache !== undefined) {
      // Pure append: extend the cached root by each appended key's references.
      appendedEntries = appendedKeys.flatMap((key): readonly RenderEntry[] => {
        const turn = readPosition(input, key).turn
        if (turn === undefined) return [{ kind: 'node', key }]
        return this.turns.get(turn)?.references(key) ?? []
      })
      // An appended key that joins an existing group contributes no entry, so the
      // cached root itself stays the answer and its identity survives the append.
      entries = appendedEntries.length === 0 ? this.entriesCache : [...this.entriesCache, ...appendedEntries]
    } else if (refreshed || appendedKeys.length > 0) {
      entries = this.rootEntries(input)
    }
    // The cache is what the store holds, so it advances only together with a
    // published root; an unpublished cache would extend a root the store never
    // received. A root that keeps its identity needs no publication.
    const rootChanged = entries !== undefined && entries !== this.entriesCache
    if (rootChanged) this.entriesCache = entries
    this.pending = reordered || rootChanged || upserts.length > 0 || removes.length > 0
      ? {
        ...entries !== undefined
          // The store only extends from a vouched pure append; other paths replace.
          ? appendedEntries !== undefined ? { entries, appendedEntries } : { entries }
          : {},
        groups: { kind: 'apply', upserts, removes: removes.filter(key => !installed.has(key)) },
      }
      : null
  }

  private rootEntries(input: ProcessInput): RenderEntry[] {
    return input.order.flatMap<RenderEntry>((key) => {
      const turn = readPosition(input, key).turn
      if (turn === undefined) return [{ kind: 'node', key }]
      const groups = this.turns.get(turn)
      if (groups === undefined) throw new Error(`Chat grouping order is missing Turn ${turn}`)
      return groups.references(key)
    })
  }

  /**
   * Read pending output without advancing State.
   * @returns the repeatable update for the last input batch.
   */
  output(): GroupUpdate<ProcessGroupData> | null { return this.pending }
}

/** Chat's registered business grouping; presentation modes never enter its State. */
export const processGroupDefinition: ConversationGroupDefinition<ChatConversationViewNode, ProcessState, ProcessGroupData>
  & { readonly target: 'chat' } = {
    kind: 'process-groups', target: 'chat',
    create: () => new ProcessState(),
    update: (context, input) => { context.state.accept(input); return context.state },
    buildGroups: context => context.state.output(),
  }
