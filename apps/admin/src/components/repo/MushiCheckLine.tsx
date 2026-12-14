/**
 * FILE: apps/admin/src/components/repo/MushiCheckLine.tsx
 * PURPOSE: One open pull request's "Mushi check" (ADR 0116) on Fixes → Pull
 *          requests: the word (OK, Needs you, Not checked, Running),
 *          the one sentence that says why, every problem by file and line
 *          behind "Show the problems", and the next step: Check again, Check
 *          this pull request now (open before the check was on), or Override
 *          with a reason (owners and admins; the server refuses others in
 *          words). The row is the target of GitHub's "Details" link.
 */

import { useState } from 'react'
import { Badge, Btn, Input } from '../ui'
import {
  isMushiCheckNote,
  mushiCheckState,
  overrideMushiCheck,
  recheckMushiCheck,
  runMushiCheck,
  type MushiCheckMode,
  type MushiCheckView,
} from '../../lib/mushiCheck'

interface Props {
  projectId: string
  repo: string
  number: number
  check: MushiCheckView | undefined
  mode: MushiCheckMode | null
  onChanged: () => void
}

export function MushiCheckLine({ projectId, repo, number, check, mode, onChanged }: Props) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [overriding, setOverriding] = useState(false)
  const [reason, setReason] = useState('')
  const [showHits, setShowHits] = useState(false)

  if (!check && (mode === null || mode === 'off')) return null

  const act = async (run: () => Promise<{ ok: boolean; error?: { message?: string } | null }>) => {
    setBusy(true)
    setError(null)
    const res = await run()
    setBusy(false)
    if (!res.ok) {
      setError(res.error?.message ?? 'Mushi Mushi could not do that. Try again in a minute.')
      return false
    }
    onChanged()
    return true
  }

  if (!check) {
    return (
      <div className="flex flex-wrap items-center gap-2 text-2xs" data-testid="mushi-check-none">
        <Badge tone="neutral">Mushi check: Not checked</Badge>
        <span className="text-fg-muted">This pull request was open before Mushi check was on.</span>
        <Btn kind="run" glyph="refresh" size="sm" variant="ghost" loading={busy} onClick={() => void act(() => runMushiCheck(projectId, repo, number))} data-testid="mushi-check-run">
          Check this pull request now
        </Btn>
        {error && <span role="alert" className="text-danger">{error}</span>}
      </div>
    )
  }

  const s = mushiCheckState(check, mode)
  // A Note (a rule still being measured) lists its findings apart, under its own word: never a hold.
  const hits = check.checks.filter((c) => !isMushiCheckNote(c)).flatMap((c) => c.hits ?? [])
  const noteHits = check.checks.filter(isMushiCheckNote).flatMap((c) => c.hits ?? [])
  const facts = check.checks.flatMap((c) => c.facts ?? [])
  const shown = hits.length + facts.length + noteHits.length
  const canOverride = !check.override && !check.stale && check.outcome !== 'pass' && s.word !== 'OK'
  return (
    <div id={`mushi-check-${check.id}`} className="flex flex-col gap-1 text-2xs" data-testid="mushi-check">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone={s.tone}>Mushi check: {s.word}</Badge>
        <span className="min-w-0 flex-1 text-fg-secondary wrap-break-word" data-testid="mushi-check-line">{s.line}</span>
        {shown > 0 && (
          <Btn kind="open" glyph="down" size="sm" variant="link" aria-expanded={showHits} onClick={() => setShowHits((v) => !v)}>
            {hits.length + facts.length === 0
              ? showHits ? 'Hide the notes' : `Show the notes (${noteHits.length})`
              : showHits ? 'Hide the problems' : `Show the problems (${shown})`}
          </Btn>
        )}
        <Btn kind="run" size="sm" variant="ghost" loading={busy && !overriding} disabled={busy} onClick={() => void act(() => (check.stale ? runMushiCheck(projectId, repo, number) : recheckMushiCheck(check.id)))} data-testid="mushi-check-again">
          Check again
        </Btn>
        {canOverride && !overriding && (
          <Btn kind="send" size="sm" variant="ghost" disabled={busy} onClick={() => { setOverriding(true); setError(null) }} data-testid="mushi-check-override">
            Override…
          </Btn>
        )}
      </div>
      {showHits && facts.length > 0 && (
        <table className="w-full text-left text-fg-secondary" data-testid="mushi-check-facts">
          <caption className="text-left font-medium text-fg">Facts this change rewrites: check each before it ships</caption>
          <thead>
            <tr><th className="pr-2 font-medium">Where</th><th className="pr-2 font-medium">Before</th><th className="font-medium">After</th></tr>
          </thead>
          <tbody className="divide-y divide-rule-subtle">
            {facts.slice(0, 30).map((f, i) => (
              <tr key={`${f.file}:${f.line}:${i}`}>
                <td className="pr-2 align-top"><code className="text-fg">{f.file}:{f.line}</code></td>
                <td className="pr-2 align-top wrap-break-word">{f.before}</td>
                <td className="align-top wrap-break-word text-fg">{f.after}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {showHits && hits.length > 0 && (
        <ul className="list-disc space-y-0.5 pl-4 text-fg-secondary" data-testid="mushi-check-hits">
          {hits.slice(0, 40).map((h, i) => (
            <li key={`${h.file}:${h.line}:${i}`}>
              <code className="text-fg">{h.file}:{h.line}</code> {h.message}
            </li>
          ))}
        </ul>
      )}
      {showHits && noteHits.length > 0 && (
        <div className="text-fg-secondary" data-testid="mushi-check-notes">
          <p>
            <Badge tone="neutral">Note</Badge> Shown and counted, never a hold, while these rules are measured.
          </p>
          <ul className="list-disc space-y-0.5 pl-4">
            {noteHits.slice(0, 40).map((h, i) => (
              <li key={`${h.file}:${h.line}:${i}`}>
                <code className="text-fg">{h.file}:{h.line}</code> {h.message}
              </li>
            ))}
          </ul>
        </div>
      )}
      {check.postError && (
        <p className="text-warn" data-testid="mushi-check-post-error">
          Not on GitHub yet: Mushi Mushi can't post this check there. Accept the new permission on GitHub so Mushi Mushi can post checks{' '}
          (<a className="underline" href="https://github.com/settings/installations" target="_blank" rel="noreferrer">GitHub, Applications, Mushi Mushi</a>), then press Check again.
        </p>
      )}
      {overriding && (
        <div className="flex flex-wrap items-end gap-2" data-testid="mushi-check-override-form">
          <div className="min-w-0 flex-1">
            <Input
              label={`Why may commit ${check.headSha.slice(0, 7)} merge anyway? (kept in the audit log and shown on GitHub)`}
              value={reason}
              maxLength={500}
              onChange={(e) => setReason(e.target.value)}
              placeholder="I looked at the screens myself"
            />
          </div>
          <Btn kind="send"
            size="sm"
            loading={busy}
            disabled={busy || reason.trim().length < 3}
            onClick={() => void act(() => overrideMushiCheck(check.id, reason.trim())).then((ok) => { if (ok) { setOverriding(false); setReason('') } })}
            data-testid="mushi-check-override-save"
          >
            Let this commit through
          </Btn>
          <Btn kind="quiet" size="sm" variant="ghost" disabled={busy} onClick={() => { setOverriding(false); setReason('') }}>
            Cancel
          </Btn>
        </div>
      )}
      {error && <p role="alert" className="text-danger" data-testid="mushi-check-error">{error}</p>}
    </div>
  )
}
