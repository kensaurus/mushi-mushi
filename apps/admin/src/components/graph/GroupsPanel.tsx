import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { apiFetch } from '../../lib/supabase'
import { usePageData } from '../../lib/usePageData'
import { useToast } from '../../lib/toast'
import { Card, Btn, ErrorAlert, Badge, RelativeTime } from '../ui'
import { Modal } from '../Modal'
import { TableSkeleton } from '../skeletons/TableSkeleton'

interface ReportGroup {
  id: string
  project_id: string
  title: string | null
  canonical_report_id: string | null
  report_count: number
  created_at: string
  updated_at: string
  reports?: Array<{
    id: string
    summary: string | null
    severity: string | null
    category: string | null
    status: string
    created_at: string
  }>
}

import { severityChipTone } from '../../lib/chipTone'
import { reportGroupCategory, reportGroupLabel, reportGroupSeverity } from '../../lib/reportGroupDisplay'
import { shortGroupName } from './groupName'
import { apiErrorMessage } from '../../lib/humanizeApiError'

export function GroupsPanel() {
  const toast = useToast()
  const { data, loading, error, reload } = usePageData<{ groups: ReportGroup[] }>('/v1/admin/groups')
  const [mergeSource, setMergeSource] = useState<ReportGroup | null>(null)
  const [mergeTarget, setMergeTarget] = useState<string>('')
  const [merging, setMerging] = useState(false)

  const groups = useMemo(
    () => [...(data?.groups ?? [])].sort((a, b) => b.report_count - a.report_count),
    [data],
  )

  async function performMerge() {
    if (!mergeSource || !mergeTarget) return
    setMerging(true)
    const res = await apiFetch(`/v1/admin/groups/${mergeSource.id}/merge`, {
      method: 'POST',
      body: JSON.stringify({ targetGroupId: mergeTarget }),
    })
    setMerging(false)
    if (res.ok) {
      toast.push({ tone: 'success', message: 'Groups merged' })
      setMergeSource(null)
      setMergeTarget('')
      reload()
    } else {
      toast.push({ tone: 'error', message: apiErrorMessage(res.error, 'The merge failed. Try again.') })
    }
  }

  const mergeCandidates = useMemo(
    () =>
      mergeSource
        ? groups.filter((g) => g.id !== mergeSource.id && g.project_id === mergeSource.project_id)
        : [],
    [groups, mergeSource],
  )

  return (
    <Card elevated className="p-3">
      <div className="flex items-center justify-between mb-2 gap-2">
        <div>
          <h3 className="text-xs font-semibold text-fg-secondary">Report groups</h3>
          <p className="text-2xs text-fg-faint">
            Reports with the same root cause. Merge two when a match was missed.
          </p>
        </div>
        {groups.length > 0 ? (
          <span className="shrink-0 whitespace-nowrap text-2xs tabular-nums text-fg-faint">{groups.length} groups</span>
        ) : null}
      </div>

      {loading ? (
        <TableSkeleton rows={5} columns={4} showFilters={false} label="Loading groups" />
      ) : error ? (
        <ErrorAlert message={error} onRetry={reload} />
      ) : groups.length === 0 ? (
        <p className="text-2xs text-fg-muted">No groups yet. They appear once a few reports are explained.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-2xs">
            <thead className="text-fg-faint">
              <tr>
                <th className="text-left font-normal px-2 py-1">Representative</th>
                <th className="text-left font-normal px-2 py-1">Severity</th>
                <th className="text-right font-normal px-2 py-1">Reports</th>
                <th className="text-left font-normal px-2 py-1">Updated</th>
                <th className="text-right font-normal px-2 py-1">Actions</th>
              </tr>
            </thead>
            <tbody>
              {groups.map((g) => {
                const severity = reportGroupSeverity(g)
                const category = reportGroupCategory(g)
                const sevTone = severityChipTone(severity ?? 'low')
                const firstReport = g.reports?.[0]
                return (
                  <tr key={g.id} className="border-t border-edge-subtle align-top">
                    <td className="px-2 py-1.5 max-w-96">
                      {/* Text walls round 3: the short name, the full title on hover and for screen readers. */}
                      <div className="text-fg-secondary line-clamp-1" title={reportGroupLabel(g)}>
                        <span aria-hidden="true">{shortGroupName(reportGroupLabel(g), 72)}</span>
                        <span className="sr-only">{reportGroupLabel(g)}</span>
                      </div>
                      {category ? (
                        <div className="text-2xs text-fg-faint font-mono mt-0.5">{category}</div>
                      ) : null}
                    </td>
                    <td className="px-2 py-1.5">
                      <Badge className={sevTone}>{severity ?? 'Not set'}</Badge>
                    </td>
                    <td className="px-2 py-1.5 text-right tabular-nums">
                      {g.report_count}
                    </td>
                    <td className="px-2 py-1.5 text-fg-muted">
                      <RelativeTime value={g.updated_at} />
                    </td>
                    <td className="px-2 py-1.5 text-right space-x-1 whitespace-nowrap">
                      {firstReport && (
                        <Link
                          to={`/reports/${firstReport.id}`}
                          className="text-accent-foreground hover:text-accent text-2xs"
                        >
                          View
                        </Link>
                      )}
                      <Btn kind="save" glyph="merge" size="sm" variant="ghost" onClick={() => setMergeSource(g)}>
                        Merge
                      </Btn>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}

      <Modal
        open={Boolean(mergeSource)}
        size="md"
        title="Merge group"
        onClose={() => setMergeSource(null)}
        dismissible={!merging}
        footer={
          <>
            <Btn kind="quiet" variant="cancel" onClick={() => setMergeSource(null)} disabled={merging}>Cancel</Btn>
            <Btn kind="save" glyph="merge" onClick={performMerge} disabled={merging || !mergeTarget} loading={merging} data-primary>
              Merge groups
            </Btn>
          </>
        }
      >
        {mergeSource && (
          <div className="space-y-3">
            {/* Text walls round 3 regression: what a merge does is a warning before a destructive action, so it stays on screen. */}
            <p className="text-xs text-fg-secondary" data-testid="graph-merge-warning">
              All {mergeSource.report_count} reports move into the destination; this group is deleted. A merge cannot be undone.
            </p>
            <p className="truncate text-2xs text-fg-muted" title={reportGroupLabel(mergeSource)}>
              From <span className="font-medium">{shortGroupName(reportGroupLabel(mergeSource), 80)}</span>
            </p>
            <div>
              <label className="text-2xs text-fg-muted block mb-1">Destination group</label>
              <select
                value={mergeTarget}
                onChange={(e) => setMergeTarget(e.target.value)}
                className="w-full bg-surface-overlay border border-edge-subtle rounded-sm px-2 py-1.5 text-2xs text-fg-secondary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-brand/40"
              >
                <option value="">— select group —</option>
                {mergeCandidates.map((c) => (
                  <option key={c.id} value={c.id}>
                    {reportGroupLabel(c).slice(0, 80)} ({c.report_count} reports)
                  </option>
                ))}
              </select>
              {mergeCandidates.length === 0 && (
                <p className="text-2xs text-warn mt-1">
                  No other groups in this project to merge into.
                </p>
              )}
            </div>
          </div>
        )}
      </Modal>
    </Card>
  )
}
