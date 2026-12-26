/**
 * Agent skills, Skill Catalog: search, the categories and their skills.
 */

import { useState, useCallback, useEffect } from 'react'
import { DEFAULT_SKILL_SOURCE } from '../../lib/skillSource'
import { usePageData } from '../../lib/usePageData'
import { apiFetch } from '../../lib/supabase'
import { Btn, FilterChip, Input, PageEmpty } from '../ui'
import { pluralizeWithCount } from '../../lib/format'
import { Drawer } from '../Drawer'
import { getSkillCategoryMeta } from '../skill-pipeline/skillCategoryMeta'
import type { PickableReport } from '../reports/ReportPicker'
import { PageLoadError } from '../PageLoadError'
import { parseReportIdInput } from '../../lib/skillPipelines'
import { skillDisplayName, skillSlugIsSecondary } from '../../lib/skillDisplay'
import type { AgentSkill, CloudReadiness } from './skillPipelineTypes'
import { useMediaMin, SkeletonRows } from './SkillPipelineBits'
import { SkillDetailPanel } from './SkillDetailPanel'

const CATEGORY_ORDER = [
  'workflow', 'debug', 'test', 'audit', 'plan', 'enhance', 'iterate', 'backend',
  'design', 'deploy', 'data', 'mobile', 'docs', 'housekeep', 'core', 'mushi', 'meta',
  'protocol', 'thirdparty', 'cursor', 'other',
]

/** Cards shown per category before "Show all N". */
const CATEGORY_PREVIEW_COUNT = 6
const DEFAULT_OPEN_CATEGORIES = ['workflow', 'debug', 'test']

/** Workflows, Debug and Test start open; if none exist, the first category does. */
function defaultOpenCategories(present: string[]): Set<string> {
  const open = present.filter((c) => DEFAULT_OPEN_CATEGORIES.includes(c))
  return new Set(open.length > 0 ? open : present.slice(0, 1))
}

