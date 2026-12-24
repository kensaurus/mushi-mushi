/**
 * FILE: apps/admin/src/components/FeedbackModal.tsx
 * PURPOSE: In-app feedback form — Bug report and Feature request — that
 *          submits to POST /v1/support/contact (JWT auth, rate-limited at
 *          5/hour server-side). Opened from Help & support, so ideas and
 *          support questions arrive even when the user's mail client isn't
 *          configured. Console bugs go to the dogfood SDK widget instead
 *          (lib/mushi-self.ts `reportMushiBug`).
 *
 *  UX notes:
 *   - Two tabs (Bug / Feature) share a single form shell; switching tabs
 *     wipes the subject/body fields to avoid accidental mixing.
 *   - Feature request tab uses incentive language ("your idea shapes the
 *     roadmap") to overcome the activation energy of writing something.
 *   - Character counter on the body prevents the 5000-char server limit
 *     from being a surprise.
 *   - Success state auto-closes after 2.5 s to avoid the user having to
 *     click Close after a successful submit.
 *   - Fallback to mailto: is kept for the rate-limit edge-case so users
 *     always have an escape hatch.
 */

import { composeFeedbackBody, feedbackBodyBudget, feedbackPageContextLine } from '../lib/feedbackBody'
import { apiErrorText } from '../lib/apiErrorText'
import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { Btn } from './ui'
import { Modal } from './Modal'
import { apiFetch } from '../lib/supabase'
import { useActiveProjectId } from './ProjectSwitcher'
import { CHIP_TONE } from '../lib/chipTone'
import { COMMUNITY_IS_PUBLIC, supportEmail, supportHref } from '../lib/supportContact'
import { isCloudMode } from '../lib/env'
import { usePageData } from '../lib/usePageData'
import type { SupportInfo } from './billing/types'
import { IconCheck, IconIntelligence, IconReports } from './icons'

type FeedbackType = 'bug' | 'feature'

interface FeedbackModalProps {
  onClose: () => void
  /** Pre-select the tab on open. Defaults to 'bug'. */
  initialType?: FeedbackType
  /** Called after a successful submit (before auto-close). */
  onSubmitted?: (ticketId: string) => void
}

const MAX_SUBJECT = 200
const FORM_ID = 'mushi-feedback-form'

/** Page path + query for support triage. Excludes fragment (#…) which may carry sensitive tokens. */
function feedbackPageContext(): string {
  if (typeof window === 'undefined') return 'Page: (unknown)'
  return feedbackPageContextLine(window.location.pathname, window.location.search)
}

const TYPE_CONFIG: Record<FeedbackType, {
  label: string
  Icon: typeof IconReports
  subjectPlaceholder: string
  bodyPlaceholder: string
  incentive: string
  ctaLabel: string
  successHeadline: string
  successBody: string
}> = {
  bug: {
    label: 'Report a bug',
    Icon: IconReports,
    subjectPlaceholder: 'e.g. "Clicking Save does nothing on Settings"',
    bodyPlaceholder: 'Optional — a sentence is plenty.\n\nWhat happened? Which page / browser / OS?',
    incentive: 'Takes 30 seconds. Reaches us directly — no email client needed.',
    ctaLabel: 'Send report',
    successHeadline: 'Bug report received!',
    successBody: "We read every one. You'll hear back at your account email if we need more info.",
  },
  feature: {
    label: 'Request a feature',
    Icon: IconIntelligence,
    subjectPlaceholder: 'e.g. "Export reports to CSV" or "Dark mode"',
    bodyPlaceholder: 'Optional — a sentence is plenty.\n\nWhat problem would this solve?',
    incentive: 'Every idea reaches the roadmap directly. Takes 30 seconds.',
    ctaLabel: 'Submit idea',
    successHeadline: 'Idea received!',
    successBody: "Thank you — your request is in the roadmap inbox. We ship what users actually ask for.",
  },
}

/** On a self-hosted server a note is a ticket there, for the person who runs it. */
const OWN_SERVER_WORDS = {
  incentive: 'Takes 30 seconds. Goes to the person who runs this server.',
  successBody: 'Thank you. The person who runs this server can read it now.',
}

