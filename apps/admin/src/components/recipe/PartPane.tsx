/**
 * FILE: apps/admin/src/components/recipe/PartPane.tsx
 * PURPOSE: The part of the app in hand (App blueprint): its state and why, the page that owns it, how it is
 *          checked, and what Mushi Mushi read about it (tables, builds, deploy targets, variable names).
 *          A part that was never judged says so; it never reads "nothing to fix". Automated checks,
 *          environment variables and pages can be changed from here (RecipeChangeDrawer).
 */

import { useState } from 'react'
import type { RecipeElementDetail, RecipeElementSummary } from '../../lib/recipeTypes'
import { usePageData } from '../../lib/usePageData'
import { StatusPill } from '../signal/StatusMark'
import { PanePart } from '../split/PanePart'
import { PanelSkeleton } from '../skeletons/PanelSkeleton'
import { Btn, ErrorAlert } from '../ui'
import { Details } from '../ui/Details'
import { HelpNote } from '../ui/HelpNote'
import { formatRelative } from '../ui/metrics'
import { hasChangeForm, RecipeChangeDrawer } from './RecipeChangeDrawer'
import { RecipeDetailValue } from './RecipeDetailValue'
import { detailWithoutView, ELEMENT_VIEW_TITLE, pickElementView, RecipeElementView } from './RecipeElementViews'
import { RecipeLinkList } from './RecipeLinks'
import {
  classifyLinkTarget,
  describeLastChecked,
  ELEMENT_CHECKED_BY,
  elementStateMeta,
  factLabel,
  formatFactValue,
  partStatus,
  problemCountText,
  reasonAfterState,
  uncheckedFact,
} from './recipeState'

export function PartPane({ projectId, element, mayChange = true }: { projectId: string; element: RecipeElementSummary; /** False for a viewer. */ mayChange?: boolean }) {
  const [changing, setChanging] = useState(false)
  const path = `/v1/admin/projects/${projectId}/recipe/elements/${encodeURIComponent(element.key)}`
  const { data, loading, error, reload } = usePageData<RecipeElementDetail>(path)
  const view = pickElementView(data?.detail)
  const rest = data ? (view ? detailWithoutView(data.detail) : data.detail) : {}

  const meta = elementStateMeta(element.state, element.lastCheckedAt)
  const checked = describeLastChecked(element.lastCheckedAt, formatRelative, element.state)
  const judged = meta.state === 'ok' || meta.state === 'drift'
  const n = element.findingsCount
  const changeKey = mayChange && hasChangeForm(element.key) ? element.key : null

  // The design system has its own page, whatever the server names.
  const links = element.key === 'design' && !element.links.some((l) => l.to.startsWith('/design')) ? [...element.links, { label: 'Matching colors and sizes', to: '/design' }] : element.links
  const owner = links.find((l) => classifyLinkTarget(l.to) === 'internal')
  const others = links.filter((l) => l !== owner)

  const facts = Object.entries(element.facts ?? {})
  // A never-judged part's zero facts are not measurements: one line names them.
  const known = facts.filter(([, v]) => !uncheckedFact(meta.state, v))
  const unknown = facts.filter(([, v]) => uncheckedFact(meta.state, v)).map(([k]) => factLabel(k))

  return (
    <article className="flex min-w-0 flex-col gap-4" data-testid="recipe-part" data-element={element.key} data-state={meta.state}>
      <header className="flex min-w-0 flex-col gap-1.5">
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-fg-secondary">
          <StatusPill status={partStatus(meta.state)} label={meta.label} />
          <span title={checked.title}>{checked.text}</span>
          {judged ? <span>{problemCountText(meta.state, n)}</span> : null}
        </p>
        <h3 className="text-xl leading-7 font-semibold tracking-tight text-fg text-pretty wrap-anywhere">{element.label}</h3>
        <p className="max-w-reading text-sm text-fg wrap-break-word">{reasonAfterState(element.reason, meta.label)}</p>
        {judged ? null : (
          <p className="max-w-reading text-sm text-fg-secondary">
            Mushi Mushi cannot say yet whether anything here needs fixing.
            {n > 0 ? ` ${n.toLocaleString()} ${n === 1 ? 'problem' : 'problems'} from an earlier check ${n === 1 ? 'is' : 'are'} still open.` : ''}
          </p>
        )}
        <HelpNote label="How it is checked" className="text-sm">{ELEMENT_CHECKED_BY[element.key]}</HelpNote>
      </header>

      {owner || changeKey || others.length > 0 ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          {owner ? <Btn kind="open" size="sm" variant={meta.state === 'ok' ? 'ghost' : 'primary'} to={owner.to}>{owner.label}</Btn> : null}
          {changeKey ? (
            <Btn kind="open" size="sm" variant="ghost" onClick={() => setChanging(true)} title="Edit the file behind it, see the diff, open a draft pull request">
              Change
            </Btn>
          ) : null}
          {others.length > 0 ? <RecipeLinkList links={others} layout="row" /> : null}
        </div>
      ) : null}
      {changing && changeKey ? <RecipeChangeDrawer projectId={projectId} element={changeKey} label={element.label} onClose={() => setChanging(false)} /> : null}

      {facts.length > 0 ? (
        <PanePart title="Key facts">
          {known.length > 0 ? (
            <dl
              // mushi-mushi-allowlist: label column / value column, so the values start at one x
              className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-4 gap-y-1 text-sm">
              {known.map(([k, v]) => (
                <div key={k} className="contents">
                  <dt className="text-fg-secondary">{factLabel(k)}</dt>
                  <dd className="text-fg wrap-anywhere">{formatFactValue(v)}</dd>
                </div>
              ))}
            </dl>
          ) : null}
          {unknown.length > 0 ? <p className="text-sm text-fg-secondary" data-testid="facts-not-checked">Not checked: {unknown.join(', ')}</p> : null}
        </PanePart>
      ) : null}

      {loading && !data ? <PanelSkeleton rows={3} label="Reading the details" inCard={false} /> : null}
      {error ? <ErrorAlert title="The details could not be read" message={error} onRetry={reload} /> : null}
      {view ? (
        <PanePart title={ELEMENT_VIEW_TITLE[view.kind]}>
          <RecipeElementView view={view} />
        </PanePart>
      ) : null}
      {Object.keys(rest).length > 0 ? (
        <Details summary="More detail">
          <RecipeDetailValue value={rest} />
        </Details>
      ) : null}
    </article>
  )
}
