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

import { useCallback, useEffect, useMemo, useState } from 'react'
import { PAGE_CONTENT_STACK } from '../lib/pageLayout'
import { useEntitlements } from '../lib/useEntitlements'
import { apiFetch } from '../lib/supabase'
import { usePageData } from '../lib/usePageData'
import {
  Section,
  Card,
  Badge,
  Btn,
  Input,
  SelectField,
  ErrorAlert,
  EmptyState,
  Loading,
  RelativeTime,
  IdField,
} from '../components/ui'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { PagePosture, POSTURE_PRIORITY } from '../components/PagePosture'
import { Drawer } from '../components/Drawer'
import { usePageCopy } from '../lib/copy'
import { usePublishPageContext } from '../lib/pageContext'
import { EditorialErrorState } from '../components/EditorialErrorState'
import { TableSkeleton } from '../components/skeletons/TableSkeleton'
import { UsersReadout } from '../components/users/UsersReadout'
import { UsersSnapshotStrip } from '../components/users/UsersSnapshotStrip'
import { CHIP_TONE } from '../lib/chipTone'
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

const PLAN_FILTER_OPTIONS = [
  { value: '', label: 'All plans' },
  { value: 'paid', label: 'Paid (Builder+)' },
  { value: 'hobby', label: 'Free (no sub)' },
  { value: 'indie', label: 'Builder' },
  { value: 'pro', label: 'Studio' },
  { value: 'enterprise', label: 'Enterprise' },
]

