/**
 * FILE: apps/admin/src/lib/uxRuns.test.ts
 * PURPOSE: Pure helpers of the UX runs page: kept-edit counting and the
 *          folded "What the agent did" list.
 */

import { describe, expect, it } from 'vitest'
import { foldSteps, keepPictureLinks, problemLines, sortSurfaces, uxKeptEdits, uxMeasured, uxQuietWords, uxRunSentence, uxShownCounts, uxShownRun, type UxPictureLinks, type UxRunDetail, type UxSurfaceRow } from './uxRuns'

describe('uxKeptEdits', () => {
  it('counts every kept attempt, so a screen improved in three steps counts three', () => {
    expect(uxKeptEdits([{ outcome: 'accepted' }, { outcome: 'no_change' }, { outcome: 'accepted' }, { outcome: 'rejected' }])).toBe(2)
    expect(uxKeptEdits([])).toBe(0)
  })
})

describe('foldSteps', () => {
  it('folds repeated searches and commands into one line', () => {
    const steps = ['[read] app/page.tsx', '[find] a search', '[find] a search', '[find] a search', '[edit] app/page.tsx', '[edit] app/page.tsx', '[run] a command'].join('\n')
    expect(foldSteps(steps)).toEqual(['[read] app/page.tsx', '[find] 3 searches', '[edit] app/page.tsx (×2)', '[run] a command'])
  })
})

const screen = (over: Partial<UxSurfaceRow>): UxSurfaceRow => ({
  id: 's', surface_key: 'k', kind: 'page', path: '/', label: 'Home', status: 'accepted', note: null, penalty_before: null, penalty_after: null,
  probe_before: null, probe_after: null, judge: null, report_id: null, thumb_before_url: null, thumb_after_url: null, thumb_diff_url: null, ...over,
})
const clean = { axe: [], overflowX: false, smallTargets: 0, consoleErrors: 0, cls: 0 }

describe('a run that is over', () => {
  const now = Date.parse('2026-12-30T10:00:00Z')
  it('is not "running" once it stops checking in, and its open screens are not finished', () => {
    const dead = { status: 'running' as const, updated_at: '2026-12-18T09:00:00Z' }
    expect(uxShownRun(dead, now)).toBe('quiet')
    expect(uxShownRun({ ...dead, updated_at: '2026-12-30T09:59:30Z' }, now)).toBe('running')
    const counts = { accepted: 1, iterating: 1, baseline: 1, pending: 2 }
    expect(uxShownCounts(counts, 'quiet')).toEqual({ accepted: 1, unfinished: 4 })
    expect(uxShownCounts(counts, 'running')).toEqual(counts)
    expect(uxRunSentence({ status: 'stopped', counts: uxShownCounts(counts, 'stopped') })).toBe('1 of 5 screens improved. 4 not finished.')
    // Only a run that ended well can say there was nothing to do.
    expect(uxRunSentence({ status: 'quiet', counts: {} })).toBe('The run stopped before any screen.')
    expect(uxRunSentence({ status: 'done', counts: {} })).toBe('The run had no screen to work on.')
  })

  it('says how long it has been quiet in words a person uses', () => {
    expect([10, 119, 300, 17_280].map(uxQuietWords)).toEqual(['10 min', '119 min', '5 hours', '12 days'])
  })
})

describe('sortSurfaces', () => {
  it('keeps one order whatever order the rows come in: by page, the page before its dialogs', () => {
    const rows = [screen({ id: 'c', path: '/b', surface_key: 'c' }), screen({ id: 'b', path: '/a', kind: 'dialog', label: 'Add', surface_key: 'b' }), screen({ id: 'a', path: '/a', label: 'Words', surface_key: 'a' }), screen({ id: 'd', path: '/z', status: 'regressed', surface_key: 'd' })]
    expect(sortSurfaces(rows).map((s) => s.id)).toEqual(['d', 'a', 'b', 'c'])
    expect(sortSurfaces([...rows].reverse()).map((s) => s.id)).toEqual(['d', 'a', 'b', 'c'])
  })
})

describe('uxMeasured', () => {
  it('tells "nothing wrong" from "not measured" and from a score without its reasons', () => {
    expect(uxMeasured(screen({})).state).toBe('none')
    expect(uxMeasured(screen({ probe_before: clean, penalty_before: 0 })).state).toBe('clean')
    expect(uxMeasured(screen({ probe_before: clean, penalty_before: 10 }))).toMatchObject({ state: 'unlisted', score: 10 })
    // After a kept change, its own measurement counts.
    expect(uxMeasured(screen({ probe_before: clean, penalty_before: 10, probe_after: clean, penalty_after: 0 })).state).toBe('clean')
    expect(uxMeasured(screen({ probe_before: { ...clean, layout: 2 }, penalty_before: 6 }))).toMatchObject({ state: 'problems', lines: ['2 part(s) overlap or run out of their box'] })
  })
})

describe('keepPictureLinks', () => {
  const url = (name: string, token: string) => `https://s.test/ux/p/r/home/${name}.png?token=${token}`
  const read = (token: string): UxRunDetail => ({
    run: {} as UxRunDetail['run'],
    surfaces: [screen({ thumb_before_url: url('before-desktop', token), thumb_urls: { 'before-desktop': url('before-desktop', token), 'after-desktop': url('after-desktop', token) } })],
    iterations: [{ id: 'i', surface_id: 's', n: 1, agent: 'a', model: null, duration_ms: null, outcome: 'accepted', reason: null, commit_sha: null, thumb_urls: { 'after-mobile': url('iter1-after-mobile', token) } }],
  })
  it('keeps the link of a picture already shown, takes a new one before it runs out, and never holds a picture that can change', () => {
    const links: UxPictureLinks = new Map()
    keepPictureLinks(links, read('one'), 0)
    const soon = keepPictureLinks(links, read('two'), 30_000)
    expect(soon.surfaces[0]!.thumb_before_url).toContain('token=one')
    expect(soon.surfaces[0]!.thumb_urls!['before-desktop']).toContain('token=one')
    expect(soon.iterations[0]!.thumb_urls!['after-mobile']).toContain('token=one')
    // Older tools wrote a later kept version under the same name.
    expect(soon.surfaces[0]!.thumb_urls!['after-desktop']).toContain('token=two')
    expect(keepPictureLinks(links, read('three'), 55 * 60_000).surfaces[0]!.thumb_before_url).toContain('token=three')
  })
})

// Owner 2026-11-18: vitals read as graded badges. The layout-shift line names
// CLS with its number so the screen renders it as one (components/reports/VitalText).
describe('problemLines', () => {
  it('names layout shift as a CLS value', () => {
    const lines = problemLines({ axe: [], overflowX: false, smallTargets: 0, consoleErrors: 0, cls: 0.31 })
    expect(lines).toEqual(['Layout shift: CLS 0.31'])
  })
})
