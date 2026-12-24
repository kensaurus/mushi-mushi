/**
 * FILE: apps/admin/src/components/content-quality/IssuePane.tsx
 * PURPOSE: The content check in hand: what the piece is, why it is here, what the source app and its users
 *          say, and what to do with it: ask the app for a better version, resolve it, dismiss it, reopen it.
 */

import { useState, type ReactNode } from 'react'
import { LINK_ACCENT } from '../../lib/chipTone'
import {
  canRegenerate,
  contentLanguage,
  contentPlace,
  contentReasonWords,
  contentState,
  contentTitle,
  contentTypeWords,
  isRegenerating,
  regenerationScores,
  regenerationUnanswered,
  type ContentIssue,
} from '../../lib/contentIssues'
import { langfuseTraceUrl } from '../../lib/env'
import { consoleDate, pluralizeWithCount } from '../../lib/format'
import { apiErrorText } from '../../lib/apiErrorText'
import { apiFetch } from '../../lib/supabase'
import { useToast } from '../../lib/toast'
import { refreshNavCounts } from '../../lib/useNavCounts'
import { ConfirmDialog } from '../ConfirmDialog'
import { StatusPill } from '../signal/StatusMark'
import { Btn, RelativeTime } from '../ui'
import { CodeBlock } from '../ui/CodeBlock'
import { HelpNote } from '../ui/HelpNote'

function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="flex min-w-0 flex-col gap-1.5 border-t border-rule-subtle pt-3">
      <h4 className="text-sm font-semibold text-fg">{title}</h4>
      {children}
    </section>
  )
}

/** One share of 100, as its number and a bar. */
function Share({ label, value, words }: { label: string; value: number; words?: string }) {
  const pct = Math.round(Math.max(0, Math.min(1, value)) * 100)
  return (
    <div className="flex items-center gap-3 text-sm">
      <span className="w-24 shrink-0 text-fg-secondary">{label}</span>
      <span className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-surface-overlay" aria-hidden="true">
        <span className={`block h-full rounded-full ${pct >= 70 ? 'bg-ok' : pct >= 50 ? 'bg-warn' : 'bg-danger'}`} style={{ width: `${pct}%` }} />
      </span>
      <span className="w-20 shrink-0 text-right tabular-nums text-fg">{words ?? `${pct}%`}</span>
    </div>
  )
}

/** What the source app wrote about it: lines, with **bold** words. */
function SourceText({ text }: { text: string }) {
  return (
    <div className="flex max-w-reading flex-col gap-1 text-sm text-fg">
      {text.split('\n').filter(Boolean).map((line, i) => (
        <p key={i} className="wrap-break-word">
          {line.split(/\*\*([^*]+)\*\*/g).map((part, j) => (j % 2 === 1 ? <strong key={j} className="font-medium text-fg-secondary">{part}</strong> : part))}
        </p>
      ))}
    </div>
  )
}

