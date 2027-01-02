/**
 * What the check rows of the Design system page may claim: a check that never ran, could not finish, is old
 * or read only part of the code is never a pass.
 */

import { describe, expect, it } from 'vitest'
import type { ContrastPairResult, DesignPlaneResponse, DevianceRun, RecipeIssue } from '../../lib/recipeTypes'
import { contrastState, driftState, readProblem, staleDays, tokenFilesState } from './designStates'

const NOW = Date.parse('2026-12-20T12:00:00Z')
const run = (o: Partial<DevianceRun>): DevianceRun => ({ runId: 'r', status: 'pass', score: 0, scannedFiles: 4, scannedLines: 90, matchedFiles: 4, truncated: false, commitSha: null, startedAt: '2026-12-20T09:59:00Z', completedAt: '2026-12-20T10:00:00Z', breakdown: [], counts: {}, storedFindings: 0, error: null, ...o })

describe('driftState', () => {
  it('is OK only for a fresh, finished, complete scan that passed', () => {
    expect(driftState(run({}), false, NOW)).toEqual({ state: 'ok', words: 'Nothing found' })
    expect(driftState(null, false, NOW).state).toBe('not_checked')
    expect(driftState(run({ status: 'error', score: null }), false, NOW).state).toBe('not_checked')
    expect(driftState(run({ score: null }), false, NOW)).toEqual({ state: 'not_checked', words: 'Not scored' })
    expect(driftState(run({ truncated: true }), false, NOW)).toEqual({ state: 'not_checked', words: 'Nothing found in the part that was read' })
    expect(driftState(run({ completedAt: '2026-12-08T10:00:00Z' }), false, NOW)).toEqual({ state: 'not_checked', words: 'The last check was 12 days ago' })
  })

  it('needs the person when the scan warned or failed, and says a scan is running', () => {
    expect(driftState(run({ status: 'warn', score: 0, counts: { off_token_color: 1 }, storedFindings: 1 }), false, NOW)).toEqual({ state: 'needs_you', words: '1 place off your design' })
    expect(driftState(run({ status: 'fail', score: 80, truncated: true }), false, NOW).state).toBe('blocks')
    expect(driftState(run({ status: 'fail', score: 80 }), true, NOW).state).toBe('running')
  })

  it('counts a result as old after a week', () => {
    expect(staleDays(run({ completedAt: '2026-12-13T10:00:00Z' }), NOW)).toBeNull()
    expect(staleDays(run({ completedAt: '2026-12-12T10:00:00Z' }), NOW)).toBe(8)
    expect(staleDays(null, NOW)).toBeNull()
  })
})

describe('tokenFilesState', () => {
  const issue = (severity: RecipeIssue['severity']): RecipeIssue => ({ severity, code: 'c', message: 'm' })
  const of = (issues: RecipeIssue[], o: Partial<DesignPlaneResponse> = {}) => tokenFilesState({ state: 'ok', issues, snapshot: { id: 's' } as DesignPlaneResponse['snapshot'], ...o })
  it('counts the problems and leaves format notes a pass', () => {
    expect(of([issue('info'), issue('info')])).toEqual({ state: 'ok', words: '2 format notes' })
    expect(of([issue('info'), issue('warn')])).toEqual({ state: 'needs_you', words: '1 to fix' })
    expect(of([issue('error')]).state).toBe('blocks')
    expect(of([]).words).toBe('Nothing to fix')
  })
  it('is no pass when the files cannot be read', () => {
    expect(of([], { state: 'not_connected' }).state).toBe('not_checked')
    expect(of([], { snapshot: null }).state).toBe('not_checked')
  })
  it('gives the server reason without the button this page does not have', () => {
    expect(readProblem({ state: 'not_connected', reason: 'Not set up. Connect a GitHub repo in Settings. Press Refresh to try again.' })).toBe('Not set up. Connect a GitHub repo in Settings.')
    expect(readProblem({ state: 'drift', reason: 'x' })).toBeNull()
  })
})

describe('contrastState', () => {
  const pair = (pass: boolean | null, ratio: number | null = 3): ContrastPairResult => ({ fg: 'a', bg: 'b', fgHex: null, bgHex: null, ratio, min: 4.5, pass, use: null, problem: null })
  it('names the lowest failing pair, and never passes one that was not judged', () => {
    expect(contrastState([pair(true, 9), pair(false, 3.4), pair(false, 2.1)])).toEqual({ state: 'needs_you', words: '2 of 3 too low, lowest 2.10:1' })
    expect(contrastState([pair(true, 9), pair(null, null)])).toEqual({ state: 'not_checked', words: '1 of 2 could not be judged' })
    expect(contrastState([pair(true, 9)])).toEqual({ state: 'ok', words: 'All 1 pass' })
    expect(contrastState([]).state).toBe('not_checked')
  })
})