export function FeedbackModal({ onClose, initialType = 'bug', onSubmitted }: FeedbackModalProps) {
  const activeProjectId = useActiveProjectId()
  const [type, setType] = useState<FeedbackType>(initialType)
  const [subject, setSubject] = useState('')
  const [body, setBody] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [submitted, setSubmitted] = useState(false)
  const [submittedTicketId, setSubmittedTicketId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const subjectRef = useRef<HTMLInputElement>(null)

  const cloud = isCloudMode()
  const config = cloud ? TYPE_CONFIG[type] : { ...TYPE_CONFIG[type], ...OWN_SERVER_WORDS }
  // Our cloud's address is known; a self-hosted server says its own.
  const info = usePageData<SupportInfo>(cloud ? null : '/v1/admin/support/info')
  const email = supportEmail(info.data)

  // Focus subject input on open and whenever tab changes
  useEffect(() => {
    subjectRef.current?.focus()
  }, [type])

  // Auto-close 2.5 s after successful submit
  useEffect(() => {
    if (!submitted) return
    const t = setTimeout(onClose, 2500)
    return () => clearTimeout(t)
  }, [submitted, onClose])

  // Close on Escape
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting) onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [submitting, onClose])

  function switchType(next: FeedbackType) {
    if (next === type) return
    setType(next)
    setSubject('')
    setBody('')
    setError(null)
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    const cleanSubject = subject.trim()
    const cleanBody = body.trim()

    if (cleanSubject.length < 3) { setError('Please add a short title (at least 3 characters).'); return }
    // Body is optional — page context is always appended automatically.

    setError(null)
    setSubmitting(true)

    const bodyWithContext = composeFeedbackBody(type, cleanBody, feedbackPageContext())

    const result = await apiFetch<{ ticket_id: string; created_at: string }>('/v1/support/contact', {
      method: 'POST',
      body: JSON.stringify({
        project_id: activeProjectId ?? null,
        subject: cleanSubject,
        body: bodyWithContext,
        category: type === 'bug' ? 'bug' : 'feature',
      }),
    })

    setSubmitting(false)

    if (!result.ok) {
      const err = result.error as { code?: string; message?: string }
      if (err?.code === 'RATE_LIMITED') {
        setError(`You've sent a lot of feedback recently! ${email ? `Email ${email} for urgent issues.` : 'Try again later.'}`)
      } else if (err?.code === 'EMAIL_REQUIRED') {
        // The account has no email address: write a mail instead, or say so where there is no address to write to.
        if (email) {
          openFallbackMailto(email)
          onClose()
        } else {
          setError('Your account has no email address. Ask the person who runs this server.')
        }
      } else {
        setError(apiErrorText(err, `Something went wrong. Please try again${email ? ` or email ${email}` : ''}.`))
      }
      return
    }

    const ticketId = result.data?.ticket_id ?? null
    setSubmittedTicketId(ticketId)
    if (ticketId) onSubmitted?.(ticketId)
    setSubmitted(true)
  }

  function openFallbackMailto(to: string) {
    const mailSubject = `[mushi-mushi ${type}] ${subject}`
    const mailBody = `${body}\n\n${feedbackPageContext()}`
    const href = `mailto:${to}?subject=${encodeURIComponent(mailSubject)}&body=${encodeURIComponent(mailBody)}`
    window.open(href, '_blank')
  }

  // Room left after the [Bug] header and page footer the API also counts.
  const maxBody = feedbackBodyBudget(type, feedbackPageContext())
  const bodyLen = body.length
  const bodyNearLimit = bodyLen > maxBody * 0.85

  return (
    <Modal
      open
      onClose={onClose}
      size="md"
      ariaLabel={config.label}
      title={
        <span className="flex items-center gap-2">
          {submitted ? <IconCheck className="size-4 text-ok" /> : <config.Icon className="size-4 text-fg-secondary" />}
          {submitted ? config.successHeadline : config.label}
        </span>
      }
      className="sm:max-w-lg"
      bodyClassName="!p-0"
      footer={submitted ? null : (
        <>
          <div className="mr-auto min-w-0 text-xs text-fg-secondary phone:w-full">
            <a href={supportHref(email, '[mushi-mushi] ')} className="hover:text-fg hover:underline" target="_blank" rel="noreferrer">
              {cloud ? 'or email us directly' : email ? `or email ${email}` : 'or ask in GitHub Discussions'}
            </a>
            {email ? null : <p>{COMMUNITY_IS_PUBLIC}</p>}
          </div>
          <Btn kind="quiet" type="button" variant="cancel" size="sm" onClick={onClose} disabled={submitting}>
            Cancel
          </Btn>
          <Btn kind="send" type="submit" form={FORM_ID} size="sm" loading={submitting}>
            {config.ctaLabel}
          </Btn>
        </>
      )}
    >
      {submitted ? (
        /* Success state */
        <div className="px-4 py-6 text-center space-y-2">
          <p className="mx-auto max-w-sm text-sm text-fg-secondary">{config.successBody}</p>
          <p className="text-xs text-fg-muted">
            Track status anytime on{' '}
            <Link to="/feedback" className="text-accent-foreground hover:text-accent font-medium" onClick={onClose}>
              My feedback
            </Link>
            .
          </p>
          {submittedTicketId && (
            <p className="text-3xs text-fg-faint">#{submittedTicketId.slice(0, 8)}</p>
          )}
          <p className="text-xs text-fg-muted">Closing in a moment…</p>
          <div className="pt-2 flex justify-center gap-2">
            <Btn kind="open"
              to={submittedTicketId ? `/feedback?ticket=${submittedTicketId}` : '/feedback'}
              onClick={onClose}
              size="sm"
              variant="ghost"
            >
              View my submissions
            </Btn>
            <Btn kind="quiet" size="sm" variant="cancel" onClick={onClose}>Close now</Btn>
          </div>
        </div>
      ) : (
        <form id={FORM_ID} onSubmit={(e) => void handleSubmit(e)}>
          {/* Tab strip */}
          <div className="flex gap-4 border-b border-rule-subtle px-4">
            {(['bug', 'feature'] as FeedbackType[]).map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => switchType(t)}
                className={`tap -mb-px border-b-2 py-1.5 text-sm font-medium transition-opacity ${
                  type === t
                    ? 'border-brand text-fg'
                    : 'border-transparent text-fg-muted hover:text-fg'
                }`}
              >
                {TYPE_CONFIG[t].label}
              </button>
            ))}
          </div>

          <div className="px-4 py-4 space-y-3">
            {/* Incentive line */}
            <p className="text-sm text-fg-secondary">{config.incentive}</p>

            {/* Subject */}
            <div className="space-y-1">
              <label htmlFor="feedback-subject" className="text-sm font-medium text-fg">
                {type === 'bug' ? 'What went wrong?' : 'What would you like?'}
              </label>
              <input
                ref={subjectRef}
                id="feedback-subject"
                type="text"
                value={subject}
                onChange={(e) => setSubject(e.target.value.slice(0, MAX_SUBJECT))}
                placeholder={config.subjectPlaceholder}
                className="w-full rounded-sm border border-edge bg-surface-raised px-2.5 py-1.5 text-sm text-fg placeholder:text-fg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40 focus-visible:border-brand"
                maxLength={MAX_SUBJECT}
                required
              />
            </div>

            {/* Body — optional */}
            <div className="space-y-1">
              <label htmlFor="feedback-body" className="text-sm font-medium text-fg">
                  {type === 'bug' ? 'More details' : 'Tell us more'}
                  <span className="ml-1 text-xs font-normal text-fg-muted">(optional)</span>
                </label>
              <textarea
                id="feedback-body"
                value={body}
                onChange={(e) => setBody(e.target.value.slice(0, maxBody))}
                placeholder={config.bodyPlaceholder}
                rows={4}
                className="w-full rounded-sm border border-edge bg-surface-raised px-2.5 py-1.5 text-sm text-fg placeholder:text-fg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40 focus-visible:border-brand resize-y leading-relaxed"
                maxLength={maxBody}
              />
              <p className="truncate text-xs text-fg-muted">Sent along: {feedbackPageContext()}</p>
              {bodyNearLimit && (
                <p className={`text-3xs text-right ${bodyLen >= maxBody ? 'text-danger' : 'text-warn'}`}>
                  {bodyLen} / {maxBody}
                </p>
              )}
            </div>

            {/* Error */}
            {error && (
              <p role="alert" className={`text-xs rounded-sm px-2 py-1.5 leading-snug ${CHIP_TONE.danger}`}>
                {error}
              </p>
            )}
          </div>
        </form>
      )}
    </Modal>
  )
}
