/**
 * Billing support tab — ticket composer and history.
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react'
import {
  Card,
  Btn,
  Badge,
  RelativeTime,
  Input,
  Textarea,
  SelectField,
  DetailRows,
} from '../ui'
import { NumbersUnread } from '../ui/numbers-unread'
import { EmptySectionMessage } from '../report-detail/ReportClassification'
import { Modal } from '../Modal'
import { usePageData } from '../../lib/usePageData'
import { useToast } from '../../lib/toast'
import { COMMUNITY_IS_PUBLIC, COMMUNITY_URL, supportEmail as supportEmailOf, supportHref } from '../../lib/supportContact'
import { useActiveProjectId } from '../ProjectSwitcher'
import { apiFetch } from '../../lib/supabase'
import { TICKET_STATUS_TONE, TICKET_STATUS_LABEL, isCancellable } from '../../lib/supportTickets'
import type { BillingProject, SupportInfo, SupportTicket } from './types'

/** @internal Exported for tests. What an unanswered ticket says about time: its plan's own target, and none where the plan has none. */
export function replyWait(tier: Parameters<typeof supportPromise>[0]): string {
  const { text, community } = supportPromise(tier)
  const target = tier && !community ? ` ${text}` : ''
  return `No reply yet.${target} You'll see the response here and in the original email thread.`
}

/**
 * @internal Exported for tests. The reply promise for a plan, from its own
 * `feature_flags.sla_hours` (Builder 48, Studio 8, Enterprise 4 in the live catalog). A plan with
 * none (Free) gets the public pricing page's promise: community support in GitHub Discussions.
 * Tickets still work there, with no reply-time target.
 */
export function supportPromise(tier: { display_name: string; feature_flags?: Record<string, unknown> } | null | undefined): {
  text: string
  community: boolean
} {
  const hours = tier?.feature_flags?.sla_hours
  if (typeof hours === 'number' && hours > 0) {
    return { text: `On ${tier!.display_name}, we aim to reply to email and tickets within ${hours} hours.`, community: false }
  }
  return {
    text: 'On Free, support is community help in GitHub Discussions. You can still email us or open a ticket; Free has no reply-time target.',
    community: true,
  }
}

export function BillingSupportPanel({ projects, planKnown = true }: { projects: BillingProject[]; /** False for a guest: the API does not tell them the team's plan. */ planKnown?: boolean }) {
  const infoQuery = usePageData<SupportInfo>('/v1/admin/support/info')
  const ticketsQuery = usePageData<{ tickets: SupportTicket[] }>('/v1/admin/support/tickets?limit=10')
  const info = infoQuery.data
  const tickets = ticketsQuery.data?.tickets ?? []
  const [composing, setComposing] = useState(false)
  const activeProjectId = useActiveProjectId()
  const activeTier = (projects.find((p) => p.project_id === activeProjectId) ?? projects[0])?.tier
  const promise = supportPromise(activeTier)

  // The Support tab is this panel alone: while it reads, it says so instead of standing empty.
  if (infoQuery.loading || (!info && infoQuery.error)) return <NumbersUnread what="where to ask for help" failed={!infoQuery.loading} onRetry={infoQuery.reload} />
  if (!info) return null
  const email = supportEmailOf(info)

  return (
    <Card className="p-3 space-y-3">
      <header className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-fg">Need help?</h3>
          {planKnown ? <p className="mt-0.5 text-sm text-fg-secondary" data-testid="support-promise">
            {promise.text}
            {promise.community && (
              <>
                {' '}
                <a href={COMMUNITY_URL} target="_blank" rel="noreferrer" className="text-accent-foreground hover:text-accent">
                  Open GitHub Discussions
                </a>
              </>
            )}
          </p> : null}
          {email ? null : <p className="mt-0.5 text-xs text-fg-secondary">{COMMUNITY_IS_PUBLIC}</p>}
        </div>
        <div className="flex items-center gap-1.5">
          <a
            href={supportHref(email, '[Mushi Mushi support]')}
            className="text-xs text-accent-foreground hover:text-accent"
          >
            {email ?? 'GitHub Discussions'}
          </a>
          <Btn kind="open" glyph="down" size="sm" variant={composing ? 'ghost' : 'primary'} onClick={() => setComposing((v) => !v)}>
            {composing ? 'Cancel' : 'Open ticket'}
          </Btn>
        </div>
      </header>

      {composing && (
        <SupportComposer
          projects={projects}
          supportEmail={email}
          onSubmitted={() => {
            setComposing(false)
            ticketsQuery.reload()
          }}
        />
      )}

      {ticketsQuery.error && !ticketsQuery.data ? <NumbersUnread what="your earlier tickets" failed onRetry={ticketsQuery.reload} /> : null}
      {tickets.length > 0 && (
        <TicketHistory
          tickets={tickets}
          projects={projects}
          onTicketsChanged={() => ticketsQuery.reload()}
        />
      )}
    </Card>
  )
}

