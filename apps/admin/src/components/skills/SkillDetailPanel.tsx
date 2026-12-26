/**
 * One skill on Agent skills: what it does, and the form that starts it on a bug.
 * Beside the catalog on a wide screen, in a drawer on a narrow one.
 */

import { Link } from 'react-router-dom'
import { IconClose } from '../icons'
import { useEntitlements } from '../../lib/useEntitlements'
import { SurfacePanel, HelpBanner, Btn } from '../ui'
import { getSkillCategoryMeta } from '../skill-pipeline/skillCategoryMeta'
import { ReportPicker, type PickableReport } from '../reports/ReportPicker'
import { skillDisplayName } from '../../lib/skillDisplay'
import type { AgentSkill, CloudReadiness } from './skillPipelineTypes'

export function SkillDetailPanel({
  selected,
  projectId,
  report,
  setReport,
  mode,
  setMode,
  cloudReadiness,
  startingSlug,
  onClose,
  onStartPipeline,
  embedded = false,
}: {
  selected: AgentSkill
  projectId: string | null
  /** The bug the skill works on, picked by title (never a pasted id). */
  report: PickableReport | null
  setReport: (v: PickableReport | null) => void
  mode: 'handoff' | 'cloud'
  setMode: (v: 'handoff' | 'cloud') => void
  cloudReadiness: CloudReadiness | null | undefined
  startingSlug: string | null
  onClose: () => void
  onStartPipeline: () => void
  /** When true, renders without SurfacePanel wrapper (inside Drawer). */
  embedded?: boolean
}) {
  const meta = getSkillCategoryMeta(selected.category)
  const { canEditProject } = useEntitlements()
  const body = (
    <>
      <div className="flex items-start gap-2.5">
        <div className="min-w-0 flex-1">
          <p className="flex items-center gap-1.5 text-xs font-medium text-fg-secondary"><meta.Icon size={13} />{meta.label}</p>
          <h2 className="text-base font-semibold text-fg">{skillDisplayName(selected)}</h2>
          {/* The detail always names the slug: it is what a person types to run the skill. */}
          {selected.slug.trim().toLowerCase() !== skillDisplayName(selected).trim().toLowerCase() ? (
            <p className="text-xs font-mono text-fg-muted">{selected.slug}</p>
          ) : null}
        </div>
        {!embedded ? (
          <Btn kind="quiet"
            type="button"
            variant="ghost"
            size="sm"
            onClick={onClose}
            className="flex-shrink-0"
            aria-label="Close skill details"
          >
            <IconClose size={14} />
          </Btn>
        ) : null}
      </div>
      <p className="text-sm text-fg-secondary">{selected.description}</p>

      {selected.body_md ? (
        <details className="text-xs text-fg-muted">
          <summary className="cursor-pointer font-semibold text-fg">SKILL.md preview</summary>
          <pre className="mushi-code-block mushi-code-body mt-2 max-h-48 overflow-y-auto whitespace-pre-wrap font-mono text-xs rounded-lg p-2 border border-edge-subtle">
            {selected.body_md.slice(0, 4000)}
            {selected.body_md.length > 4000 ? '\n…' : ''}
          </pre>
        </details>
      ) : null}

      {selected.chain_slugs?.length > 0 ? (
        <div>
          <p className="text-xs font-semibold text-fg mb-1">Chain ({selected.chain_slugs.length} steps)</p>
          <div className="flex flex-col gap-1">
            {selected.chain_slugs.map((s, i) => (
              <span key={s} className="text-sm text-fg-secondary">
                {i + 1}. {skillDisplayName({ slug: s })}
              </span>
            ))}
          </div>
        </div>
      ) : null}

      {canEditProject ? <div className="border-t border-rule-subtle pt-3 flex flex-col gap-2">
        <div className="flex items-center justify-between">
          <p className="text-xs font-semibold text-fg">Apply to a report</p>
          <Link to="/reports" className="text-xs text-accent-foreground hover:text-accent underline underline-offset-2 motion-safe:transition-opacity">Browse reports →</Link>
        </div>
        <ReportPicker label="Bug (optional: gives the agent the exact bug)" value={report} onChange={setReport} limit={5} />
        <div className="space-y-1">
          <label className="text-xs text-fg-muted" htmlFor={embedded ? 'skill-mode-drawer' : 'skill-mode'}>Mode</label>
          <select
            id={embedded ? 'skill-mode-drawer' : 'skill-mode'}
            value={mode}
            onChange={(e) => setMode(e.target.value as 'handoff' | 'cloud')}
            className="input w-full min-w-0 text-xs"
            aria-label="Pipeline mode"
          >
            <option value="handoff">In your editor: copy the packet</option>
            <option value="cloud" disabled={!cloudReadiness?.cloudReady}>
              Cursor Cloud: each step starts itself
            </option>
          </select>
        </div>
        {mode === 'cloud' && cloudReadiness && !cloudReadiness.cloudReady ? (
          <HelpBanner tone="neutral" className="rounded-lg">
            Cloud mode needs a Cursor API key and GitHub repo URL.{' '}
            <Link to="/integrations/config#platform-card-cursor_cloud" className="text-accent-foreground hover:text-accent underline underline-offset-2 motion-safe:transition-opacity">
              Open Integrations → Cursor Cloud
            </Link>
            {!cloudReadiness.githubRepoConfigured ? (
              <>
                {' '}and{' '}
                <Link to="/integrations/config#platform-card-github" className="text-accent-foreground hover:text-accent underline underline-offset-2 motion-safe:transition-opacity">
                  GitHub repo
                </Link>
              </>
            ) : null}
          </HelpBanner>
        ) : null}
        <Btn kind="run"
          type="button"
          variant="primary"
          size="sm"
          onClick={onStartPipeline}
          disabled={
            startingSlug === selected.slug ||
            !projectId ||
            (mode === 'cloud' && !cloudReadiness?.cloudReady)
          }
        >
          {startingSlug === selected.slug ? 'Starting…' : mode === 'cloud' ? 'Start cloud pipeline' : 'Start pipeline'}
        </Btn>
      </div> : null}
    </>
  )

  if (embedded) {
    return <div className="flex flex-col gap-3">{body}</div>
  }

  return (
    <SurfacePanel className="w-full lg:w-80 flex-shrink-0 pt-4 flex flex-col gap-3">
      {body}
    </SurfacePanel>
  )
}
