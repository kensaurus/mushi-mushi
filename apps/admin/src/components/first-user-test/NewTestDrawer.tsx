/**
 * FILE: apps/admin/src/components/first-user-test/NewTestDrawer.tsx
 * PURPOSE: Start a first-time user test: who visits, where they start, what they came to do, and what the
 *          test may do. The start page and the goal come from the app itself (its last test, its live-site
 *          watch or site audit address); test accounts are offered only where the app turned them on and
 *          the caller may grant them (ADR 0073). The server decides both.
 */

import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  DEFAULT_FRESH_EYES_GOAL,
  freshEyesGoalForMode,
  goalNeedsAccount,
  isStartUrl,
  PRE_SIGNUP_FRESH_EYES_GOAL,
  runnerMessage,
  runNowBlocker,
  type FreshEyesListData,
  type FreshEyesRunMode,
} from '../../lib/freshEyes'
import { LINK_ACCENT } from '../../lib/chipTone'
import { apiFetch } from '../../lib/supabase'
import { Drawer } from '../Drawer'
import { PersonaPicker } from '../personas/PersonaPicker'
import { Btn, Input, SegmentedControl } from '../ui'
import { HelpNote } from '../ui/HelpNote'
import { ComputerLine } from './ComputerLine'

const MODE_WORDS: Record<FreshEyesRunMode, string> = {
  look: 'The visitor reads and clicks but never sends a form, and stops at the sign-up page. No bug is filed.',
  file: 'The visitor stops at the sign-up page. Errors, dead ends and steps that need a terminal or an inbox become bugs.',
  account: 'Each visitor signs up with a test account made for this test. It is deleted after a day.',
}

