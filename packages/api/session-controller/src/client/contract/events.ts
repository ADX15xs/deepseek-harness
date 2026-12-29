/** Observable contiguous Session event window consumed by domain assemblers. */
import { notifySubscribers, type ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { LlmAttemptId, StreamChunk } from '@deepseek-ai/dsh-llm/types'
import type { SessionEvent } from '@deepseek-ai/dsh-session/types'

/** Client-only live chunk presentation; `seq` orders the transient row between durable Session seqs. */
export interface AssistantLiveChunkEvent {
  readonly type: 'assistant/live-chunk'
  readonly seq: number
  readonly time: number
  readonly data: {
    readonly attemptId: LlmAttemptId
    readonly turn: number
    readonly step: number
    readonly chunk: StreamChunk
  }
}

/** Current durable Session event or one client-only live chunk presentation. */
export type SessionEventLike = SessionEvent | AssistantLiveChunkEvent

/** Client history entry retaining its coarse transport discriminator. */
export type SessionEventLikeEntry =
  | { readonly type: 'event'; readonly event: SessionEvent }
  | { readonly type: 'transient'; readonly event: AssistantLiveChunkEvent }

/** Scalar live entry accepted by append-only Client paths. */
export type SessionLiveEventEntry = Extract<SessionEventLikeEntry, { readonly type: 'event' }>
/** Durable Assistant event that atomically supersedes one attempt's transient rows. */
export interface SessionAssistantSettlementEntry {
  readonly type: 'event'
  readonly event: SessionEvent<'assistant/message'> | SessionEvent<'assistant/attempt'>
}
/** Client-only Assistant frame admitted outside durable cursor algebra. */
export type SessionTransientEventEntry = Extract<SessionEventLikeEntry, { readonly type: 'transient' }>

const APPEND_LEAF_CAPACITY = 64

interface EventWindowLeaf {
  readonly entries: readonly SessionEventLikeEntry[]
  readonly hasTransients: boolean | undefined
  readonly sealed: boolean
}

interface EventWindowRope {
  readonly leaves: readonly EventWindowLeaf[]
  readonly length: number
}

function makeSealedLeaf(entries: readonly SessionEventLikeEntry[]): EventWindowLeaf {
  return { entries, hasTransients: undefined, sealed: true }
}

function ropeFromEntries(entries: readonly SessionEventLikeEntry[]): EventWindowRope {
  return entries.length === 0
    ? { leaves: [], length: 0 }
    : { leaves: [makeSealedLeaf(entries)], length: entries.length }
}

function materialize(window: EventWindowRope): readonly SessionEventLikeEntry[] {
  if (window.leaves.length === 0) return []
  if (window.leaves.length === 1) return (window.leaves[0] as EventWindowLeaf).entries
  const entries = new Array<SessionEventLikeEntry>(window.length)
  let index = 0
  for (const leaf of window.leaves) {
    for (const entry of leaf.entries) {
      entries[index] = entry
      index += 1
    }
  }
  return entries
}

function lastEntry(window: EventWindowRope): SessionEventLikeEntry | undefined {
  for (let i = window.leaves.length - 1; i >= 0; i -= 1) {
    const entries = (window.leaves[i] as EventWindowLeaf).entries
    if (entries.length > 0) return entries[entries.length - 1]
  }
  return undefined
}

function appendToRope(window: EventWindowRope, entry: SessionEventLikeEntry): EventWindowRope {
  const lastIndex = window.leaves.length - 1
  if (lastIndex >= 0) {
    const tail = window.leaves[lastIndex] as EventWindowLeaf
    if (!tail.sealed && tail.entries.length < APPEND_LEAF_CAPACITY) {
      const nextLeaves = window.leaves.slice()
      nextLeaves[lastIndex] = {
        entries: [...tail.entries, entry],
        hasTransients: tail.hasTransients === undefined ? undefined : tail.hasTransients || entry.type === 'transient',
        sealed: false,
      }
      return { leaves: nextLeaves, length: window.length + 1 }
    }
  }
  return {
    leaves: [...window.leaves, { entries: [entry], hasTransients: entry.type === 'transient', sealed: false }],
    length: window.length + 1,
  }
}

function windowSnapshot(
  node: EventWindowRope,
  hasMore: boolean,
  revision: number,
  change: SessionEventChange,
): SessionEventWindow {
  let entries: readonly SessionEventLikeEntry[] | undefined
  return {
    get entries() {
      entries ??= materialize(node)
      return entries
    },
    hasMore,
    revision,
    change,
  }
}

/** Exact delta that produced the latest event-window revision. */
export type SessionEventChange =
  | { readonly kind: 'replace'; readonly entries: readonly SessionEventLikeEntry[] }
  | { readonly kind: 'prepend'; readonly entries: readonly SessionEventLikeEntry[] }
  | { readonly kind: 'append'; readonly entries: readonly SessionEventLikeEntry[] }
  | {
    readonly kind: 'settle-assistant'
    readonly attemptId: LlmAttemptId
    readonly entry?: SessionAssistantSettlementEntry
  }

/** Current contiguous event window and its latest synchronous delta. */
export interface SessionEventWindow {
  readonly entries: readonly SessionEventLikeEntry[]
  readonly hasMore: boolean
  readonly revision: number
  readonly change: SessionEventChange
}

/** Conversation-facing event source exposed by one Session binding. */
export type SessionEventSource = ObservableSnapshot<SessionEventWindow>

/** Session-owned event feed; every accepted window mutation publishes synchronously. */
export class MutableSessionEventSource implements SessionEventSource {
  private readonly listeners = new Set<() => void>()
  private window: EventWindowRope = ropeFromEntries([])
  private snapshot: SessionEventWindow = windowSnapshot(
    this.window,
    false,
    0,
    { kind: 'replace', entries: [] },
  )

  /** @returns the cached event-window snapshot. */
  getSnapshot(): SessionEventWindow { return this.snapshot }

  /**
   * Subscribe to synchronous window publication.
   * @param listener - invalidation callback.
   * @returns unsubscribe function.
   */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /**
   * Replace the complete contiguous window.
   * @param entries - complete window.
   * @param hasMore - whether older history remains.
   */
  replace(entries: readonly SessionEventLikeEntry[], hasMore: boolean): void {
    this.window = ropeFromEntries(entries)
    this.publish(hasMore, { kind: 'replace', entries })
  }

  /**
   * Prepend one older contiguous page.
   * @param entries - newly loaded older entries.
   * @param hasMore - whether still older history remains.
   */
  prepend(entries: readonly SessionEventLikeEntry[], hasMore: boolean): void {
    if (entries.length > 0) {
      this.window = {
        leaves: [makeSealedLeaf(entries), ...this.window.leaves],
        length: this.window.length + entries.length,
      }
    }
    this.publish(hasMore, { kind: 'prepend', entries })
  }

  /**
   * Append one contiguous live entry.
   * @param entry - live tail entry.
   */
  append(entry: SessionEventLikeEntry): void {
    this.window = appendToRope(this.window, entry)
    this.publish(this.snapshot.hasMore, {
      kind: 'append',
      entries: [entry],
    })
  }

  /**
   * Replace one attempt's transient rows with its committed durable settlement.
   * @param attemptId - process-local attempt whose live rows are now redundant.
   * @param entry - durable settlement committed for that attempt.
   */
  settleAssistant(attemptId: LlmAttemptId, entry?: SessionAssistantSettlementEntry): void {
    const nextLeaves: EventWindowLeaf[] = []
    let nextLength = 0
    for (const leaf of this.window.leaves) {
      if (leaf.hasTransients === false) {
        nextLeaves.push(leaf)
        nextLength += leaf.entries.length
        continue
      }
      let remainingTransients = false
      const filtered: SessionEventLikeEntry[] = []
      for (const candidate of leaf.entries) {
        if (candidate.type === 'transient') {
          if (candidate.event.data.attemptId === attemptId) continue
          remainingTransients = true
        }
        filtered.push(candidate)
      }
      if (filtered.length > 0) {
        nextLeaves.push(
          filtered.length === leaf.entries.length
            ? { entries: leaf.entries, hasTransients: remainingTransients, sealed: leaf.sealed }
            : { entries: filtered, hasTransients: remainingTransients, sealed: true },
        )
        nextLength += filtered.length
      }
    }
    let nextWindow: EventWindowRope = { leaves: nextLeaves, length: nextLength }
    if (entry !== undefined) {
      const tail = lastEntry(nextWindow)
      if (tail === undefined || tail.event.seq <= entry.event.seq) {
        nextWindow = appendToRope(nextWindow, entry)
      } else {
        const entries = materialize(nextWindow).slice()
        const index = entries.findIndex(candidate => candidate.event.seq > entry.event.seq)
        if (index < 0) entries.push(entry)
        else entries.splice(index, 0, entry)
        nextWindow = ropeFromEntries(entries)
      }
    }
    this.window = nextWindow
    this.publish(this.snapshot.hasMore, {
      kind: 'settle-assistant',
      attemptId,
      ...(entry === undefined ? {} : { entry }),
    })
  }

  private publish(
    hasMore: boolean,
    change: SessionEventChange,
  ): void {
    this.snapshot = windowSnapshot(this.window, hasMore, this.snapshot.revision + 1, change)
    notifySubscribers(this.listeners, '[session-controller] event feed')
  }
}
