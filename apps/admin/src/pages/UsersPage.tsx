/**
 * FILE: apps/admin/src/pages/UsersPage.tsx
 * PURPOSE: Operator-only signup directory.
 *
 *          Lists every signup with email, signup date, current plan,
 *          project count, and last-30d report activity. Sourced from
 *          GET /v1/super-admin/users which is gated by
 *          requireSuperAdmin in the gateway. The `useEntitlements()`
 *          hook (`isSuperAdmin`) decides whether to render this page;
 *          a non-super-admin who deep-links here sees the same opaque
 *          404 the gateway returns.
 *
 *          Layout intentionally minimal — this is an operator tool,
 *          not a customer-facing surface. Editorial typography lives
 *          in apps/cloud; the admin console stays in its existing
 *          dense Mushi-Admin language so it visually clusters with
 *          the rest of the operator surfaces (BillingPage, AuditPage).
 */

import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { PAGE_CONTENT_STACK, TOP_LINE_CLASS } from '../lib/pageLayout'
import { statusLabel, categoryLabel } from '../lib/tokens'
import { useEntitlements } from '../lib/useEntitlements'
import { apiFetch } from '../lib/supabase'
import { usePageData } from '../lib/usePageData'
import {
  Section,
  PanelGroup,
  Badge,
  Btn,
  Input,
  FilterSelect,
  ErrorAlert,
  EmptyState,
  Loading,
  RelativeTime,
  IdField,
  SeverityPill,
} from '../components/ui'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { PagePosture, POSTURE_PRIORITY } from '../components/PagePosture'
import { Drawer } from '../components/Drawer'
import { IconChevronRight } from '../components/icons'
import { useMediaQuery } from '../lib/useMediaQuery'
import { usePageCopy } from '../lib/copy'
import { usePublishPageContext } from '../lib/pageContext'
import { NOT_FOUND_GUIDE } from '../lib/fieldGuide'
import { EditorialErrorState } from '../components/EditorialErrorState'
import { TableSkeleton } from '../components/skeletons/TableSkeleton'
import { UsersReadout } from '../components/users/UsersReadout'
import { UsersSnapshotStrip } from '../components/users/UsersSnapshotStrip'
import { BarCell } from '../components/signal/BarCell'
import { StatusPill } from '../components/signal/StatusMark'
import { reportRunStatus } from '../components/reports/reportRunStatus'

interface SuperAdminUser {
  user_id: string
  email: string | null
  signed_up_at: string
  last_sign_in_at: string | null
  signup_plan: string | null
  role: string | null
  project_count: number | null
  current_plan: string | null
  reports_last_30d: number | null
  last_report_at: string | null
}

interface UserListResponse {
  users: SuperAdminUser[]
  next_cursor: string | null
  limit: number
}

interface SuperAdminMetrics {
  total_users: number
  paid_users: number
  mrr_usd: number
  signups_last_7d: number
  signups_last_30d: number
  churn_last_30d: number
}

interface UserDetail {
  user: SuperAdminUser
  projects: Array<{
    id: string
    name: string
    slug: string
    created_at: string
    plan_tier: string | null
    data_residency_region: string | null
  }>
  subscriptions: Array<{
    id: string
    project_id: string
    plan_id: string
    status: string
    current_period_end: string
    cancel_at_period_end: boolean
    created_at: string
  }>
  recent_reports: Array<{
    id: string
    project_id: string
    category: string
    severity: string | null
    status: string
    created_at: string
  }>
}

/** The plan ids the API filters by, with the names people buy ('' = all plans). */
const PLAN_FILTER_LABEL = {
  paid: 'Paid (Builder+)',
  hobby: 'Free (no sub)',
  indie: 'Builder',
  pro: 'Studio',
  enterprise: 'Enterprise',
}
type PlanFilter = keyof typeof PLAN_FILTER_LABEL
const PLAN_FILTERS = Object.keys(PLAN_FILTER_LABEL) as PlanFilter[]