export function SkillCatalogTab({
  projectId,
  addToast,
  initialSkillSlug,
  initialReport,
  onPipelineStarted,
  onSkillChange,
  onGoToSources,
}: {
  projectId: string | null
  addToast: (t: { type: string; message: string }) => void
  initialSkillSlug: string | null
  initialReport?: string | null
  onPipelineStarted: (runId: string) => void
  onSkillChange: (slug: string | null) => void
  onGoToSources: () => void
}) {
  const [searchInput, setSearchInput] = useState('')
  const [debouncedSearch, setDebouncedSearch] = useState('')
  const [selected, setSelected] = useState<AgentSkill | null>(null)
  const [startingSlug, setStartingSlug] = useState<string | null>(null)
  // `?report=<id or link>` (from a report page) picks the bug up front.
  const [report, setReport] = useState<PickableReport | null>(() => {
    const fromUrl = parseReportIdInput(initialReport ?? '')
    return fromUrl.kind === 'ok' ? { id: fromUrl.id } : null
  })
  const [mode, setMode] = useState<'handoff' | 'cloud'>('handoff')

  const { data: cloudReadiness } = usePageData<CloudReadiness>(
    projectId ? `/v1/admin/skills/cloud-readiness?project_id=${projectId}` : null,
    { deps: [projectId] },
  )

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(searchInput.trim()), 300)
    return () => clearTimeout(timer)
  }, [searchInput])

  const catalogUrl = (() => {
    const qs = new URLSearchParams({ limit: '200' })
    if (debouncedSearch) qs.set('q', debouncedSearch)
    return `/v1/admin/skills?${qs}`
  })()

  const { data, loading, error, reload, isValidating } = usePageData<{
    data: AgentSkill[]
    grouped: Record<string, AgentSkill[]>
    total: number
  }>(catalogUrl)

  const skills = data?.data ?? []
  const grouped = data?.grouped ?? {}
  const catalogTotal = data?.total ?? skills.length

  const orderedCategories = CATEGORY_ORDER.filter((c) => grouped[c]?.length)
  const otherCategories = Object.keys(grouped).filter((c) => !CATEGORY_ORDER.includes(c) && grouped[c]?.length)
  const allCategories = [...orderedCategories, ...otherCategories]

  const [categoryFilter, setCategoryFilter] = useState<string | null>(null)
  const [openOverrides, setOpenOverrides] = useState<Record<string, boolean>>({})
  const [expandedCategories, setExpandedCategories] = useState<Set<string>>(() => new Set())
  const activeCategory = categoryFilter && allCategories.includes(categoryFilter) ? categoryFilter : null
  const visibleCategories = activeCategory ? [activeCategory] : allCategories
  const defaultOpen = defaultOpenCategories(allCategories)

  const isLgUp = useMediaMin(1024)

  // Deep-link: ?skill=… opens drawer — fetch by slug if not in loaded catalog page
  useEffect(() => {
    if (!initialSkillSlug) return
    const match = skills.find((s) => s.slug === initialSkillSlug)
    if (match) {
      setSelected(match)
      return
    }
    if (loading) return
    let cancelled = false
    ;(async () => {
      const res = await apiFetch<AgentSkill>(`/v1/admin/skills/${encodeURIComponent(initialSkillSlug)}`)
      if (!cancelled && res.ok && res.data) setSelected(res.data)
    })()
    return () => { cancelled = true }
  }, [initialSkillSlug, skills, loading])

  const selectSkill = useCallback(async (skill: AgentSkill | null) => {
    if (!skill) {
      setSelected(null)
      onSkillChange(null)
      return
    }
    setSelected(skill)
    onSkillChange(skill.slug)
    const res = await apiFetch<AgentSkill>(`/v1/admin/skills/${encodeURIComponent(skill.slug)}`)
    if (res.ok && res.data) setSelected(res.data)
  }, [onSkillChange])

  const startPipeline = useCallback(async (slug: string) => {
    if (!projectId) {
      addToast({ type: 'error', message: 'Pick an app at the top first' })
      return
    }
    if (startingSlug) return
    setStartingSlug(slug)
    try {
      const res = await apiFetch(`/v1/admin/skills/pipelines`, {
        method: 'POST',
        body: JSON.stringify({
          project_id: projectId,
          root_skill_slug: slug,
          report_id: report?.id ?? null,
          mode,
        }),
      })
      if (!res.ok) {
        addToast({ type: 'error', message: res.error?.message ?? "Couldn't start the pipeline — try again" })
        return
      }
      const runId = (res.data as { id?: string } | undefined)?.id
      if (!runId) {
        addToast({ type: 'error', message: 'Pipeline started but run id missing — check Pipeline Runs' })
        onPipelineStarted('')
        return
      }
      addToast({
        type: 'success',
        message: mode === 'cloud'
          ? 'Cloud pipeline started — Cursor Cloud is starting step 1'
          : 'Pipeline started — copy the context packet from Pipeline Runs',
      })
      onPipelineStarted(runId)
    } catch (err) {
      addToast({ type: 'error', message: String(err) })
    } finally {
      setStartingSlug(null)
    }
  }, [projectId, report, mode, addToast, startingSlug, onPipelineStarted])

  const searchPending = searchInput.trim() !== debouncedSearch
  const searching = searchPending || isValidating

  // The search box stays mounted through every state below — a skeleton or
  // empty state that replaced it dropped focus on each keystroke and left a
  // no-match query with nothing to edit (console QA 22).
  const searchBar = (
    <div className="flex min-w-0 grow basis-64 items-center gap-2 sm:max-w-sm">
      <div className="min-w-0 flex-1">
        <Input
          type="search"
          placeholder="Search skills"
          value={searchInput}
          onChange={(e) => setSearchInput(e.target.value)}
          aria-label="Search skills"
        />
      </div>
      <span className="text-xs text-fg-muted" aria-live="polite">
        {searching
          ? 'Searching…'
          : !data
            ? null
            : skills.length === catalogTotal
            ? null
            : `${skills.length} of ${catalogTotal} skills`}
      </span>
    </div>
  )

  // A new query is a new URL, so usePageData drops the old rows while it
  // loads: show the skeleton under the search box, never instead of it.
  const listState: 'loading' | 'error' | 'empty' | 'no-match' | 'list' =
    loading && !data
      ? 'loading'
      : error && !data
        ? 'error'
        : skills.length === 0
          ? debouncedSearch
            ? 'no-match'
            : 'empty'
          : 'list'

  return (
    <div className="flex flex-col lg:flex-row gap-4 min-w-0">
      {/* Skill list */}
      <div className="flex-1 flex flex-col gap-4 min-w-0">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        {searchBar}
        {listState === 'list' && allCategories.length > 1 ? (
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filter skills by category">
            <FilterChip
              label="All"
              count={skills.length}
              active={activeCategory === null}
              onClick={() => setCategoryFilter(null)}
            />
            {allCategories.map((cat) => (
              <FilterChip
                key={cat}
                label={getSkillCategoryMeta(cat).label}
                count={grouped[cat]?.length ?? 0}
                active={activeCategory === cat}
                onClick={() => setCategoryFilter(activeCategory === cat ? null : cat)}
              />
            ))}
          </div>
        ) : null}
        </div>

        {listState === 'loading' ? <SkeletonRows count={8} /> : null}
        {listState === 'error' ? (
          <PageLoadError error={error} resource="the skill catalog" onRetry={reload} />
        ) : null}
        {listState === 'empty' ? <EmptySkills onGoToSources={onGoToSources} /> : null}
        {listState === 'no-match' ? (
          <EmptySearchResults query={debouncedSearch} onClear={() => setSearchInput('')} />
        ) : null}


        {/* One card, one row per category (18 cards before, each with its own
            frame and shadow). Skills inside are rows, not cards in a card. */}
        {listState === 'list' && (
        <div className="divide-y divide-rule-subtle border-t border-rule-subtle" data-testid="skill-categories">
        {visibleCategories.map((cat) => {
          const meta = getSkillCategoryMeta(cat)
          const catSkills = grouped[cat] ?? []
          // Searching or picking one category opens it; otherwise the user's
          // toggle wins over the default (Workflows, Debug, Test).
          const open = Boolean(debouncedSearch) || activeCategory === cat || (openOverrides[cat] ?? defaultOpen.has(cat))
          const showAll = Boolean(debouncedSearch) || expandedCategories.has(cat)
          const shown = showAll ? catSkills : catSkills.slice(0, CATEGORY_PREVIEW_COUNT)
          return (
            <section
              key={cat}
              className="py-2"
              data-testid="skill-category"
            >
              <h3>
                <button
                  type="button"
                  aria-expanded={open}
                  onClick={() => setOpenOverrides((prev) => ({ ...prev, [cat]: !open }))}
                  className="flex w-full items-center justify-between gap-2 rounded-md text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
                >
                  {/* The count sits on the filter chip above; the header repeated it. */}
                  <SkillCategoryHeader meta={meta} count={allCategories.length > 1 ? null : catSkills.length} />
                  <span className="shrink-0 text-xs font-medium text-link">{open ? 'Hide' : 'Show'}</span>
                </button>
              </h3>
              {open ? (
                <>
                  <div className={`-mx-2 mt-2 grid grid-cols-1 gap-1 sm:grid-cols-2 ${selected ? 'xl:grid-cols-2' : 'lg:grid-cols-3'}`}>
                    {shown.map((skill) => (
                      <Btn
                        key={skill.slug}
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => selectSkill(skill)}
                        className={[
                          '!justify-start !items-start !text-left !p-2 !rounded-md !w-full !h-auto transition-opacity',
                          selected?.slug === skill.slug
                            ? '!border-brand !bg-surface-raised ring-1 ring-brand/30'
                            : '!border-transparent !bg-transparent hover:!bg-surface-overlay',
                        ].join(' ')}
                      >
                        <div className="flex items-start gap-2">
                          <div className="min-w-0 flex-1">
                            <p className="text-sm font-semibold text-fg line-clamp-1">{skillDisplayName(skill)}</p>
                            {skillSlugIsSecondary(skill.slug, skillDisplayName(skill)) ? (
                              <p className="mt-0.5 text-xs text-fg-muted"><code>{skill.slug}</code></p>
                            ) : null}
                            <p className="mt-0.5 text-sm text-fg-secondary line-clamp-2">{skill.description}</p>
                            {skill.chain_slugs?.length > 0 && (
                              <p className="mt-0.5 text-xs text-fg-secondary">{pluralizeWithCount(skill.chain_slugs.length + 1, 'step')}</p>
                            )}
                          </div>
                        </div>
                      </Btn>
                    ))}
                  </div>
                  {catSkills.length > shown.length ? (
                    <Btn kind="open" glyph="down"
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="mt-2"
                      onClick={() => setExpandedCategories((prev) => new Set(prev).add(cat))}
                    >
                      Show all {catSkills.length}
                    </Btn>
                  ) : null}
                </>
              ) : null}
            </section>
          )
        })}
        </div>
        )}
      </div>

      {/* Desktop skill detail panel */}
      {selected && isLgUp ? (
        <SkillDetailPanel
          selected={selected}
          projectId={projectId}
          report={report}
          setReport={setReport}
          mode={mode}
          setMode={setMode}
          cloudReadiness={cloudReadiness}
          startingSlug={startingSlug}
          onClose={() => selectSkill(null)}
          onStartPipeline={() => startPipeline(selected.slug)}
        />
      ) : null}

      {/* Mobile skill detail drawer */}
      {!isLgUp ? (
        <Drawer
          open={!!selected}
          onClose={() => selectSkill(null)}
          title={selected ? skillDisplayName(selected) : undefined}
          ariaLabel="Skill detail"
          padded
          width="md"
        >
          {selected ? (
            <SkillDetailPanel
              selected={selected}
              projectId={projectId}
              report={report}
              setReport={setReport}
              mode={mode}
              setMode={setMode}
              cloudReadiness={cloudReadiness}
              startingSlug={startingSlug}
              onClose={() => selectSkill(null)}
              onStartPipeline={() => startPipeline(selected.slug)}
              embedded
            />
          ) : null}
        </Drawer>
      ) : null}
    </div>
  )
}

