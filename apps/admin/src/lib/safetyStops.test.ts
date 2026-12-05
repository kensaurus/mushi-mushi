/**
 * Health > Safety stops (ADR 0092): the status line names who paused what,
 * open stops beat a quiet page, the trend reads as sentences, and the
 * threshold inputs refuse what the server would refuse.
 */
import { describe, expect, it } from 'vitest'
import { checkThreshold, driftRows, driftSummary, earlyChanges, openStops, parseWidgetVersions, ringStatusLine, safetyStatusLine, scopeLabel, widgetStatusLine, type SafetyView, type SwitchState } from './safetyStops'

const off: SwitchState = { fix: false, dispatch: false, merge: false, llm: false, reason: null, updatedAt: null }
const stop = (over: Record<string, unknown> = {}) => ({ id: 's1', scope: 'project', cause: 'regressions', message: 'm', tripped_at: '2026-12-01T00:00:00Z', reset_at: null, reset_reason: null, ...over })

describe('safetyStatusLine', () => {
  it('is calm when nothing is paused', () => {
    expect(safetyStatusLine({ stops: [stop({ reset_at: '2026-12-01T01:00:00Z' })], switches: { platform: off, project: off } })).toEqual({
      tone: 'ok',
      text: 'Automatic work is running. Mushi stops it on its own if something goes wrong.',
    })
  })

  it('an open stop is danger and asks for a reset; two say how many', () => {
    expect(safetyStatusLine({ stops: [stop()], switches: { platform: off, project: off } }).text).toBe('Mushi stopped automatic work. Check why, then reset it.')
    expect(safetyStatusLine({ stops: [stop(), stop({ id: 's2' })], switches: { platform: off, project: off } })).toMatchObject({ tone: 'danger', text: '2 safety stops are on. Check why, then reset them.' })
  })

  it('the platform switch wins over everything, a project switch is a warning', () => {
    expect(safetyStatusLine({ stops: [stop()], switches: { platform: { ...off, llm: true }, project: off } }).text).toBe('The Mushi operator paused AI calls for every app.')
    expect(safetyStatusLine({ stops: [], switches: { platform: off, project: { ...off, merge: true, dispatch: true } } })).toEqual({ tone: 'warn', text: 'You paused new fixes, merges for this app.' })
  })
})

describe('stops and scopes', () => {
  it('lists only open stops and names what each pauses', () => {
    expect(openStops({ stops: [stop(), stop({ id: 'x', reset_at: '2026-12-01T00:00:00Z' })] }).map((s) => s.id)).toEqual(['s1'])
    expect(['project', 'cloud', 'lane:abc', 'other'].map(scopeLabel)).toEqual(['Fixes, merges and local lanes', 'Cloud fixes', 'One local lane', 'Automatic work'])
  })
})

describe('behaviour trend', () => {
  const w = (o: Record<string, number | null> = {}) => ({ reviews: 20, acceptance: 0.8, hold: 0.1, merged: 10, reverted: 1, revert_rate: 0.1, cost_usd: 2, cost_per_fix: 0.2, runs: 12, failed: 1, longest_streak: 1, ...o })
  it('reads the flagged measures back as one sentence', () => {
    const drift = { day: '2026-12-01', recent: w({ acceptance: 0.33 }), baseline: w(), signals: [{ id: 'acceptance_drop' }] } as SafetyView['drift']
    const rows = driftRows(drift)
    expect(rows[0]).toEqual({ id: 'acceptance_drop', label: 'Fixes the AI reviewer approved', now: '33%', before: '80%', worse: true })
    expect(rows.filter((r) => r.worse)).toHaveLength(1)
    expect(driftSummary(drift)).toBe('Worse than usual: fixes the AI reviewer approved.')
  })

  it('says so when there is no trend or no change', () => {
    expect(driftSummary(null)).toBe('No trend yet. It fills in after a day of fixes.')
    expect(driftSummary({ day: 'd', recent: w({ acceptance: null }), baseline: w(), signals: [] } as SafetyView['drift'])).toBe('No sustained change in the last 7 days.')
    expect(driftRows({ day: 'd', recent: w({ acceptance: null, cost_per_fix: null }), baseline: w(), signals: [] } as SafetyView['drift']).map((r) => r.now).slice(0, 4)).toEqual(['no data', '10%', '10%', 'no data'])
  })
})

describe('checkThreshold', () => {
  const bounds = { regressionsMax: { min: 2, max: 100, integer: true }, spendMultiplier: { min: 1.5, max: 50, integer: false }, monthlyAlertUsd: { min: 1, max: 1000000, integer: false, nullable: true } }
  it('keeps to the server bounds', () => {
    expect(checkThreshold('regressionsMax', '1', bounds)).toEqual({ ok: false, message: 'Use a whole number from 2 to 100.' })
    expect(checkThreshold('regressionsMax', '4.5', bounds).ok).toBe(false)
    expect(checkThreshold('spendMultiplier', '2.5', bounds)).toEqual({ ok: true, value: 2.5 })
    expect(checkThreshold('regressionsMax', '', bounds).ok).toBe(false)
  })
  it('an empty alert turns the alert off; unknown keys are refused', () => {
    expect(checkThreshold('monthlyAlertUsd', ' ', bounds)).toEqual({ ok: true, value: null })
    expect(checkThreshold('nope', '3', bounds).ok).toBe(false)
  })
})

describe('widget switch (ADR 0122)', () => {
  const on = { paused: false, versions: null, reason: null, updatedAt: null }
  it('says who turned the widget off and for which versions', () => {
    expect(widgetStatusLine(null)).toBeNull()
    expect(widgetStatusLine({ platform: on, project: on })).toEqual({ tone: 'ok', text: 'The widget is on.' })
    expect(widgetStatusLine({ platform: on, project: { ...on, paused: true, versions: ['1.42.0'] } })).toEqual({ tone: 'warn', text: "The widget is off on this app's sites (SDK 1.42.0)." })
    expect(widgetStatusLine({ platform: { ...on, paused: true }, project: on })?.tone).toBe('danger')
  })

  it('reads typed versions the way the server does; empty means every version', () => {
    expect(parseWidgetVersions('')).toEqual({ ok: true, versions: null })
    expect(parseWidgetVersions('1.42.0, 1.42.1-next.2 1.42.0')).toEqual({ ok: true, versions: ['1.42.0', '1.42.1-next.2'] })
    expect(parseWidgetVersions('latest')).toEqual({ ok: false, message: '"latest" is not a version like 1.42.0.' })
    expect(parseWidgetVersions('1x42x0')).toMatchObject({ ok: false })
  })
})

describe('release ring (ADR 0122)', () => {
  const flag = (stage: 'off' | 'ring0' | 'everyone') => ({ name: 'f', description: 'd', stage, codeStage: stage, removeBy: '2026-12-31', override: null })
  it('lists only the changes in early access', () => {
    expect(earlyChanges({ value: 1, flags: [flag('ring0'), flag('everyone'), flag('off')] })).toHaveLength(1)
    expect(earlyChanges(null)).toEqual([])
  })
  it('says which ring the app is in and how many changes are early', () => {
    expect(ringStatusLine(null)).toBeNull()
    expect(ringStatusLine({ value: 0, flags: [flag('ring0')] })).toBe('This app gets Mushi changes first. 1 Mushi change is in early access.')
    expect(ringStatusLine({ value: 1, flags: [] })).toBe('This app gets Mushi changes with everyone else. No Mushi change is in early access right now.')
  })
})
