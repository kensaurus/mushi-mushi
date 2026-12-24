/**
 * FILE: apps/admin/src/components/reports/ReportsFilterBar.tsx
 * PURPOSE: Bugs' one filter row: search, severity, how it broke, where it came from, and More. What is
 *          on shows under it as chips a person can take off one by one, wherever it was set (here, a
 *          link from another page, a saved view), so a filter under a closed More is never hidden.
 */

import { useState, type ReactNode, type RefObject } from 'react'
import { PhoneCollapse } from './PhoneCollapse'
import { Input } from '../ui'
import { IconChevronDown } from '../icons'
import { ActiveFiltersRail, type ActiveFilter } from '../ActiveFiltersRail'
import { CATEGORY_LABELS, FILTER_OPTIONS, severityLabel } from '../../lib/tokens'
import { EB_CODES, EB_FAMILY, EB_FAMILY_LABEL, ebLabel } from '../../lib/experienceBreakdown'
import { BREAKDOWN_FAMILIES, breakdownFilterLabel } from '../../lib/experienceView'
import { ORIGIN_FILTER_OPTIONS } from '../../lib/reportOrigin'
import { REPORT_SOURCE_FILTER_OPTIONS } from '../../lib/reportSourceKind'
import { DEFAULT_REPORT_STATUS, OPEN_PARTS, PLATFORM_FILTER_OPTIONS, SDK_FILTER_OPTIONS, SEVERITY_CHIPS, STATUS_CHIPS, optionLabel, statusChipCount, statusFilterLabel, type ReportListFacets } from '../../lib/reportsListFilters'

export interface ContextChip {
  key: string
  label: string
  value: string
}

/** The list's filters by URL param; '' is off. @internal Exported for tests. */
export interface BugFilters {
  status: string
  severity: string
  breakdown: string
  source: string
  category: string
  /** Server maps it onto `environment->>platform`. */
  platform: string
  /** `sdk_package`, e.g. `@mushi-mushi/react-native`. */
  sdkPackage: string
  /** `deployed` or `local`. */
  origin: string
  /** `already_fixed`: the coding agent says the bug is already fixed (ADR 0104). */
  verdict: string
  /** Created in the last N days, from a link or a count under More. */
  days: string
}

interface Props {
  searchInput: string
  onSearchInputChange: (v: string) => void
  searchInputRef: RefObject<HTMLInputElement | null>
  filters: BugFilters
  facets?: ReportListFacets | null
  /** This list has a "How it broke" to pick from. The filter also stands while it is set, so it can be cleared. */
  showBroke: boolean
  contextChips: ContextChip[]
  /** On a phone, what stands before "Filters" on its line. */
  phoneLead?: ReactNode
  onSetFilter: (key: string, value: string) => void
  onClearAll: () => void
  savedViews?: ReactNode
  /** The last two weeks by severity; drawn, and read, only while More is open. */
  recent?: ReactNode
}

const SELECT =
  'h-8 max-w-full rounded-md border border-edge bg-surface-raised px-2 text-sm font-medium text-fg [field-sizing:content] not-supports-[field-sizing:content]:w-28 hover:border-fg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/60 max-sm:min-h-10'

interface SelectProps {
  name: string
  value: string
  /** The words while the filter is off. */
  off: string
  ariaLabel: string
  onSetFilter: (key: string, value: string) => void
  children: ReactNode
  title?: string
}

function Select({ name, value, off, ariaLabel, onSetFilter, children, title }: SelectProps) {
  return (
    <select value={value} onChange={(e) => onSetFilter(name, e.currentTarget.value)} aria-label={ariaLabel} title={title} className={`${SELECT} ${value ? 'border-accent-edge' : ''}`} data-testid={`reports-filter-${name}`}>
      <option value="">{off}</option>
      {children}
    </select>
  )
}

const options = (list: ReadonlyArray<{ value: string; label: string }>) => list.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)