export function IssuePane({ issue, gone, locked, onChanged, onSettled }: {
  issue: ContentIssue
  /** It left the list since it was opened. */
  gone: boolean
  /** Why nothing can be changed here; null when it can. */
  locked: string | null
  onChanged: () => void
  /** Resolved, dismissed or reopened: the next one may take its place. */
  onSettled: (id: string) => void
}) {
  const toast = useToast()
  const [busy, setBusy] = useState<'regenerate' | 'status' | null>(null)
  const [confirming, setConfirming] = useState(false)
  const closed = issue.status === 'resolved' || issue.status === 'dismissed'
  const state = contentState(issue)
  const language = contentLanguage(issue.content_key)
  const place = contentPlace(issue)
  const trace = langfuseTraceUrl(issue.langfuse_trace_id)
  const scores = regenerationScores(issue.regen_result)
  const said = issue.feedback_summary
  const stars = said?.avg_star ?? issue.avg_star
  // An approval of 100 % says nothing on a piece that is here for another reason.
  const approval = issue.downvote_ratio != null && (issue.reason === 'high_downvote_ratio' || issue.downvote_ratio > 0) ? 1 - issue.downvote_ratio : null
  const counts = said
    ? [
        said.total_ratings > 0 ? pluralizeWithCount(said.total_ratings, 'rating') : null,
        said.upvotes + said.downvotes > 0 ? `${said.upvotes} up, ${said.downvotes} down` : null,
        said.flag_count > 0 ? pluralizeWithCount(said.flag_count, 'flag') : null,
        said.ai_feedback.positive + said.ai_feedback.negative > 0 ? `AI feedback: ${said.ai_feedback.positive} helpful, ${said.ai_feedback.negative} not` : null,
      ].filter(Boolean)
    : []
  const took = issue.regen_requested_at && issue.regen_completed_at ? Math.round((Date.parse(issue.regen_completed_at) - Date.parse(issue.regen_requested_at)) / 1000) : null

  const regenerate = async () => {
    setBusy('regenerate')
    try {
      const res = await apiFetch(`/v1/admin/content-quality/${issue.id}/regen`, { method: 'POST' })
      if (!res.ok) {
        toast.error('Regeneration not started', apiErrorText(res.error, 'Try again in a moment.'))
        return
      }
      toast.success('Regeneration started', 'Your app writes a new version and keeps it only if it scores better.')
    } catch {
      toast.error('Regeneration not started', 'Check your connection and try again.')
    } finally {
      setBusy(null)
      onChanged()
    }
  }
  const setStatus = async (status: 'resolved' | 'dismissed' | 'open') => {
    setBusy('status')
    try {
      const res = await apiFetch(`/v1/admin/content-quality/${issue.id}/resolve`, { method: 'POST', body: JSON.stringify({ status }) })
      if (!res.ok) {
        toast.error('Not changed', apiErrorText(res.error, 'Try again in a moment.'))
        return
      }
      setConfirming(false)
      toast.success(status === 'open' ? 'Reopened' : status === 'resolved' ? 'Resolved' : 'Dismissed')
      // The sidebar's badge counts open flags; it has no live feed.
      refreshNavCounts()
      onSettled(issue.id)
    } catch {
      toast.error('Not changed', 'Check your connection and try again.')
    } finally {
      setBusy(null)
    }
  }

  return (
    <article className="flex min-w-0 flex-col gap-4" data-testid="content-issue">
      <header className="flex min-w-0 flex-col gap-1.5">
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-fg-secondary">
          <StatusPill status={state.status} label={state.label} strike={false} />
          <span>{contentReasonWords(issue)}</span>
          <RelativeTime value={issue.created_at} />
          {gone ? <span>No longer on this list</span> : null}
        </p>
        <h3 className="text-xl leading-7 font-semibold tracking-tight text-fg text-pretty wrap-anywhere">{contentTitle(issue)}</h3>
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-fg-secondary">
          <span>{contentTypeWords(issue.content_type)}{language ? `, ${language}` : ''}{issue.source ? `, from ${issue.source}` : ''}</span>
          {place ? <a href={place} target="_blank" rel="noreferrer" className={LINK_ACCENT}>Open it in your app</a> : null}
        </p>
      </header>

      {locked ? (
        <p className="text-sm text-fg-secondary">{locked}</p>
      ) : (
        <div className="flex flex-col items-start gap-2">
          <div className="flex flex-wrap items-center gap-2">
            {closed ? (
              <Btn kind="save" glyph="undo" variant="ghost" size="sm" onClick={() => void setStatus('open')} loading={busy === 'status'} title="Put it back in the Open list">
                Reopen
              </Btn>
            ) : (
              <>
                {canRegenerate(issue) ? (
                  <Btn kind="send" variant="primary" size="sm" loading={busy === 'regenerate'} disabled={busy !== null} onClick={() => void regenerate()}>
                    Regenerate &amp; push
                  </Btn>
                ) : null}
                <Btn kind="save" variant="ghost" size="sm" disabled={busy !== null} onClick={() => void setStatus('resolved')} title="It was fixed, or it is fine as it is">
                  Resolve
                </Btn>
                <Btn kind="quiet" variant="ghost" size="sm" disabled={busy !== null} onClick={() => setConfirming(true)} title="It needs no action">
                  Dismiss
                </Btn>
              </>
            )}
          </div>
          {canRegenerate(issue) ? <p className="max-w-reading text-sm text-fg-secondary">Your app writes a new version, scores it, and shows it to users only if it is better.</p> : null}
        </div>
      )}
      {confirming ? (
        <ConfirmDialog
          confirmKind="save"
          title="Dismiss this content check?"
          body="It leaves the Open list and no new version is written. You can reopen it later."
          confirmLabel="Dismiss"
          cancelLabel="Keep open"
          loading={busy === 'status'}
          onConfirm={() => void setStatus('dismissed')}
          onCancel={() => {
            if (busy === null) setConfirming(false)
          }}
        />
      ) : null}

      {isRegenerating(issue) || issue.regen_status === 'failed' || issue.regen_result ? (
        <Part title="New version">
          {isRegenerating(issue) ? (
            <p className="max-w-reading text-sm text-fg" role="status" data-testid="content-regenerating">
              {regenerationUnanswered(issue) ? <>Your app was asked <RelativeTime value={issue.regen_requested_at!} /> and has not answered. Ask again, or check its regeneration webhook.</> : 'Your app is writing it. The answer shows here by itself.'}
            </p>
          ) : scores ? (
            <>
              <p className="text-sm text-fg">{scores.live ? 'The new version scored better and is live.' : 'The new version did not score better, so the old one stays.'}{took != null ? ` It took ${took}\u00a0s.` : ''}</p>
              <Share label="Before" value={scores.before} />
              <Share label="After" value={scores.after} />
            </>
          ) : (
            <p className="text-sm text-fg">{issue.regen_status === 'failed' ? 'It failed: your app did not write a new version.' : 'Your app answered without scores.'}</p>
          )}
          {!isRegenerating(issue) && !scores && issue.regen_result ? <CodeBlock title="View the answer" code={JSON.stringify(issue.regen_result, null, 2)} language="json" /> : null}
        </Part>
      ) : null}

      <Part title="Why it is here">
        {issue.judge_score != null ? <Share label="Source score" value={issue.judge_score} /> : null}
        {stars != null ? <Share label="User stars" value={stars / 5} words={`${stars.toFixed(1)} of 5`} /> : null}
        {approval != null ? <Share label="Approval" value={approval} /> : null}
        {issue.judge_score == null && stars == null && approval == null ? <p className="text-sm text-fg-secondary">{issue.flag_count > 0 ? 'Your users flagged it. Your app sent no score.' : 'Your app sent no score.'}</p> : null}
        {counts.length > 0 ? <p className="text-sm text-fg-secondary">{counts.join(' · ')}</p> : null}
        {issue.judge_score != null ? (
          <HelpNote label="What the source score is" className="text-sm">The score your app sent. It can be an AI judge&apos;s grade or, for some apps, a share of up and down votes.</HelpNote>
        ) : null}
      </Part>

      {said && said.top_comments.length > 0 ? (
        <Part title="What users say">
          <ul className="flex flex-col">
            {said.top_comments.map((c) => (
              <li key={c.id} className="flex flex-col gap-0.5 border-b border-rule-subtle py-2 text-sm first:pt-0 last:border-b-0">
                <span className="max-w-reading text-fg wrap-break-word">{c.body}</span>
                <span className="text-fg-secondary">{consoleDate(c.created_at)}{c.vote_score !== 0 ? `, ${c.vote_score > 0 ? '+' : ''}${c.vote_score} votes` : ''}</span>
              </li>
            ))}
          </ul>
        </Part>
      ) : null}

      {issue.source_description ? (
        <Part title="What your app says about it">
          <SourceText text={issue.source_description} />
        </Part>
      ) : null}

      <Part title="Identifiers">
        <dl
          // mushi-mushi-allowlist: label column / value column, so the values start at one x
          className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-4 gap-y-1 text-sm">
          <dt className="text-fg-secondary">Key</dt>
          <dd className="text-fg wrap-anywhere"><code>{issue.content_key || 'none'}</code></dd>
          <dt className="text-fg-secondary">Reference</dt>
          <dd className="text-fg wrap-anywhere"><code>{issue.content_ref}</code></dd>
          {issue.langfuse_trace_id ? (
            <>
              <dt className="text-fg-secondary">Trace</dt>
              <dd className="text-fg wrap-anywhere">{trace ? <a href={trace} target="_blank" rel="noreferrer" className={LINK_ACCENT}>Open in Langfuse</a> : <code>{issue.langfuse_trace_id}</code>}</dd>
            </>
          ) : null}
          {issue.regen_requested_at ? (
            <>
              <dt className="text-fg-secondary">New version</dt>
              <dd className="text-fg">asked {consoleDate(issue.regen_requested_at, { time: true })}{issue.regen_completed_at ? `, answered ${consoleDate(issue.regen_completed_at, { time: true })}` : ''}</dd>
            </>
          ) : null}
        </dl>
      </Part>
    </article>
  )
}