function planBadgeTone(plan: string | null): {
  chipClass: string
  label: string
} {
  if (!plan || plan === 'hobby' || plan === 'free_cloud') return { chipClass: CHIP_TONE.neutral, label: 'Free' }
  if (plan === 'indie' || plan === 'starter') return { chipClass: CHIP_TONE.info, label: 'Builder' }
  if (plan === 'pro') return { chipClass: CHIP_TONE.brand, label: 'Studio' }
  if (plan === 'enterprise') return { chipClass: 'bg-editorial-vermillion-wash text-editorial-vermillion border border-editorial-vermillion/30', label: 'Enterprise' }
  return { chipClass: CHIP_TONE.neutral, label: plan }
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
        eyebrow="404 · users"
        headline={
          <>
            We can't find <em>that page</em>.
          </>
        }
        lead="The route you typed doesn't match any page in the console. It may have moved, been renamed, or never existed — head back to the dashboard or check the docs for the canonical name."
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
  const nextCursor = usersData?.next_cursor ?? null
  const pageStart = cursorStack.length * USERS_PAGE_SIZE + 1

  return (
    <div className={PAGE_CONTENT_STACK} data-testid="mushi-page-users">
      <PageHeaderBar
        title="All users"

        helpTitle={copy?.help?.title ?? 'About all users'}
        helpWhatIsIt={copy?.help?.whatIsIt ?? 'A full list of every Mushi Mushi account — visible only to operators — showing signup date, plan, and recent activity.'}
        helpUseCases={copy?.help?.useCases ?? [
          'Look up a specific user to check their plan or recent activity',
          'See how many new users signed up this week',
          'Find accounts that signed up but never submitted a report',
        ]}
        helpHowToUse={copy?.help?.howToUse ?? 'Search by email or filter by plan. Click any row for the full user detail. This page is only visible to super-admins.'}
      />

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
          {
            priority: POSTURE_PRIORITY.guide,
            children: (
              <UsersReadout
                stats={usersStats}
                fetchedAt={metricsFetchedAt}
                isValidating={metricsValidating}
              />
            ),
          },
        ]}
      />

      <Section
        title="Directory"
        action={
          <Btn kind="bring" glyph="refresh" variant="ghost" size="sm" onClick={reloadUsers}>
            Refresh
          </Btn>
        }
      >
        <div className="flex flex-col md:flex-row gap-3 mb-4">
          <Input
            label="Search by email"
            placeholder="alice@…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            containerClassName="md:flex-1"
          />
          <SelectField
            label="Plan"
            value={planFilter}
            onChange={(e) => setPlanFilter(e.target.value)}
            className="md:w-56"
          >
            {PLAN_FILTER_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </SelectField>
        </div>

        {usersError ? (
          <ErrorAlert message={usersError} onRetry={reloadUsers} />
        ) : usersLoading && users.length === 0 ? (
          <TableSkeleton rows={8} columns={7} showFilters={false} />
        ) : users.length === 0 ? (
          <EmptyState
            title="No matching users"
            description="Try clearing the search or switching the plan filter."
          />
        ) : (
          <div className="overflow-x-auto -mx-4 md:mx-0">
            <table className="w-full text-sm">
              <thead className="text-xs uppercase text-fg-muted text-left">
                <tr className="border-b border-edge/60">
                  <th className="px-3 py-2 font-medium">Email</th>
                  <th className="px-3 py-2 font-medium">Signed up</th>
                  <th className="px-3 py-2 font-medium">Plan</th>
                  <th className="px-3 py-2 font-medium text-right">Projects</th>
                  <th className="px-3 py-2 font-medium text-right">Reports · 30d</th>
                  <th className="px-3 py-2 font-medium">Last report</th>
                  <th className="px-3 py-2 font-medium">Last sign-in</th>
                </tr>
              </thead>
              <tbody>
                {users.map((u) => {
                  const tone = planBadgeTone(u.current_plan)
                  return (
                    <tr
                      key={u.user_id}
                      className="group border-b border-edge/40 hover:bg-surface-raised cursor-pointer transition-opacity"
                      onClick={() => setSelectedUserId(u.user_id)}
                      aria-label={`View details for ${u.email ?? u.user_id}`}
                    >
                      <td className="px-3 py-2.5">
                        <div className="flex items-center gap-2">
                          <span className="text-fg">{u.email ?? <em className="text-fg-faint">no email</em>}</span>
                          {u.role === 'super_admin' && (
                            <Badge>operator</Badge>
                          )}
                        </div>
                      </td>
                      <td className="px-3 py-2.5 text-fg-muted">
                        <RelativeTime value={u.signed_up_at} />
                      </td>
                      <td className="px-3 py-2.5">
                        <Badge className={tone.chipClass}>{tone.label}</Badge>
                      </td>
                      <td className="px-3 py-2.5 text-right tabular-nums">{u.project_count ?? 0}</td>
                      <td className="px-3 py-2.5 text-right tabular-nums">{u.reports_last_30d ?? 0}</td>
                      <td className="px-3 py-2.5 text-fg-muted">
                        {u.last_report_at ? <RelativeTime value={u.last_report_at} /> : <span className="text-fg-faint">—</span>}
                      </td>
                      <td className="px-3 py-2.5 text-fg-muted">
                        {u.last_sign_in_at ? <RelativeTime value={u.last_sign_in_at} /> : <span className="text-fg-faint">never</span>}
                      </td>
                      <td className="px-2 py-2.5 w-6">
                        <span className="text-fg-faint opacity-0 group-hover:opacity-100 transition-opacity text-xs" aria-hidden>→</span>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}

        {users.length > 0 && (cursorStack.length > 0 || nextCursor) && (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-2xs text-fg-muted">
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
              <Card className="space-y-3">
                <div>
                  <div className="text-2xs text-fg-secondary font-semibold">Email</div>
                  <div className="text-base text-fg">{detail.user.email ?? '—'}</div>
                </div>
                <IdField label="User ID" value={detail.user.user_id} full tone="id" />
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <div className="text-2xs text-fg-secondary font-semibold">Signed up</div>
                    <div className="text-sm text-fg"><RelativeTime value={detail.user.signed_up_at} /></div>
                  </div>
                  <div>
                    <div className="text-2xs text-fg-secondary font-semibold">Last sign-in</div>
                    <div className="text-sm text-fg">
                      {detail.user.last_sign_in_at ? <RelativeTime value={detail.user.last_sign_in_at} /> : '—'}
                    </div>
                  </div>
                  <div>
                    <div className="text-2xs text-fg-secondary font-semibold">Current plan</div>
                    <div className="text-sm text-fg">{planBadgeTone(detail.user.current_plan).label}</div>
                  </div>
                  <div>
                    <div className="text-2xs text-fg-secondary font-semibold">Signup plan</div>
                    <div className="text-sm text-fg">{detail.user.signup_plan ?? '—'}</div>
                  </div>
                </div>
              </Card>

              <Section title={`Projects (${detail.projects.length})`}>
                {detail.projects.length === 0 ? (
                  <p className="text-sm text-fg-muted">No projects yet.</p>
                ) : (
                  <div className="space-y-2">
                    {detail.projects.map((p) => (
                      <Card key={p.id} className="text-sm">
                        <div className="flex justify-between gap-3">
                          <div>
                            <div className="font-medium text-fg">{p.name}</div>
                            <div className="text-2xs text-fg-muted font-mono">{p.slug}</div>
                          </div>
                          <div className="text-right">
                            <Badge>{p.plan_tier ?? 'free'}</Badge>
                            <div className="text-2xs text-fg-muted mt-1">
                              <RelativeTime value={p.created_at} />
                            </div>
                          </div>
                        </div>
                      </Card>
                    ))}
                  </div>
                )}
              </Section>

              <Section title={`Subscriptions (${detail.subscriptions.length})`}>
                {detail.subscriptions.length === 0 ? (
                  <p className="text-sm text-fg-muted">No paid subscriptions.</p>
                ) : (
                  <div className="space-y-2">
                    {detail.subscriptions.map((s) => (
                      <Card key={s.id} className="text-sm flex justify-between">
                        <div>
                          <Badge className={planBadgeTone(s.plan_id).chipClass}>
                            {planBadgeTone(s.plan_id).label}
                          </Badge>
                          <span className="ml-2 text-fg-muted text-2xs">{s.status}</span>
                        </div>
                        <div className="text-2xs text-fg-muted text-right">
                          renews <RelativeTime value={s.current_period_end} />
                          {s.cancel_at_period_end && <div className="text-warn">cancel scheduled</div>}
                        </div>
                      </Card>
                    ))}
                  </div>
                )}
              </Section>

              <Section title={`Recent reports (${detail.recent_reports.length})`}>
                {detail.recent_reports.length === 0 ? (
                  <p className="text-sm text-fg-muted">No reports filed yet.</p>
                ) : (
                  <ul className="space-y-1.5">
                    {detail.recent_reports.map((r) => (
                      <li key={r.id} className="text-2xs flex justify-between border-b border-edge/30 pb-1.5">
                        <div className="flex items-center gap-2">
                          <Badge>{r.category}</Badge>
                          {r.severity && <Badge tone="warn">{r.severity}</Badge>}
                          <span className="text-fg-muted">{r.status}</span>
                        </div>
                        <RelativeTime value={r.created_at} />
                      </li>
                    ))}
                  </ul>
                )}
              </Section>
            </>
          ) : null}
      </div>
    </Drawer>
  )
}