/** A plan is a name, not a state: plain words, no colour and no box. */
function planLabel(plan: string | null): string {
  if (!plan || plan === 'hobby' || plan === 'free_cloud') return 'Free'
  if (plan === 'indie' || plan === 'starter') return 'Builder'
  if (plan === 'pro') return 'Studio'
  if (plan === 'enterprise') return 'Enterprise'
  return plan
}

const USERS_PAGE_SIZE = 100

export function UsersPage() {
  const copy = usePageCopy('/users')
  const { isSuperAdmin, loading: entitlementsLoading } = useEntitlements()
  // Everyone else sees the same "Page not found" chrome as a missing URL.
  // The directory name is published only once this viewer is a super-admin.
  usePublishPageContext(isSuperAdmin ? { route: '/users', title: 'All users' } : null)

  const [search, setSearch] = useState('')
  const [planFilter, setPlanFilter] = useState('')
  const [debouncedSearch, setDebouncedSearch] = useState('')
  const [selectedUserId, setSelectedUserId] = useState<string | null>(null)
  const phone = useMediaQuery('(max-width: 639.98px)')

  // Debounce the search box → query string. 250ms feels responsive but
  // keeps per-keystroke server hits down on a wide directory.
  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(search.trim()), 250)
    return () => clearTimeout(t)
  }, [search])

  // Cursor paging: the API returns `next_cursor` when more signups exist.
  // The stack holds the cursor of each page opened so far, so Newer can step
  // back. A new search or plan filter starts again at the newest page.
  const [cursorStack, setCursorStack] = useState<string[]>([])
  useEffect(() => setCursorStack([]), [debouncedSearch, planFilter])
  const cursor = cursorStack[cursorStack.length - 1] ?? null

  const queryString = useMemo(() => {
    const params = new URLSearchParams({ limit: String(USERS_PAGE_SIZE) })
    if (debouncedSearch) params.set('search', debouncedSearch)
    if (planFilter) params.set('plan', planFilter)
    if (cursor) params.set('cursor', cursor)
    return params.toString()
  }, [debouncedSearch, planFilter, cursor])

  const usersPath = isSuperAdmin
    ? `/v1/super-admin/users?${queryString}`
    : null
  const { data: usersData, loading: usersLoading, error: usersError, reload: reloadUsers } =
    usePageData<UserListResponse>(usersPath, { deps: [queryString] })

  const metricsPath = isSuperAdmin ? '/v1/super-admin/metrics' : null
  const {
    data: metrics,
    loading: metricsLoading,
    error: metricsError,
    lastFetchedAt: metricsFetchedAt,
    isValidating: metricsValidating,
  } = usePageData<SuperAdminMetrics>(metricsPath)
  const usersStats = metrics ?? null

  if (entitlementsLoading) {
    return <Loading text="Checking access…" />
  }
  if (!isSuperAdmin) {
    // Deliberate 404 obfuscation — see the file docstring. We don't want
    // to advertise that a privileged surface exists here, so the copy
    // matches what an unknown route would render. Visual treatment uses
    // the same EditorialErrorState as App.tsx's NotFoundPage so the two
    // surfaces are indistinguishable to a probing visitor.
    return (
      <EditorialErrorState
        eyebrow="404 · not found"
        mascot={NOT_FOUND_GUIDE}
        headline={
          <>
            We can't find <em>that page</em>.
          </>
        }
        lead="No page of the console has this address. It may have moved or been renamed."
        primary={{ href: '/dashboard', label: 'Back to dashboard' }}
        secondary={{
          href: 'https://kensaur.us/mushi-mushi/docs/',
          label: 'Open docs',
          external: true,
        }}
      />
    )
  }

  const users = usersData?.users ?? []
  const mostReports = Math.max(0, ...users.map((u) => u.reports_last_30d ?? 0))
  const nextCursor = usersData?.next_cursor ?? null
  const pageStart = cursorStack.length * USERS_PAGE_SIZE + 1

  return (
    <div className={PAGE_CONTENT_STACK} data-testid="mushi-page-users">
      <div className={TOP_LINE_CLASS.page}>
      <PageHeaderBar
        strip={null}
        title="All users"
        helpTitle={copy?.help?.title ?? 'About all users'}
        helpWhatIsIt={copy?.help?.whatIsIt ?? 'A full list of every Mushi Mushi account — visible only to operators — showing signup date, plan, and recent activity.'}
        helpUseCases={copy?.help?.useCases ?? [
          'Look up a specific user to check their plan or recent activity',
          'See how many new users signed up this week',
          'Find accounts that signed up but never submitted a report',
        ]}
        helpHowToUse={copy?.help?.howToUse ?? 'Search by email or filter by plan. Click any row for the full user detail. This page is only visible to super-admins.'}
      >
        <Btn kind="bring" glyph="refresh" variant="ghost" size="sm" onClick={reloadUsers}>
          Refresh
        </Btn>
      </PageHeaderBar>
      </div>

      <div data-first-section="">
      <PanelGroup>
      <PagePosture
        slots={[
          {
            priority: POSTURE_PRIORITY.heroOrSnapshot,
            children: (
              <UsersSnapshotStrip
                stats={usersStats}
                fetchedAt={metricsFetchedAt}
                isValidating={metricsValidating}
                loading={metricsLoading}
                error={metricsError}
              />
            ),
          },
        ]}
      />

      <Section
        title="Everyone"
      >
        <div className="mb-3 flex min-w-0 flex-wrap items-center gap-2">
          <Input
            placeholder="Find a person by e-mail…"
            aria-label="Find a person by e-mail"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="h-8 text-sm! max-sm:min-h-10"
            containerClassName="min-w-36 flex-1 sm:max-w-80"
          />
          <FilterSelect
            label="plans"
            aria-label="Plan"
            value={planFilter}
            options={PLAN_FILTERS}
            optionLabel={(o) => PLAN_FILTER_LABEL[o as PlanFilter]}
            onChange={(e) => setPlanFilter(e.target.value)}
          />
        </div>

        {usersError ? (
          <ErrorAlert message={usersError} onRetry={reloadUsers} />
        ) : usersLoading && users.length === 0 ? (
          <TableSkeleton rows={8} columns={7} showFilters={false} />
        ) : users.length === 0 ? (
          <EmptyState
            title={debouncedSearch || planFilter ? 'Nobody matches' : 'No accounts yet'}
            description={debouncedSearch || planFilter ? 'Clear the search or choose another plan.' : 'A person shows here as soon as they sign up.'}
          />
        ) : phone ? (
          // Seven columns do not fit a phone: who it is, their plan and their last visit; the row opens the rest.
          <ul className="list-none divide-y divide-rule-subtle p-0" aria-label="Users">
            {users.map((u) => (
              <li key={u.user_id}>
                <button
                  type="button"
                  onClick={() => setSelectedUserId(u.user_id)}
                  className="flex min-h-11 w-full min-w-0 items-center gap-3 rounded-sm py-2 text-left hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/50"
                >
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="flex flex-wrap items-center gap-x-2 text-sm font-medium text-fg">
                      <span className="min-w-0 wrap-anywhere">{u.email ?? <em className="font-normal text-fg-secondary">no email</em>}</span>
                      {u.role === 'super_admin' ? <Badge>operator</Badge> : null}
                    </span>
                    <span className="flex flex-wrap gap-x-3 text-xs text-fg-secondary">
                      <span>{planLabel(u.current_plan)}</span>
                      <span>{u.last_sign_in_at ? <>Signed in <RelativeTime value={u.last_sign_in_at} /></> : 'Never signed in'}</span>
                    </span>
                  </span>
                  <IconChevronRight className="h-4 w-4 shrink-0 text-fg-secondary" />
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <div className="overflow-x-auto -mx-4 md:mx-0">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Email</th>
                  <th>Signed up</th>
                  <th>Plan</th>
                  <th className="text-right">Apps</th>
                  <th>Bug reports, 30 days</th>
                  <th>Last report</th>
                  <th>Last sign-in</th>
                </tr>
              </thead>
              <tbody>
                {users.map((u) => {
                  return (
                    <tr
                      key={u.user_id}
                      className="cursor-pointer"
                      onClick={() => setSelectedUserId(u.user_id)}
                    >
                      <td className="min-w-44">
                        <div className="flex flex-wrap items-center gap-x-2">
                          {/* The row opened by mouse only. This button bubbles to the row, so a keyboard opens it too. */}
                          <button type="button" className="-my-0.5 min-h-6 rounded-sm text-left text-fg hover:underline wrap-anywhere" aria-label={`View details for ${u.email ?? u.user_id}`}>
                            {u.email ?? <em className="text-fg-secondary">no email</em>}
                          </button>
                          {u.role === 'super_admin' && (
                            <Badge>operator</Badge>
                          )}
                        </div>
                      </td>
                      <td className="whitespace-nowrap text-fg-secondary">
                        <RelativeTime value={u.signed_up_at} />
                      </td>
                      <td>
                        <span className={planLabel(u.current_plan) === 'Free' ? 'text-fg-secondary' : 'font-semibold text-fg'}>{planLabel(u.current_plan)}</span>
                      </td>
                      <td className="text-right tabular-nums">{u.project_count ?? 0}</td>
                      <td className="whitespace-nowrap"><BarCell value={u.reports_last_30d ?? 0} max={mostReports} text={u.reports_last_30d ?? 0} /></td>
                      <td className="whitespace-nowrap text-fg-secondary">
                        {u.last_report_at ? <RelativeTime value={u.last_report_at} /> : <span className="text-fg-secondary">—</span>}
                      </td>
                      <td className="whitespace-nowrap text-fg-secondary">
                        {u.last_sign_in_at ? <RelativeTime value={u.last_sign_in_at} /> : <span className="text-fg-secondary">never</span>}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}

        {users.length > 0 && (cursorStack.length > 0 || nextCursor) && (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-fg-secondary">
            <span className="tabular-nums">
              Showing users {pageStart}–{pageStart + users.length - 1}
              {nextCursor ? ', newest first. Older signups are on the next page.' : ', newest first. This is the last page.'}
            </span>
            <div className="flex gap-1">
              <Btn kind="open" glyph="none"
                size="sm"
                variant="ghost"
                disabled={cursorStack.length === 0 || usersLoading}
                onClick={() => setCursorStack((stack) => stack.slice(0, -1))}
              >
                Newer
              </Btn>
              <Btn kind="open" glyph="none"
                size="sm"
                variant="ghost"
                disabled={!nextCursor || usersLoading}
                onClick={() => {
                  if (nextCursor) setCursorStack((stack) => [...stack, nextCursor])
                }}
              >
                Older
              </Btn>
            </div>
          </div>
        )}
      </Section>
      <UsersReadout fetchedAt={metricsFetchedAt} isValidating={metricsValidating} />
      </PanelGroup>
      </div>

      {selectedUserId && (
        <UserDetailDrawer
          userId={selectedUserId}
          onClose={() => setSelectedUserId(null)}
        />
      )}
    </div>
  )
}

function UserDetailDrawer({ userId, onClose }: { userId: string; onClose: () => void }) {
  const [detail, setDetail] = useState<UserDetail | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const handleClose = useCallback(onClose, [onClose])

  // Dismiss on Escape
  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') handleClose()
    }
    document.addEventListener('keydown', handleKey)
    return () => document.removeEventListener('keydown', handleKey)
  }, [handleClose])

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(null)
    apiFetch<UserDetail>(`/v1/super-admin/users/${userId}`).then((res) => {
      if (cancelled) return
      if (!res.ok || !res.data) {
        setError(res.error?.message ?? 'Failed to load user detail')
      } else {
        setDetail(res.data)
      }
      setLoading(false)
    })
    return () => {
      cancelled = true
    }
  }, [userId])

  const drawerLabel = detail?.user.email
    ? `User detail — ${detail.user.email}`
    : 'User detail'

  return (
    <Drawer
      open
      onClose={handleClose}
      title="User detail"
      ariaLabel={drawerLabel}
      width="lg"
    >
      <div className="p-5 space-y-5">
          {loading ? (
            <Loading text="Loading user…" />
          ) : error ? (
            <ErrorAlert message={error} />
          ) : detail ? (
            <>
              <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-sm">
                <Fact label="Email" wide>{detail.user.email ?? '—'}</Fact>
                <div className="col-span-2 min-w-0"><IdField label="User ID" value={detail.user.user_id} full tone="id" /></div>
                <Fact label="Signed up"><RelativeTime value={detail.user.signed_up_at} /></Fact>
                <Fact label="Last sign-in">{detail.user.last_sign_in_at ? <RelativeTime value={detail.user.last_sign_in_at} /> : 'never'}</Fact>
                <Fact label="Current plan">{planLabel(detail.user.current_plan)}</Fact>
                <Fact label="Signup plan">{detail.user.signup_plan ?? '—'}</Fact>
              </dl>

              <DetailList title="Apps" count={detail.projects.length} empty="No apps yet.">
                {detail.projects.map((p) => (
                  <li key={p.id} className="flex items-baseline justify-between gap-3 py-2">
                    <div className="min-w-0">
                      <div className="font-medium text-fg wrap-anywhere">{p.name}</div>
                      <code className="font-mono text-xs text-fg-secondary wrap-anywhere">{p.slug}</code>
                    </div>
                    <div className="shrink-0 text-right">
                      <div>{planLabel(p.plan_tier)}</div>
                      <div className="text-xs text-fg-secondary"><RelativeTime value={p.created_at} /></div>
                    </div>
                  </li>
                ))}
              </DetailList>

              <DetailList title="Subscriptions" count={detail.subscriptions.length} empty="No paid subscriptions.">
                {detail.subscriptions.map((s) => (
                  <li key={s.id} className="flex items-baseline justify-between gap-3 py-2">
                    <div>
                      <span className="font-medium text-fg">{planLabel(s.plan_id)}</span>
                      <span className="ml-2 text-xs text-fg-secondary">{s.status}</span>
                    </div>
                    <div className="text-right text-xs text-fg-secondary">
                      {s.cancel_at_period_end ? 'ends' : 'renews'} <RelativeTime value={s.current_period_end} />
                      {s.cancel_at_period_end && <div className="text-warn">cancel scheduled</div>}
                    </div>
                  </li>
                ))}
              </DetailList>

              <DetailList title="Recent reports" count={detail.recent_reports.length} empty="No reports filed yet.">
                {detail.recent_reports.map((r) => (
                  <li key={r.id} className="flex items-baseline justify-between gap-3 py-2">
                    <span className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-0.5 text-fg">
                      {categoryLabel(r.category)}
                      {r.severity ? <SeverityPill severity={r.severity} /> : null}
                      <StatusPill status={reportRunStatus(r.status)} label={statusLabel(r.status)} strike={false} />
                    </span>
                    <span className="shrink-0 text-xs text-fg-secondary"><RelativeTime value={r.created_at} /></span>
                  </li>
                ))}
              </DetailList>
            </>
          ) : null}
      </div>
    </Drawer>
  )
}

function Fact({ label, wide = false, children }: { label: string; wide?: boolean; children: ReactNode }) {
  return (
    <div className={`min-w-0 ${wide ? 'col-span-2' : ''}`}>
      <dt className="text-xs font-semibold text-fg-secondary">{label}</dt>
      <dd className="text-fg wrap-anywhere">{children}</dd>
    </div>
  )
}

/** One list in the drawer: a title with its count and plain rows, not a box per item. */
function DetailList({ title, count, empty, children }: { title: string; count: number; empty: string; children: ReactNode }) {
  return (
    <section className="border-t border-edge-subtle pt-4 text-sm">
      <h3 className="font-semibold text-fg">{title} ({count})</h3>
      {count === 0 ? <p className="mt-1 text-fg-secondary">{empty}</p> : <ul className="divide-y divide-edge-subtle">{children}</ul>}
    </section>
  )
}