interface ComposerProps {
  projects: BillingProject[]
  /** Null where the person who runs this server has set none. */
  supportEmail: string | null
  onSubmitted: () => void
}

function SupportComposer({ projects, supportEmail, onSubmitted }: ComposerProps) {
  const toast = useToast()
  const activeProjectId = useActiveProjectId()
  const initialProjectId = useMemo(() => {
    if (activeProjectId && projects.some((p) => p.project_id === activeProjectId)) {
      return activeProjectId
    }
    return projects[0]?.project_id ?? ''
  }, [activeProjectId, projects])

  const [projectId, setProjectId] = useState(initialProjectId)
  const [category, setCategory] = useState('billing')
  const [subject, setSubject] = useState('')
  const [body, setBody] = useState('')
  const [submitting, setSubmitting] = useState(false)

  const handleSubmit = useCallback(async (e: React.FormEvent) => {
    e.preventDefault()
    setSubmitting(true)
    const res = await apiFetch<{ ticket_id: string; delivered_to_operator: boolean }>(
      '/v1/support/contact',
      {
        method: 'POST',
        body: JSON.stringify({
          project_id: projectId || null,
          subject: subject.trim(),
          body: body.trim(),
          category,
        }),
      },
    )
    setSubmitting(false)
    if (!res.ok) {
      if (res.error?.code === 'RATE_LIMITED') {
        toast.error('Slow down', supportEmail ? `${res.error.message} Or email ${supportEmail} directly.` : res.error.message)
      } else {
        toast.error('Could not send', res.error?.message)
      }
      return
    }
    toast.success(
      'Ticket received',
      res.data?.delivered_to_operator
        ? 'A human is on it. Reply will land in your inbox.'
        : supportEmail ? `Saved. Email ${supportEmail} for urgent issues.` : 'Saved for the person who runs this server.',
    )
    setSubject('')
    setBody('')
    onSubmitted()
  }, [projectId, subject, body, category, supportEmail, toast, onSubmitted])

  return (
    <form onSubmit={handleSubmit} className="space-y-2 border-t border-rule-subtle pt-3">
      <div className="grid gap-2 sm:grid-cols-2">
        <SelectField
          label="Project (optional)"
          value={projectId}
          onChange={(e) => setProjectId(e.target.value)}
        >
          <option value="">No specific project</option>
          {projects.map((p) => (
            <option key={p.project_id} value={p.project_id}>{p.project_name}</option>
          ))}
        </SelectField>
        <SelectField
          label="Category"
          helpId="billing.support_category"
          value={category}
          onChange={(e) => setCategory(e.target.value)}
        >
          <option value="billing">Billing</option>
          <option value="bug">Bug</option>
          <option value="feature">Feature request</option>
          <option value="other">Other</option>
        </SelectField>
      </div>
      <Input
        label="Subject"
        helpId="billing.support_subject"
        value={subject}
        onChange={(e) => setSubject(e.target.value)}
        placeholder="One-line summary"
        required
        minLength={3}
        maxLength={200}
      />
      <Textarea
        label="What's going on?"
        helpId="billing.support_body"
        value={body}
        onChange={(e) => setBody(e.target.value)}
        rows={5}
        placeholder="Steps to reproduce, what you expected vs. what happened, project ID if relevant…"
        required
        minLength={10}
        maxLength={5000}
      />
      <div className="flex items-center justify-between">
        <p className="text-xs text-fg-secondary">
          Sent to <span>{supportEmail ?? 'the person who runs this server'}</span>. Don't include passwords or API keys.
        </p>
        <Btn kind="send"
          variant="primary"
          type="submit"
          size="sm"
          disabled={submitting || subject.length < 3 || body.length < 10}
          loading={submitting}
        >
          Send ticket
        </Btn>
      </div>
    </form>
  )
}