function SkillCategoryHeader({
  meta,
  count,
}: {
  meta: ReturnType<typeof getSkillCategoryMeta>
  count: number | null
}) {
  return (
    // One line: icon, name, count, then the hint (truncated) — a compact row, not a card header.
    <span className="flex min-w-0 items-center gap-2">
      <span className="shrink-0 text-fg-secondary"><meta.Icon size={14} /></span>
      <span className="shrink-0 whitespace-nowrap text-sm font-semibold text-fg">{meta.label}</span>
      {count !== null ? <span className="shrink-0 text-xs text-fg-muted tabular-nums">{count}</span> : null}
      <span className="min-w-0 truncate text-sm font-normal text-fg-secondary" title={meta.hint}>
        {meta.hint}
      </span>
    </span>
  )
}

function EmptySearchResults({ query, onClear }: { query: string; onClear: () => void }) {
  return (
    <PageEmpty
      title={`No skills match “${query}”`}
      sentence={<>Try a shorter word, a kind like “audit”, or a skill’s own name such as <code>workflow-fix-and-ship</code>.</>}
      action={<Btn kind="open" glyph="none" type="button" variant="ghost" size="sm" onClick={onClear}>Clear search</Btn>}
    />
  )
}

function EmptySkills({ onGoToSources }: { onGoToSources: () => void }) {
  return (
    <PageEmpty
      title="No skills yet"
      sentence={<>Add a GitHub repository with skills and sync it. <code>{DEFAULT_SKILL_SOURCE}</code> is a good first one.</>}
      action={<Btn kind="open" type="button" variant="primary" size="sm" onClick={onGoToSources}>Go to Sources</Btn>}
    />
  )
}