/** "Sentry (4)" while the counts are known and no source is picked (picked, every other one counts 0). */
function sourceOptionLabel(label: string, kind: string, source: string, facets: ReportListFacets | null | undefined): string {
  return source || !facets?.bySourceKind ? label : `${label} (${(facets.bySourceKind[kind] ?? 0).toLocaleString('en-US')})`
}

export function ReportsFilterBar({ searchInput, onSearchInputChange, searchInputRef, filters, facets, showBroke, contextChips, onSetFilter, onClearAll, savedViews, recent, phoneLead }: Props) {
  const [moreOpen, setMoreOpen] = useState(false)
  const { status, severity, breakdown, source, category, platform, sdkPackage, origin, verdict, days } = filters
  const part = OPEN_PARTS.includes(status) ? status : ''
  const moreSet = [part, category, platform, sdkPackage, origin, verdict].filter(Boolean).length

  const chip = (key: string, label: string, value: string, tone: ActiveFilter['tone'] = 'neutral', off = ''): ActiveFilter => ({ key, label, value, tone, onClear: () => onSetFilter(key, off) })
  const on: ActiveFilter[] = [
    // A state with a tab shows there. This is the rest: a part of Open, or a link's "Not dismissed".
    ...(status && (part || !STATUS_CHIPS.some((b) => b.value === status)) ? [chip('status', 'Status', statusFilterLabel(status), 'neutral', DEFAULT_REPORT_STATUS)] : []),
    ...(severity ? [chip('severity', 'Severity', severityLabel(severity))] : []),
    ...(breakdown ? [chip('breakdown', 'How it broke', breakdownFilterLabel(breakdown) ?? breakdown)] : []),
    ...(source ? [chip('source', 'From', optionLabel(REPORT_SOURCE_FILTER_OPTIONS, source))] : []),
    ...(category ? [chip('category', 'Category', CATEGORY_LABELS[category] ?? category)] : []),
    ...(platform ? [chip('platform', 'Platform', optionLabel(PLATFORM_FILTER_OPTIONS, platform))] : []),
    ...(sdkPackage ? [chip('sdkPackage', 'SDK', optionLabel(SDK_FILTER_OPTIONS, sdkPackage))] : []),
    ...(origin ? [chip('origin', 'Where', optionLabel(ORIGIN_FILTER_OPTIONS, origin))] : []),
    ...(verdict ? [chip('verdict', 'Agent', 'says already fixed')] : []),
    ...(days ? [chip('days', 'Created', `last ${days} day${days === '1' ? '' : 's'}`)] : []),
    ...contextChips.map((c) => chip(c.key, c.label, c.value)),
  ]
  const onCount = on.length + (searchInput ? 1 : 0)

  return (
    <div className="flex min-w-0 flex-col gap-2">
      <PhoneCollapse lead={phoneLead} label="Filters" hint={onCount > 0 ? `${onCount} on` : null} testId="reports-filters-collapse">
        <div className="flex min-w-0 flex-wrap items-center gap-2" data-testid="reports-filter-row">
          <Input
            ref={searchInputRef}
            type="search"
            placeholder="Search bugs"
            value={searchInput}
            onChange={(e) => onSearchInputChange(e.target.value)}
            name="reports-search"
            autoComplete="off"
            aria-label="Search reports by summary or description"
            title="Press / to search"
            containerClassName="min-w-0 flex-1 basis-36 sm:max-w-72 max-sm:basis-full"
            className="h-8 text-sm! max-sm:min-h-10"
          />
          <Select name="severity" value={severity} off="Severity" ariaLabel="Filter by severity" onSetFilter={onSetFilter}>
            {options(SEVERITY_CHIPS)}
          </Select>
          {showBroke || breakdown ? (
            <Select name="breakdown" value={breakdown} off="How it broke" ariaLabel="Filter by how it broke" onSetFilter={onSetFilter}>
              {BREAKDOWN_FAMILIES.map((f) => (
                <optgroup key={f} label={EB_FAMILY_LABEL[f]}>
                  <option value={f}>{EB_FAMILY_LABEL[f]} (all)</option>
                  {EB_CODES.filter((c) => EB_FAMILY[c] === f).map((c) => <option key={c} value={c}>{ebLabel(c)}</option>)}
                </optgroup>
              ))}
            </Select>
          ) : null}
          <Select name="source" value={source} off="From" ariaLabel="Filter by where the bug came from" title="User reports, Sentry, alarms, setup tasks, Mushi Mushi checks or tests." onSetFilter={onSetFilter}>
            {REPORT_SOURCE_FILTER_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>{sourceOptionLabel(o.label, o.value, source, facets)}</option>
            ))}
          </Select>
          <button
            type="button"
            aria-expanded={moreOpen}
            aria-controls="reports-more-filters"
            onClick={() => setMoreOpen((v) => !v)}
            className="inline-flex h-8 items-center gap-1.5 rounded-md border border-edge bg-surface-raised px-2.5 text-sm font-medium text-fg hover:border-fg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/60 max-sm:min-h-10"
            data-testid="reports-more-filters-toggle"
          >
            More{moreSet > 0 ? ` (${moreSet})` : ''}
            <IconChevronDown size={12} className={`text-fg-muted motion-safe:transition-transform ${moreOpen ? 'rotate-180' : ''}`} />
          </button>
        </div>
        {moreOpen ? (
          <div id="reports-more-filters" className="mt-2 flex min-w-0 flex-col gap-3" data-testid="reports-more-filters">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <select
                value={part}
                onChange={(e) => onSetFilter('status', e.currentTarget.value || DEFAULT_REPORT_STATUS)}
                aria-label="Part of Open"
                className={`${SELECT} ${part ? 'border-accent-edge' : ''}`}
                data-testid="reports-filter-part"
              >
                <option value="">Part of Open</option>
                {OPEN_PARTS.map((s) => (
                  <option key={s} value={s}>
                    {statusFilterLabel(s)}
                    {facets ? ` (${statusChipCount(s, facets).toLocaleString('en-US')})` : ''}
                  </option>
                ))}
              </select>
              <Select name="category" value={category} off="Category" ariaLabel="Category" onSetFilter={onSetFilter}>
                {FILTER_OPTIONS.categories.filter(Boolean).map((c) => <option key={c} value={c}>{CATEGORY_LABELS[c] ?? c}</option>)}
              </Select>
              <Select name="platform" value={platform} off="Platform" ariaLabel="Filter by platform" onSetFilter={onSetFilter}>{options(PLATFORM_FILTER_OPTIONS)}</Select>
              <Select name="sdkPackage" value={sdkPackage} off="SDK" ariaLabel="Filter by SDK" onSetFilter={onSetFilter}>{options(SDK_FILTER_OPTIONS)}</Select>
              <Select name="origin" value={origin} off="Deployed and local" ariaLabel="Filter by where the report was sent from" title="Local dev: sent from a developer's machine (a dev server or a phone on the same Wi-Fi)." onSetFilter={onSetFilter}>{options(ORIGIN_FILTER_OPTIONS)}</Select>
              {/* Lists every "already fixed" answer, so Select all and Close as fixed close them at once (ADR 0104). */}
              <Select name="verdict" value={verdict} off="Agent's answer" ariaLabel="Filter by the coding agent's answer" onSetFilter={onSetFilter}>
                <option value="already_fixed">Agent says already fixed</option>
              </Select>
            </div>
            {recent}
            {savedViews ? <div className="flex min-w-0 flex-wrap items-center gap-1">{savedViews}</div> : null}
          </div>
        ) : null}
      </PhoneCollapse>
      <ActiveFiltersRail filters={on} onClearAll={onClearAll} ariaLabel="Active report filters" />
    </div>
  )
}