export function NewTestDrawer({ projectId, data, askedPersonaId, onStarted, onClose }: {
  projectId: string
  data: FreshEyesListData
  /** `?persona=<id>`: "Test with this person" on Test people. */
  askedPersonaId: string | null
  /** The new test, and the AI budget it holds. */
  onStarted: (runId: string | null, reservedUsd: number | null) => void
  onClose: () => void
}) {
  const defaults = data.defaults
  const personas = data.personas ?? []
  const asked = personas.find((p) => p.id === askedPersonaId) ?? null
  const [personaId, setPersonaId] = useState<string | null>(asked?.id ?? null)
  const persona = personas.find((p) => p.id === personaId) ?? null
  const [url, setUrl] = useState(defaults?.url ?? '')
  const [goal, setGoal] = useState(() => freshEyesGoalForMode('look', asked?.goal ?? defaults?.goal ?? ''))
  // A goal the person typed is theirs; until then, picking a persona fills in what it came to do.
  const [goalTouched, setGoalTouched] = useState(false)
  const [userPicked, setUserPicked] = useState(false)
  const [mode, setMode] = useState<FreshEyesRunMode>('look')
  const [successText, setSuccessText] = useState('')
  const [sessions, setSessions] = useState(String(defaults?.sessions ?? 3))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // The first paint can be an older cached list without a persona just added on Personas: pick the
  // asked-for one when the fresh list brings it, unless the person already chose.
  useEffect(() => {
    if (!asked || userPicked || personaId === asked.id) return
    setPersonaId(asked.id)
    if (!goalTouched) setGoal(freshEyesGoalForMode(mode, asked.goal ?? defaults?.goal ?? ''))
  }, [asked, userPicked, personaId, goalTouched, defaults?.goal, mode])

  const computer = runnerMessage(data.runner)
  const urlOk = isStartUrl(url)
  // A goal that needs an account cannot be reached by a mode that stops at the sign-up page.
  const goalMismatch = mode !== 'account' && goalNeedsAccount(goal)
  const blocker = runNowBlocker({ runnerCanRun: computer.canRun, runnerSetup: computer.setup, url, goal, mode })
  const accounts = data.testAccounts ?? null

  const pickPersona = (id: string | null) => {
    setUserPicked(true)
    setPersonaId(id)
    if (!goalTouched) setGoal(freshEyesGoalForMode(mode, personas.find((p) => p.id === id)?.goal ?? defaults?.goal ?? ''))
  }
  const pickMode = (next: FreshEyesRunMode) => {
    setMode(next)
    if (!goalTouched) setGoal(freshEyesGoalForMode(next, persona?.goal ?? defaults?.goal ?? ''))
  }

  const runNow = async () => {
    setBusy(true)
    setError(null)
    const res = await apiFetch<{ runId: string; reservedUsd?: number | null }>(`/v1/admin/projects/${projectId}/fresh-eyes`, {
      method: 'POST',
      body: JSON.stringify({
        url: url.trim(),
        goal: goal.trim(),
        sessions: Number(sessions),
        successText: successText.trim() || null,
        dryRun: mode === 'look',
        withAccount: mode === 'account',
        ...(persona ? { personaId: persona.id } : {}),
      }),
    })
    setBusy(false)
    if (!res.ok) {
      setError(res.error?.message ?? 'The test was not started. Try again in a minute.')
      return
    }
    onStarted(res.data?.runId ?? null, typeof res.data?.reservedUsd === 'number' ? res.data.reservedUsd : null)
  }

  const modes: Array<{ id: FreshEyesRunMode; label: string }> = [
    { id: 'look', label: 'Look around, file nothing' },
    { id: 'file', label: 'File what stops them' },
    ...(data.canUseTestAccount ? [{ id: 'account' as const, label: 'Sign up with test accounts' }] : []),
  ]

  return (
    <Drawer padded open onClose={onClose} title="New first visit test" width="md">
      <form
        className="flex flex-col gap-5 text-sm"
        data-testid="fresh-eyes-run-now"
        onSubmit={(e) => {
          e.preventDefault()
          if (!blocker && !busy) void runNow()
        }}
      >
        {computer.canRun ? null : <ComputerLine runner={data.runner} />}
        <PersonaPicker personas={personas} value={persona?.id ?? null} onChange={pickPersona} />
        <Input
          label="Start page"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder="https://your-app.com"
          error={url && !urlOk ? 'Use a web address that starts with https://' : undefined}
        />
        <Input
          label="What a new visitor came to do"
          value={goal}
          onChange={(e) => {
            setGoalTouched(true)
            setGoal(e.target.value)
          }}
          placeholder={DEFAULT_FRESH_EYES_GOAL}
          maxLength={300}
        />
        <div className="flex flex-col gap-1.5">
          <Input
            label="Done when the page shows (optional)"
            value={successText}
            onChange={(e) => setSuccessText(e.target.value)}
            placeholder="e.g. Your dashboard"
            maxLength={120}
          />
          <HelpNote label="What these words are for">Without words to look for, the test shows where visitors got stuck but cannot time how long it took to get there.</HelpNote>
        </div>
        <div className="flex flex-col gap-1.5">
          <span className="text-fg-secondary">Visitors</span>
          <SegmentedControl
            size="sm"
            ariaLabel="Visitors"
            value={sessions}
            // "1 / 2 / 3" were 18 px targets, under WCAG 2.5.8's 24 px (axe, audit 2026-11-21).
            options={['1', '2', '3'].map((n) => ({ id: n, label: n === '1' ? '1 visitor' : `${n} visitors` }))}
            onChange={setSessions}
            className="self-start"
          />
          <p className="text-fg-secondary">With 2 or more, an opinion such as “confusing” counts only when two visitors agree.</p>
        </div>
        <div className="flex flex-col gap-1.5">
          <span className="text-fg-secondary">What the test may do</span>
          <SegmentedControl<FreshEyesRunMode> size="sm" wrap ariaLabel="What the test may do" value={mode} options={modes} onChange={pickMode} className="self-start" />
          <p className="text-fg-secondary">{MODE_WORDS[mode]}{mode === 'account' && accounts?.mode === 'hook' ? " Your app's test-account hook makes it." : ''}</p>
          {!data.canUseTestAccount && accounts?.unavailable ? (
            <p className="text-fg-secondary" data-testid="fresh-eyes-accounts-unavailable">
              {accounts.unavailable}
              {accounts.mode === 'off' ? <> <Link className={LINK_ACCENT} to="/personas">Open Test people</Link></> : null}
            </p>
          ) : null}
        </div>
        <div className="flex flex-col items-start gap-2">
          <Btn kind="run" variant="primary" type="submit" disabled={blocker !== null || busy} loading={busy} data-testid="fresh-eyes-run-button">
            Run now
          </Btn>
          {blocker ? (
            <p className="text-fg-secondary" role="status" data-testid="fresh-eyes-run-blocker">{blocker}</p>
          ) : (
            <p className="text-fg-secondary">{computer.text}</p>
          )}
          {goalMismatch && computer.canRun ? (
            <Btn
              kind="save"
              size="sm"
              variant="ghost"
              onClick={() => {
                setGoalTouched(true)
                setGoal(PRE_SIGNUP_FRESH_EYES_GOAL)
              }}
            >
              Use a signed-out goal
            </Btn>
          ) : null}
          {error ? <p role="alert" className="text-danger">{error}</p> : null}
        </div>
      </form>
    </Drawer>
  )
}
