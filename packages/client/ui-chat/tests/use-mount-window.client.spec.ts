// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import type { NodeKey, RenderEntry } from '@deepseek-ai/dsh-client-ui-conversation/client'
import { brandString } from '@deepseek-ai/dsh-brand'
import { RowHeightCache, sliceWindow, useMountWindow } from '../src/client/chat/use-mount-window.ts'

describe('useMountWindow', () => {
  it('opens an 80-row tail window and widens the head by 40 rows', () => {
    const { result } = renderHook(() => useMountWindow(500))
    expect(result.current.window).toEqual({ start: 420, end: 500 })

    act(() => { result.current.widenHead() })
    expect(result.current.window).toEqual({ start: 380, end: 500 })
  })

  it('stops widening at the first row', () => {
    const { result } = renderHook(() => useMountWindow(100))
    expect(result.current.window).toEqual({ start: 20, end: 100 })

    act(() => { result.current.widenHead() })
    expect(result.current.window).toEqual({ start: 0, end: 100 })

    act(() => { result.current.widenHead() })
    expect(result.current.window).toEqual({ start: 0, end: 100 })
  })

  it('keeps the mounted rows when history prepends above the head', () => {
    const { result, rerender } = renderHook(
      ({ total, shift }: { total: number; shift: number }) => useMountWindow(total, shift),
      { initialProps: { total: 500, shift: 0 } },
    )
    expect(result.current.window).toEqual({ start: 420, end: 500 })

    rerender({ total: 540, shift: 40 })
    expect(result.current.window).toEqual({ start: 460, end: 540 })
  })

  it('extends the tail when rows append without a prepend', () => {
    const { result, rerender } = renderHook(
      ({ total }: { total: number }) => useMountWindow(total),
      { initialProps: { total: 100 } },
    )
    expect(result.current.window).toEqual({ start: 20, end: 100 })

    rerender({ total: 103 })
    expect(result.current.window).toEqual({ start: 20, end: 103 })
  })

  it('widens to reach a row outside the window and keeps the existing range', () => {
    const { result } = renderHook(() => useMountWindow(500))
    expect(result.current.window).toEqual({ start: 420, end: 500 })

    act(() => { result.current.ensureMounted(100) })
    expect(result.current.window).toEqual({ start: 60, end: 500 })
  })

  it('leaves the window untouched when the target row is already mounted', () => {
    const { result } = renderHook(() => useMountWindow(500))
    const before = result.current.window

    act(() => { result.current.ensureMounted(450) })
    expect(result.current.window).toBe(before)
  })

  it('trims head rows back to the tail minimum only after exceeding the live trim threshold', () => {
    const { result, rerender } = renderHook(
      ({ total }: { total: number }) => useMountWindow(total),
      { initialProps: { total: 100 } },
    )
    expect(result.current.window).toEqual({ start: 20, end: 100 })

    // Below threshold (<= 160): trimHead is a no-op.
    rerender({ total: 180 })
    const before = result.current.window
    expect(before).toEqual({ start: 20, end: 180 })
    act(() => { result.current.trimHead() })
    expect(result.current.window).toBe(before)

    // Above threshold (> 160): trimHead advances start to end - 80.
    rerender({ total: 181 })
    expect(result.current.window).toEqual({ start: 20, end: 181 })
    act(() => { result.current.trimHead() })
    expect(result.current.window).toEqual({ start: 101, end: 181 })
  })
})

describe('sliceWindow', () => {
  const key = (entry: { key: string }): string => entry.key
  const entries: readonly RenderEntry[] = Array.from(
    { length: 10 },
    (_, index): RenderEntry => ({ kind: 'node', key: brandString<NodeKey>(`k${index}`) }),
  )

  it('returns the mounted rows with their absolute start and the unmounted head keys', () => {
    const sliced = sliceWindow(entries, { start: 4, end: 7 }, key)
    expect(sliced.rows.map(entry => entry.key)).toEqual(['k4', 'k5', 'k6'])
    expect(sliced.start).toBe(4)
    expect(sliced.headKeys).toEqual(['k0', 'k1', 'k2', 'k3'])
  })

  it('clamps a window past the entry count', () => {
    const sliced = sliceWindow(entries, { start: 8, end: 20 }, key)
    expect(sliced.rows.map(entry => entry.key)).toEqual(['k8', 'k9'])
    expect(sliced.headKeys).toHaveLength(8)
  })
})

describe('RowHeightCache', () => {
  it('sums recorded heights and falls back to the default for unmeasured rows', () => {
    const cache = new RowHeightCache()
    cache.record('a', 200)
    expect(cache.total(['a', 'b'])).toBe(200 + 140)
  })

  it('ignores non-positive measurements', () => {
    const cache = new RowHeightCache()
    cache.record('a', 0)
    cache.record('b', -5)
    expect(cache.total(['a', 'b'])).toBe(140 + 140)
    expect(cache.has('a')).toBe(false)
    expect(cache.has('b')).toBe(false)
  })

  it('reports whether a positive height is cached', () => {
    const cache = new RowHeightCache()
    expect(cache.has('a')).toBe(false)
    cache.record('a', 180)
    expect(cache.has('a')).toBe(true)
    expect(cache.has('b')).toBe(false)
  })
})
