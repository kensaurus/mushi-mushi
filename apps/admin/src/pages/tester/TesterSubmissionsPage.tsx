/**
 * TesterSubmissionsPage: a tester's own reports with the answer to each, and the form for a new one.
 */
import { useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { StackedShareBar } from '../../components/charts/StackedShareBar'
import { TesterPageName } from '../../components/tester/tester-ui'
import { usePhone } from '../../lib/phone'
import { usePageData } from '../../lib/usePageData'
import { TESTER_API_OPTS, normalizeListItems } from '../../lib/tester-page-data'
import { apiFetch } from '../../lib/supabase'
import { useToast } from '../../lib/toast'
import { Badge, Btn, Input, ListRow, ListRows, PageEmpty, Section, SelectField, Textarea, type BadgeTone } from '../../components/ui'
import { PageLoadError } from '../../components/PageLoadError'
import { PanelSkeleton } from '../../components/skeletons/PanelSkeleton'
import { PAGE_CONTENT_STACK } from '../../lib/pageLayout'
import { consoleDate } from '../../lib/format'

interface TesterSubmission {
  id: string
  appId: string
  appName: string
  title: string
  description: string
  status: 'pending' | 'accepted' | 'informative' | 'duplicate' | 'spam'
  pointsAwarded: number | null
  submittedAt: string
  reviewedAt: string | null
  reviewerNote: string | null
}

interface JoinedAppOption {
  id: string
  name: string
  slug: string
  joined: boolean
}

const STATUS_LABELS: Record<TesterSubmission['status'], { label: string; tone: BadgeTone }> = {
  pending: { label: 'Pending review', tone: 'warn' },
  accepted: { label: 'Accepted', tone: 'ok' },
  informative: { label: 'Informative', tone: 'info' },
  duplicate: { label: 'Duplicate', tone: 'neutral' },
  spam: { label: 'Spam', tone: 'danger' },
}

/** The server's page (tester-marketplace.ts). */
const PAGE_SIZE = 20

const STATE_ORDER = ['accepted', 'pending', 'informative', 'duplicate', 'spam'] as const
const STATE_FILL: Record<TesterSubmission['status'], { barClass: string; textClass: string; glyph: string }> = {
  accepted: { barClass: 'bg-ok', textClass: 'text-ok', glyph: '●' },
  pending: { barClass: 'bg-warn', textClass: 'text-warn', glyph: '◆' },
  informative: { barClass: 'bg-info', textClass: 'text-info', glyph: '■' },
  duplicate: { barClass: 'bg-part-grey-2', textClass: 'text-part-grey-2', glyph: '○' },
  spam: { barClass: 'bg-danger', textClass: 'text-danger', glyph: '▲' },
}

export function TesterSubmissionsPage() {
  const phone = usePhone()
  const toast = useToast()
  const [searchParams] = useSearchParams()
  const prefillAppId = searchParams.get('appId') ?? ''
  const openNew = searchParams.get('new') === '1'

  const [page, setPage] = useState(1)
  const { data: subsRaw, loading, error: subsError, reload } = usePageData<{ items: TesterSubmission[]; total: number }>(
    page > 1 ? `/v1/tester/submissions?page=${page}` : '/v1/tester/submissions',
    TESTER_API_OPTS,
  )
  const { data: appsRaw, loading: appsLoading, error: appsError, reload: reloadApps } = usePageData<JoinedAppOption[] | { data: JoinedAppOption[] }>(
    '/v1/tester/apps',
    TESTER_API_OPTS,
  )

  const submissions = useMemo(() => normalizeListItems<TesterSubmission>(subsRaw), [subsRaw])
  const joinedApps = useMemo(() => {
    const apps = normalizeListItems<JoinedAppOption>(appsRaw)
    return apps.filter((a) => a.joined)
  }, [appsRaw])

  const [showForm, setShowForm] = useState(openNew)
  const [submitting, setSubmitting] = useState(false)
  const [form, setForm] = useState({
    appId: prefillAppId,
    title: '',
    description: '',
    screenshotUrl: '',
  })

  useEffect(() => {
    if (prefillAppId) {
      setForm((f) => ({ ...f, appId: prefillAppId }))
    }
    if (openNew) setShowForm(true)
  }, [prefillAppId, openNew])

  const handleSubmit = async () => {
    if (!form.appId || !form.title.trim() || !form.description.trim()) return
    setSubmitting(true)
    try {
      const res = await apiFetch('/v1/tester/submissions', {
        method: 'POST',
        scope: 'none',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          appId: form.appId,
          title: form.title.trim(),
          description: form.description.trim(),
          screenshotUrl: form.screenshotUrl.trim() || undefined,
        }),
      })
      if (res.ok) {
        toast.success('Report sent. The developer reads it next.')
        setForm({ appId: joinedApps[0]?.id ?? '', title: '', description: '', screenshotUrl: '' })
        setShowForm(false)
        reload()
      } else {
        const code = res.error?.code
        const msg = res.error?.message ?? 'Submission failed.'
        if (code === 'not_subscribed' || msg.includes('not_subscribed')) {
          toast.error('Join this app first before submitting a report.')
        } else {
          toast.error(msg)
        }
      }
    } finally {
      setSubmitting(false)
    }
  }

  const total = (subsRaw as { total?: number } | null)?.total ?? submissions.length
  // Drawn only from the whole list: one page of it would be a wrong share.
  const states =
    total <= submissions.length && total > 2
      ? STATE_ORDER.map((key) => ({ key, label: STATUS_LABELS[key].label, value: submissions.filter((s) => s.status === key).length, ...STATE_FILL[key] })).filter((s) => s.value > 0)
      : []
  // What did not load is not known: neither "No reports yet" nor "Join an app first" is said then.
  const reportsKnown = !loading && !subsError
  const appsKnown = !appsLoading && !appsError
  const canReport = joinedApps.length > 0
  const formOpen = showForm && canReport

  return (
    <div className={PAGE_CONTENT_STACK}>
      <TesterPageName>My reports</TesterPageName>

      {subsError || appsError ? (
        <PageLoadError
          error={subsError ?? appsError}
          resource={subsError ? 'your reports' : 'the apps you joined'}
          onRetry={() => {
            reload()
            reloadApps()
          }}
        />
      ) : null}

      {formOpen ? (
        <Section title="Report a bug">
          <div className="max-w-2xl space-y-4">
            <SelectField label="App" value={form.appId} onChange={(e) => setForm((f) => ({ ...f, appId: e.target.value }))}>
              <option value="">Choose an app you joined</option>
              {joinedApps.map((app) => (
                <option key={app.id} value={app.id}>
                  {app.name}
                </option>
              ))}
            </SelectField>
            <Input
              id="submission-title"
              label="What is wrong, in one line"
              value={form.title}
              onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))}
            />
            <Textarea
              id="submission-description"
              label="How to see it: the steps, what you expected, what happened"
              rows={5}
              value={form.description}
              onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
            />
            <Input
              id="submission-screenshot"
              label="Address of a screenshot (optional)"
              placeholder="https://…"
              value={form.screenshotUrl}
              onChange={(e) => setForm((f) => ({ ...f, screenshotUrl: e.target.value }))}
            />
            <div className="flex flex-wrap items-center gap-2">
              <Btn
                kind="send"
                variant="primary"
                loading={submitting}
                disabled={!form.appId || !form.title.trim() || !form.description.trim()}
                onClick={handleSubmit}
                className="max-sm:flex-1"
              >
                Send report
              </Btn>
              <Btn kind="quiet" variant="ghost" onClick={() => setShowForm(false)}>
                Cancel
              </Btn>
            </div>
            <p className="text-sm text-fg-secondary">The developer reads it and answers here. An accepted report earns points.</p>
          </div>
        </Section>
      ) : null}

      {loading ? <PanelSkeleton rows={4} label="Loading your reports" /> : null}

      {reportsKnown && submissions.length === 0 ? (
        <PageEmpty
          title="No reports yet"
          sentence={
            canReport
              ? 'Use an app you joined as you normally would, and report the first thing that breaks.'
              : 'Join an app, use it as you normally would, and report the first thing that breaks.'
          }
          action={
            canReport ? (
              formOpen ? undefined : (
                <Btn kind="open" glyph="plus" variant="primary" onClick={() => setShowForm(true)}>
                  Report a bug
                </Btn>
              )
            ) : (
              <Btn kind="open" variant="primary" to="/tester/apps">
                Browse apps
              </Btn>
            )
          }
        />
      ) : null}

      {submissions.length > 0 ? (
        <div data-first-section={formOpen || subsError || appsError ? undefined : ''}>
          <Section
            title="Sent so far"
            action={
              // Without a joined app the first step is joining one; while that is not known, neither is said.
              formOpen || !(canReport || appsKnown) ? undefined : (
                <Btn kind="open" glyph={canReport ? 'plus' : undefined} variant="primary" {...(canReport ? { onClick: () => setShowForm(true) } : { to: '/tester/apps' })}>
                  {canReport ? 'Report a bug' : 'Join an app first'}
                </Btn>
              )
            }
          >
            {states.length > 0 ? <StackedShareBar segments={states} ariaLabel="What became of your reports" className="mb-3" /> : null}
            <ListRows aria-label="My reports">
              {submissions.map((sub) => {
                const status = STATUS_LABELS[sub.status] ?? STATUS_LABELS.pending
                const points =
                  sub.pointsAwarded != null && sub.pointsAwarded > 0 ? (
                    <span className="text-xs font-medium tabular-nums text-fg">+{sub.pointsAwarded.toLocaleString()} pts</span>
                  ) : undefined
                return (
                  <ListRow
                    key={sub.id}
                    mark={
                      <>
                        <Badge tone={status.tone}>{status.label}</Badge>
                        {phone ? points : null}
                      </>
                    }
                    title={<span title={sub.title}>{sub.title}</span>}
                    sub={`${sub.appName} · sent ${consoleDate(sub.submittedAt)}`}
                    // On a phone beside the state: as a line of its own it left an empty strip in the row.
                    meta={phone ? undefined : points}
                    toggleLabel={`More on ${sub.title}`}
                    detail={
                      <div className="space-y-2">
                        {sub.reviewerNote ? (
                          <p className="text-fg">
                            <span className="font-medium">Reviewer note:</span> {sub.reviewerNote}
                          </p>
                        ) : null}
                        <p className="whitespace-pre-wrap wrap-break-word text-fg-secondary">{sub.description}</p>
                        {sub.reviewedAt ? <p className="text-fg-secondary">Reviewed {consoleDate(sub.reviewedAt)}</p> : null}
                      </div>
                    }
                  />
                )
              })}
            </ListRows>
            {total > PAGE_SIZE ? (
              <div className="mt-3 flex flex-wrap items-center gap-3 text-sm text-fg-secondary">
                <Btn kind="open" glyph="none" variant="ghost" size="sm" disabled={page === 1} onClick={() => setPage((n) => n - 1)}>Newer</Btn>
                <Btn kind="open" glyph="none" variant="ghost" size="sm" disabled={page * PAGE_SIZE >= total} onClick={() => setPage((n) => n + 1)}>Older</Btn>
                <span className="tabular-nums">{(page - 1) * PAGE_SIZE + 1} to {(page - 1) * PAGE_SIZE + submissions.length} of {total.toLocaleString()}</span>
              </div>
            ) : null}
          </Section>
        </div>
      ) : null}
    </div>
  )
}
