import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  CRASH_GUIDE,
  FIRST_RUN_NAME_PROJECT,
  HOME_ALL_CLEAR,
  NOT_FOUND_GUIDE,
  editorConnectGuide,
  firstDiagnosisGuide,
  loginGuide,
  setupGuide,
  type GuideLine,
} from './fieldGuide'

/** The longest line a phone shows on one or two lines beside the figure. */
const GUIDE_LINE_MAX = 90
type EditorConnectState = Parameters<typeof editorConnectGuide>[0]
import type { FirstDiagnosisState } from './firstDiagnosis'
import type { LoginFormMode } from './loginSubmit'

const DIAGNOSIS: FirstDiagnosisState['phase'][] = [
  'idle',
  'sending',
  'queued',
  'classifying',
  'diagnosed',
  'quota_exhausted',
  'classifier_failed',
  'offline',
  'timed_out',
  'send_failed',
]

/** A minimal state per phase; the guide only reads `phase`. */
function stateFor(phase: FirstDiagnosisState['phase']): FirstDiagnosisState {
  return { phase } as FirstDiagnosisState
}

const LOGIN_MODES: LoginFormMode[] = ['login', 'magic', 'signup', 'forgot']
const EDITOR_STATES: EditorConnectState[] = [
  'no_project',
  'endpoint_mismatch',
  'report_only_keys',
  'no_mcp_key',
  'never_connected',
  'quiet',
  'healthy',
]

function everyLine(): Array<[string, GuideLine]> {
  return [
    ...LOGIN_MODES.flatMap((m) => [
      [`login:${m}`, loginGuide(m, 'console')] as [string, GuideLine],
      [`login:${m}:tester`, loginGuide(m, 'tester')] as [string, GuideLine],
    ]),
    ['first-run', FIRST_RUN_NAME_PROJECT],
    ...DIAGNOSIS.map((p) => [`diagnosis:${p}`, firstDiagnosisGuide(stateFor(p))] as [string, GuideLine]),
    ['set-up:new', setupGuide({ hasProject: false })],
    ['set-up', setupGuide({ hasProject: true })],
    ['home-all-clear', HOME_ALL_CLEAR],
    ...EDITOR_STATES.map((s) => [`editor:${s}`, editorConnectGuide(s)] as [string, GuideLine]),
    ['editor:app-not-checked-in', editorConnectGuide('report_only_keys', { appCheckedIn: false })],
    ['editor:app-silent', editorConnectGuide('healthy', { appCheckedIn: true, appSilent: true })],
    ['not-found', NOT_FOUND_GUIDE],
    ['crash', CRASH_GUIDE],
  ]
}

// 2026-11-24: "Bug reports are coming in" showed to a new app whose SDK never checked in.
describe('editorConnectGuide', () => {
  it('points at the report button until the app checks in', () => {
    expect(editorConnectGuide('report_only_keys', { appCheckedIn: false }).line).toMatch(/report button/)
    expect(editorConnectGuide('report_only_keys', { appCheckedIn: true }).line).toMatch(/Bug reports are coming in/)
    expect(editorConnectGuide('no_project', { appCheckedIn: false }).line).toMatch(/Pick or create an app/)
    // A connected editor does not hide an app that went quiet; an editor problem still comes first.
    expect(editorConnectGuide('healthy', { appCheckedIn: true, appSilent: true }).line).toMatch(/gone quiet/)
    expect(editorConnectGuide('never_connected', { appCheckedIn: true, appSilent: true }).line).toMatch(/hasn't called in/)
  })
})

describe('field guide lines', () => {
  it.each(everyLine())('%s fits a phone (≤ 90 characters)', (_id, g) => {
    expect(g.line.length).toBeLessThanOrEqual(GUIDE_LINE_MAX)
    expect(g.line.trim()).toBe(g.line)
    expect(g.line.length).toBeGreaterThan(10)
  })

  it.each(everyLine())('%s stays calm and plain', (_id, g) => {
    // A calm naturalist: no exclamation marks, no hype words (docs/marketing/VOICE.md).
    expect(g.line).not.toMatch(/!/)
    expect(g.line).not.toMatch(/\b(empower|seamless|unlock|elevate|leverage|revolutioni[sz]e|magic(al)?ly|awesome|oops)\b/i)
    // The product is "Mushi Mushi", never a bare "Mushi" (owner, 2026-10-29).
    expect(g.line).not.toMatch(/\bMushi\b(?! Mushi)/)
    // Never blame the developer.
    expect(g.line).not.toMatch(/\byour (fault|mistake)\b/i)
  })

  it.each(everyLine())('%s uses a pose that ships as an asset', (_id, g) => {
    const dir = join(__dirname, '../assets/mascot')
    expect(existsSync(join(dir, `mascot-${g.pose}.webp`))).toBe(true)
    expect(existsSync(join(dir, `mascot-${g.pose}-sm.webp`))).toBe(true)
  })

  it('shows the found pose only once the diagnosis is ready', () => {
    for (const phase of DIAGNOSIS) {
      const pose = firstDiagnosisGuide(stateFor(phase)).pose
      if (phase === 'diagnosed') expect(pose).toBe('found')
      else expect(pose).not.toBe('found')
    }
  })

  it('greets a person with no app and points at the open step after that', () => {
    expect(setupGuide({ hasProject: false }).line).toMatch(/Start with the first/)
    expect(setupGuide({ hasProject: true }).line).toMatch(/open step/)
  })

  it('looks closely (magnify) while the report is moving through the pipeline', () => {
    for (const phase of ['sending', 'queued', 'classifying'] as const) {
      expect(firstDiagnosisGuide(stateFor(phase)).pose).toBe('magnify')
    }
  })
})
