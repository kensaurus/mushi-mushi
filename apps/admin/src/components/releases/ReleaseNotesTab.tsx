/**
 * FILE: apps/admin/src/components/releases/ReleaseNotesTab.tsx
 * PURPOSE: What this release says: how many fixes and for how many people as
 *          figures, the fixes by severity as one bar, the notes to write (or
 *          read as your users will), and the fixes by name.
 */

import { useState } from 'react'
import { Link } from 'react-router-dom'
import { severityTone } from '../../lib/chipTone'
import { severityMix, worstFirst, type FixedReport, type SeverityKey } from '../../lib/releaseDrawerView'
import { IconDiff, IconEye, IconMembers, IconPencil } from '../icons'
import { Btn, ProseBlock, SegmentedControl, SeverityPill, Skeleton } from '../ui'
import { BrandName, modelBrand } from '../ui/titleIcons'

const SEVERITY_FILL: Record<SeverityKey, string> = {
  critical: 'bg-danger',
  high: 'bg-warn',
  medium: 'bg-sev-medium',
  low: 'bg-ok',
  unscored: 'bg-surface-overlay',
}

const FIRST_FIXES = 5

interface Props {
  releaseId: string
  draft: boolean
  loading: boolean
  body: string
  onBody: (next: string) => void
  /** The plain list of the fixes, offered when the draft has no text. */
  plainBody: string | null
  fixCount: number
  fixes: readonly FixedReport[]
  peopleCount: number
  onPeople: () => void
  ai: { model: string | null; edited: boolean } | null
  canEdit: boolean
}

export function ReleaseNotesTab({ releaseId, draft, loading, body, onBody, plainBody, fixCount, fixes, peopleCount, onPeople, ai, canEdit }: Props) {
  const [view, setView] = useState<'write' | 'read'>('write')
  const empty = !body.trim()
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-x-6 gap-y-2">
        <Figure icon={<IconDiff size={16} />} value={fixCount} label={fixCount === 1 ? 'fix' : 'fixes'} />
        <button type="button" onClick={onPeople} className="rounded-sm text-left hover:underline focus-visible:ring-2 focus-visible:ring-focus focus-visible:outline-none">
          <Figure icon={<IconMembers size={16} />} value={peopleCount} label={draft ? 'to tell' : peopleCount === 1 ? 'person' : 'people'} />
        </button>
        <SeverityBar fixes={fixes} />
      </div>

      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          {draft ? (
            <SegmentedControl<'write' | 'read'>
              ariaLabel="Release notes"
              size="sm"
              value={view}
              options={[
                { id: 'write', label: 'Write', icon: <IconPencil size={14} /> },
                { id: 'read', label: 'As your users see it', icon: <IconEye size={14} /> },
              ]}
              onChange={setView}
            />
          ) : (
            <h3 className="text-xs font-semibold text-fg-secondary">Release notes</h3>
          )}
          {ai && !empty && (
            <span className="text-xs text-fg-secondary" data-ai-generated="true" data-testid="release-ai-drafted" title={ai.model ? `Model: ${ai.model}` : undefined}>
              <BrandName brand={modelBrand(ai.model)} size={14}>{ai.edited ? 'Drafted with AI, edited by a person' : 'Drafted with AI'}</BrandName>
            </span>
          )}
        </div>

        {loading ? (
          <Skeleton className="h-40 w-full" />
        ) : draft && view === 'write' ? (
          <>
            {empty && plainBody && canEdit && (
              <div className="ci-rise flex flex-wrap items-center justify-between gap-2 border-l-2 border-st-waiting pl-2.5 text-xs text-fg" data-testid="release-notes-empty">
                <span>No text yet.</span>
                <Btn kind="bring" glyph="edit" size="sm" variant="primary" onClick={() => onBody(plainBody)}>Start from the {fixCount} fixes</Btn>
              </div>
            )}
            <textarea
              id={`notes-${releaseId}`}
              aria-label="Release notes (Markdown)"
              value={body}
              readOnly={!canEdit}
              placeholder="What got better for the people who use your app?"
              onChange={(e) => onBody(e.target.value)}
              className={`${empty ? 'h-28' : 'h-56'} w-full resize-y rounded-sm border border-edge-subtle bg-surface px-3 py-2 font-mono text-sm text-fg focus-visible:ring-2 focus-visible:ring-focus focus-visible:outline-none`}
            />
          </>
        ) : empty ? (
          <p className="text-xs text-fg-muted">No text yet.</p>
        ) : (
          <div className="ci-rise max-h-96 overflow-y-auto" data-testid="release-notes-read">
            <ProseBlock value={body} mode="markdown" />
          </div>
        )}
      </div>

      <FixList fixes={fixes} />
    </div>
  )
}

function Figure({ icon, value, label }: { icon: React.ReactNode; value: number; label: string }) {
  return (
    <span className="inline-flex items-baseline gap-1.5">
      <span aria-hidden className="self-center text-fg-muted">{icon}</span>
      <span className="text-lg leading-none font-semibold text-fg tabular-nums">{value}</span>
      <span className="text-xs text-fg-secondary">{label}</span>
    </span>
  )
}

/** The fixes as one bar, worst first, with a count and a shape for each severity. */
function SeverityBar({ fixes }: { fixes: readonly FixedReport[] }) {
  const mix = severityMix(fixes)
  if (mix.length === 0) return null
  return (
    <div className="min-w-48 flex-1 space-y-1" data-testid="release-severity-bar">
      <div className="flex h-2 gap-px overflow-hidden rounded-sm" aria-hidden>
        {mix.map((m, i) => (
          <span key={m.severity} className={`ci-grow-x ${SEVERITY_FILL[m.severity]}`} style={{ flexGrow: m.count, animationDelay: `${i * 60}ms` }} />
        ))}
      </div>
      <ul role="list" className="flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-fg-secondary">
        {mix.map((m) => (
          <li key={m.severity} className="inline-flex items-center gap-1">
            <span className="font-semibold text-fg tabular-nums">{m.count}</span>
            <SeverityPill severity={m.severity === 'unscored' ? null : m.severity} />
            {m.severity === 'unscored' && <span className="sr-only">{severityTone(null).label}</span>}
          </li>
        ))}
      </ul>
    </div>
  )
}

function FixList({ fixes }: { fixes: readonly FixedReport[] }) {
  const [all, setAll] = useState(false)
  if (fixes.length === 0) return null
  const sorted = worstFirst(fixes)
  const shown = all ? sorted : sorted.slice(0, FIRST_FIXES)
  return (
    <div className="space-y-1">
      <h3 className="text-xs font-semibold text-fg-secondary">What it fixes</h3>
      <ul role="list" className="divide-y divide-rule-subtle border-y border-rule-subtle" data-testid="release-fixes">
        {shown.map((f) => (
          <li key={f.id} className="flex min-w-0 items-center gap-2 py-1.5 text-xs">
            <span className="w-14 shrink-0"><SeverityPill severity={f.severity} short /></span>
            <Link to={`/reports/${f.id}`} className="min-w-0 truncate text-fg hover:underline" title={f.title}>{f.title}</Link>
          </li>
        ))}
      </ul>
      {fixes.length > FIRST_FIXES && (
        <Btn kind="open" glyph="down" size="sm" variant="ghost" aria-expanded={all} onClick={() => setAll((v) => !v)}>
          {all ? 'Show fewer' : `Show all ${fixes.length}`}
        </Btn>
      )}
    </div>
  )
}