function TicketHistory({
  tickets,
  projects,
  onTicketsChanged,
}: {
  tickets: SupportTicket[]
  projects: BillingProject[]
  onTicketsChanged: () => void
}) {
  const projectName = useCallback(
    (id: string | null) => projects.find((p) => p.project_id === id)?.project_name ?? '—',
    [projects],
  )
  // Single source of truth for which ticket is expanded. A modal reads
  // straight from `tickets` instead of cloning state so the row stays in
  // sync if a realtime push (or explicit reload) updates the ticket while
  // the modal is open.
  const [openTicketId, setOpenTicketId] = useState<string | null>(null)
  const openTicket = tickets.find((t) => t.id === openTicketId) ?? null

  return (
    <section className="border-t border-edge-subtle pt-2">
      <h4 className="mb-1 text-xs font-semibold text-fg">Recent tickets</h4>
      <ul className="divide-y divide-edge-subtle">
        {tickets.map((t) => {
          // Surface "you have a reply waiting" right on the row so users
          // don't have to open every ticket to find the one with news.
          const hasReply = Boolean(t.admin_response?.trim())
          return (
            <li key={t.id}>
              <button
                type="button"
                onClick={() => setOpenTicketId(t.id)}
                className="w-full py-1.5 flex items-center justify-between gap-2 text-xs text-left hover:bg-surface-overlay/40 motion-safe:transition-opacity rounded-sm px-1 -mx-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/50"
                aria-label={`View ticket ${t.subject}`}
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <p className="text-fg truncate font-medium">{t.subject}</p>
                    {hasReply && (
                      <Badge tone="info" className="shrink-0">Reply</Badge>
                    )}
                  </div>
                  <p className="mt-0.5 truncate text-fg-secondary">
                    {projectName(t.project_id)} · <span className="capitalize">{t.category}</span> · <RelativeTime value={t.created_at} />
                  </p>
                </div>
                <Badge className={TICKET_STATUS_TONE[t.status]}>{TICKET_STATUS_LABEL[t.status]}</Badge>
              </button>
            </li>
          )
        })}
      </ul>

      <TicketDetailModal
        ticket={openTicket}
        projectName={openTicket ? projectName(openTicket.project_id) : ''}
        wait={replyWait(projects.find((p) => p.project_id === openTicket?.project_id)?.tier)}
        onClose={() => setOpenTicketId(null)}
        onCancelled={() => {
          setOpenTicketId(null)
          onTicketsChanged()
        }}
      />
    </section>
  )
}

