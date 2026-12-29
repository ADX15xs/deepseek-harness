import { describe, expect, it } from 'vitest'
import { deepFreeze } from '../src/index.ts'

describe('deepFreeze', () => {
  it('freezes nested objects, arrays, and cyclic graphs and is idempotent on repeat calls', () => {
    const leaf = { count: 1 }
    const items = [leaf, { nested: [2, 3] }]
    const graph: { items: typeof items; self?: unknown } = { items }
    graph.self = graph

    expect(deepFreeze(graph)).toBe(graph)
    expect(Object.isFrozen(graph)).toBe(true)
    expect(Object.isFrozen(items)).toBe(true)
    expect(Object.isFrozen(leaf)).toBe(true)
    expect(Object.isFrozen(items[1])).toBe(true)
    expect(Object.isFrozen((items[1] as { nested: number[] }).nested)).toBe(true)

    expect(deepFreeze(graph)).toBe(graph)
    expect(deepFreeze(leaf)).toBe(leaf)
  })

  it('leaves AbortSignal mutable and freezes mutable siblings on subsequent calls', () => {
    const controller = new AbortController()
    const payload = { signal: controller.signal, detail: { ok: true } }
    deepFreeze(payload)

    expect(Object.isFrozen(payload)).toBe(true)
    expect(Object.isFrozen(payload.detail)).toBe(true)
    expect(Object.isFrozen(controller.signal)).toBe(false)
    controller.abort(new Error('cancelled'))
    expect(controller.signal.aborted).toBe(true)

    deepFreeze(payload)
    expect(Object.isFrozen(controller.signal)).toBe(false)
  })
})