function TicketDetailModal({
  ticket,
  projectName,
  wait,
  onClose,
  onCancelled,
}: {
  ticket: SupportTicket | null
  projectName: string
  wait: string
  onClose: () => void
  onCancelled: () => void
}) {
  const toast = useToast()
  const [cancelling, setCancelling] = useState(false)
  const [confirming, setConfirming] = useState(false)

  // Reset transient confirm/cancel state every time the modal points at a
  // different ticket. Without this, opening ticket A → clicking "Cancel
  // ticket" → closing → opening ticket B would leave B pre-armed for
  // cancel, which is a footgun.
  //
  // Side-effects must live in `useEffect`, never `useMemo` — `useMemo` runs
  // during render, which makes `setState` calls inside it warn under
  // StrictMode and risk render loops. The `useMemo` form was a copilot-flagged
  // bug from the original wave; this is the fix.
  const ticketId = ticket?.id ?? null
  useEffect(() => {
    setConfirming(false)
    setCancelling(false)
  }, [ticketId])

  const handleCancel = useCallback(async () => {
    if (!ticket) return
    setCancelling(true)
    const res = await apiFetch<{ ticket_id: string; status: string }>(
      `/v1/admin/support/tickets/${ticket.id}/cancel`,
      { method: 'POST' },
    )
    setCancelling(false)
    if (!res.ok) {
      toast.error('Could not cancel', res.error?.message)
      return
    }
    toast.success('Ticket cancelled', 'Operators have been notified.')
    onCancelled()
  }, [ticket, toast, onCancelled])

  if (!ticket) return null

  const cancellable = isCancellable(ticket.status)
  const statusLine =
    ticket.status === 'cancelled' && ticket.cancelled_at
      ? <>Cancelled <RelativeTime value={ticket.cancelled_at} /></>
      : ticket.status === 'resolved' && ticket.resolved_at
        ? <>Resolved <RelativeTime value={ticket.resolved_at} /></>
        : <>Last updated <RelativeTime value={ticket.updated_at} /></>

  return (
    <Modal
      open={Boolean(ticket)}
      onClose={onClose}
      size="md"
      ariaLabel={`Support ticket: ${ticket.subject}`}
      title={
        <span className="flex items-center gap-2 min-w-0">
          <span className="truncate">{ticket.subject}</span>
        </span>
      }
      headerAction={
        <Badge className={TICKET_STATUS_TONE[ticket.status]}>
          {TICKET_STATUS_LABEL[ticket.status]}
        </Badge>
      }
      footer={
        <>
          <Btn kind="quiet" size="sm" variant="cancel" onClick={onClose}>
            Close
          </Btn>
          {cancellable && !confirming && (
            <Btn kind="destructive" glyph="stop" size="sm" variant="danger" onClick={() => setConfirming(true)}>
              Cancel ticket
            </Btn>
          )}
          {cancellable && confirming && (
            <>
              <Btn kind="quiet" size="sm" variant="ghost" onClick={() => setConfirming(false)} disabled={cancelling}>
                Keep ticket
              </Btn>
              <Btn kind="destructive" glyph="stop" size="sm" variant="danger" onClick={handleCancel} loading={cancelling} disabled={cancelling}>
                Confirm cancel
              </Btn>
            </>
          )}
        </>
      }
    >
      <div className="space-y-3 text-xs">
        <DetailRows
          dense
          items={[
            { label: 'Project', value: projectName, tone: 'muted' },
            { label: 'Category', value: <span className="capitalize">{ticket.category}</span>, tone: 'muted' },
            { label: 'Submitted', value: <RelativeTime value={ticket.created_at} />, tone: 'muted' },
            { label: 'Status', value: statusLine, tone: 'muted' },
          ]}
        />

        <section>
          <h3 className="mb-1 font-semibold text-fg">Your message</h3>
          <div className="whitespace-pre-wrap break-words leading-relaxed text-fg-secondary">
            {ticket.body?.trim() || 'No message recorded.'}
          </div>
        </section>

        {ticket.admin_response?.trim() ? (
          <section className="border-t border-edge-subtle pt-3">
            <h3 className="mb-1 font-semibold text-fg">
              Reply from support
              {ticket.admin_responded_at && (
                <span className="font-normal text-fg-secondary">
                  {' '}· <RelativeTime value={ticket.admin_responded_at} />
                </span>
              )}
            </h3>
            <div className="whitespace-pre-wrap break-words leading-relaxed text-fg">{ticket.admin_response}</div>
          </section>
        ) : ticket.status === 'open' || ticket.status === 'in_progress' ? (
          <EmptySectionMessage text={wait} />
        ) : null}

        {ticket.status === 'cancelled' && (
          <EmptySectionMessage text="You cancelled this ticket. If the issue resurfaces, send a fresh ticket and link to this id." />
        )}
      </div>
    </Modal>
  )
}
