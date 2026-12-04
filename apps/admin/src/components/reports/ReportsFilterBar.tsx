/**
 * FILE: apps/admin/src/components/reports/ReportsFilterBar.tsx
 * PURPOSE: Reports table filter controls plus `<ActiveFiltersRail>` for applied
 *          search, status/category/severity, and cross-page context chips.
 *
 *          ADR 0081 (owner 2026-12-02: "so much floating elements and
 *          containers"): `embedded`, the bar is the list's own header, inside
 *          the table's surface, not a card above it. The status and severity
 *          chips and search stay on the row; the five selects (category,
 *          platform, SDK, where, from) sit behind "More filters", which opens
 *          by itself while one of them is set.
 */

import { useState, type ReactNode, type RefObject } from 'react'
import { PhoneCollapse } from './PhoneCollapse'
import { FilterSelect, Input, FILTER_SELECT_CLASS } from '../ui'
import { ActiveFiltersRail, type ActiveFilter } from '../ActiveFiltersRail'
import { FILTER_OPTIONS, severityLabel } from '../../lib/tokens'
import { ORIGIN_FILTER_OPTIONS } from '../../lib/reportOrigin'
import { REPORT_SOURCE_FILTER_OPTIONS } from '../../lib/reportSourceKind'
import {
  PLATFORM_FILTER_OPTIONS,
  SDK_FILTER_OPTIONS,
  optionLabel,
  statusFilterLabel,
  DEFAULT_REPORT_STATUS,
} from '../../lib/reportsListFilters'

export interface ContextChip {
  key: string
  label: string
  value: string
}

interface Props {
  searchInput: string
  onSearchInputChange: (v: string) => void
  searchInputRef: RefObject<HTMLInputElement | null>
  status: string
  category: string
  severity: string
  /** Platform filter (server maps it onto `environment->>platform`). */
  platform?: string
  /** Filter by `sdk_package`, e.g. `@mushi-mushi/react-native`. */
  sdkPackage?: string
  /** `deployed` or `local`: sent from the deployed app or a developer's machine. */
  origin?: string
  /** Where the bug came from (lib/reportSourceKind.ts). */
  source?: string
  /** Created in the last N days (`days` param), e.g. from a KPI tile. */
  days?: string
  /** `already_fixed`: reports whose coding agent says the bug is already fixed (ADR 0104). */
  verdict?: string
  contextChips: ContextChip[]
  hasFilters: boolean
  onSetFilter: (key: string, value: string) => void
  onClearAll: () => void
  /** Saved views chip row — rendered in the control bar action slot. */
  savedViews?: ReactNode
  /**
   * The status and severity chips. They lead the same row as search and the
   * selects: one filter row, not two (owner, 2026-11-18).
   */
  quickFilters?: ReactNode
  /** The list's own header (inside the page's list surface): no card of its own, a hairline under it. */
  embedded?: boolean
}

export function ReportsFilterBar({
  searchInput,
  onSearchInputChange,
  searchInputRef,
  status,
  category,
  severity,
  platform = '',
  sdkPackage = '',
  origin = '',
  source = '',
  days = '',
  verdict = '',
  contextChips,
  hasFilters,
  onSetFilter,
  onClearAll,
  savedViews,
  quickFilters,
  embedded = false,
}: Props) {
  // The selects behind "More filters": open while one of them is set, so a set filter is never hidden.
  const moreSet = [category, platform, sdkPackage, origin, source, verdict].filter(Boolean).length
  const [moreOpen, setMoreOpen] = useState(false)
  const showMore = moreOpen || moreSet > 0
  // Compose the rail data: select-driven filters + bridged context chips.
  // Tone'd by semantic — severity uses warn/danger so a glance shows the
  // urgency band already applied; status uses neutral so the eye reads
  // the value first.
  const railFilters: ActiveFilter[] = [
    // Open is the default list, not a filter the user applied.
    status && status !== DEFAULT_REPORT_STATUS && {
      key: 'status',
      label: 'Status',
      value: statusFilterLabel(status),
      onClear: () => onSetFilter('status', DEFAULT_REPORT_STATUS),
      tone: 'info' as const,
    },
    category && {
      key: 'category',
      label: 'Category',
      value: category,
      onClear: () => onSetFilter('category', ''),
      tone: 'neutral' as const,
    },
    severity && {
      key: 'severity',
      label: 'Severity',
      value: severityLabel(severity),
      onClear: () => onSetFilter('severity', ''),
      tone: severity === 'critical' || severity === 'high' ? ('danger' as const) : ('warn' as const),
    },
    platform && {
      key: 'platform',
      label: 'Platform',
      value: optionLabel(PLATFORM_FILTER_OPTIONS, platform),
      onClear: () => onSetFilter('platform', ''),
      tone: 'brand' as const,
    },
    sdkPackage && {
      key: 'sdkPackage',
      label: 'SDK',
      value: optionLabel(SDK_FILTER_OPTIONS, sdkPackage),
      onClear: () => onSetFilter('sdkPackage', ''),
      tone: 'neutral' as const,
    },
    origin && {
      key: 'origin',
      label: 'Where',
      value: optionLabel(ORIGIN_FILTER_OPTIONS, origin),
      onClear: () => onSetFilter('origin', ''),
      tone: 'neutral' as const,
    },
    source && {
      key: 'source',
      label: 'From',
      value: optionLabel(REPORT_SOURCE_FILTER_OPTIONS, source),
      onClear: () => onSetFilter('source', ''),
      tone: 'neutral' as const,
    },
    verdict && {
      key: 'verdict',
      label: 'Agent',
      value: 'says already fixed',
      onClear: () => onSetFilter('verdict', ''),
      tone: 'neutral' as const,
    },
    days && {
      key: 'days',
      label: 'Created',
      value: `last ${days} day${days === '1' ? '' : 's'}`,
      onClear: () => onSetFilter('days', ''),
      tone: 'neutral' as const,
    },
    ...contextChips.map((chip) => ({
      key: chip.key,
      label: chip.label,
      value: chip.value,
      onClear: () => onSetFilter(chip.key, ''),
      tone: 'brand' as const,
    })),
  ].filter(Boolean) as ActiveFilter[]

  // Filters the user applied (the active rail lists them), shown on the
  // phone's collapsed "Filters" line.
  const activeCount = railFilters.length + (searchInput ? 1 : 0)

  return (
    <div className={embedded ? 'border-b border-edge-subtle' : 'mb-3 space-y-2'}>
      <PhoneCollapse label="Filters" hint={activeCount > 0 ? `${activeCount} on` : null} testId="reports-filters-collapse">
      {/* One row: chips, search, More filters. Sticky from lg, where it stays one or
          two lines; on a phone it would take the screen. */}
      <div
        // mushi-mushi-allowlist: the sticky filter strip, a toolbar rather than a content card
        className={
          quickFilters
            ? embedded
              ? 'z-10 flex flex-wrap items-center gap-2 bg-surface-raised/95 px-3 py-2 backdrop-blur-sm lg:sticky lg:top-0'
              : 'z-10 flex flex-wrap items-center gap-2 rounded-card border border-edge-subtle bg-surface-raised/95 px-3 py-2 backdrop-blur-sm lg:sticky lg:top-0'
            : 'flex flex-wrap gap-2 items-center'
        }
        data-testid="reports-filter-row"
      >
        {quickFilters}
        {quickFilters ? <span aria-hidden className="hidden h-4 w-px shrink-0 bg-edge/60 sm:inline-block" /> : null}
        <Input
          ref={searchInputRef}
          type="search"
          // Was "Search summary or description… (/)" — 38 chars in a w-64
          // field, so it rendered clipped as "Search summary or des". The
          // aria-label below carries the fields searched instead.
          placeholder="Search bugs… (/)"
          value={searchInput}
          onChange={(e) => onSearchInputChange(e.target.value)}
          name="reports-search"
          autoComplete="off"
          aria-label="Search reports by summary or description"
          className="w-56"
        />
        <button
          type="button"
          aria-expanded={showMore}
          aria-controls="reports-more-filters"
          // Closing it while one of its filters is set would hide a set filter: it stays open.
          onClick={() => setMoreOpen((v) => (moreSet > 0 ? true : !v))}
          title={moreSet > 0 ? 'Clear these filters to fold them away' : undefined}
          className="inline-flex min-h-8 items-center gap-1 rounded-md px-2 text-xs font-medium text-fg-secondary hover:bg-surface-overlay hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/60 max-sm:min-h-10"
          data-testid="reports-more-filters-toggle"
        >
          <span aria-hidden="true" className={`inline-block motion-safe:transition-transform ${showMore ? 'rotate-90' : ''}`}>▸</span>
          More filters{moreSet > 0 ? ` (${moreSet})` : ''}
        </button>
        {savedViews ? (
          <div className="flex flex-wrap items-center gap-1 min-w-0">{savedViews}</div>
        ) : null}
        {hasFilters && (
          <button
            type="button"
            onClick={onClearAll}
            className="ml-auto inline-flex min-h-8 items-center px-1 text-xs text-fg-muted underline hover:text-fg max-sm:min-h-10"
          >
            Clear all
          </button>
        )}
        {/* Status and severity are filtered by the quick-filter chips. In the markup while
            closed (hidden), so a closed group keeps its labels for tests and find-in-page. */}
        <div id="reports-more-filters" className={showMore ? 'flex basis-full flex-wrap items-center gap-2' : 'hidden'} data-testid="reports-more-filters">
        <FilterSelect
          label="Category"
          value={category}
          options={FILTER_OPTIONS.categories}
          onChange={(e) => onSetFilter('category', e.currentTarget.value)}
        />
        <label className="inline-flex flex-col gap-0.5">
          <span className="sr-only">Platform</span>
          <select
            value={platform}
            onChange={(e) => onSetFilter('platform', e.currentTarget.value)}
            aria-label="Filter by platform"
            className={FILTER_SELECT_CLASS}
          >
            <option value="">All platforms</option>
            {PLATFORM_FILTER_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>{o.label}</option>
            ))}
          </select>
        </label>
        <label className="inline-flex flex-col gap-0.5">
          <span className="sr-only">SDK</span>
          <select
            value={sdkPackage}
            onChange={(e) => onSetFilter('sdkPackage', e.currentTarget.value)}
            aria-label="Filter by SDK"
            className={FILTER_SELECT_CLASS}
          >
            <option value="">All SDKs</option>
            {SDK_FILTER_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>{o.label}</option>
            ))}
          </select>
        </label>
        <label className="inline-flex flex-col gap-0.5">
          <span className="sr-only">Where</span>
          <select
            value={origin}
            onChange={(e) => onSetFilter('origin', e.currentTarget.value)}
            aria-label="Filter by where the report was sent from"
            title="Local dev: sent from a developer's machine (a dev server or a phone on the same Wi-Fi)."
            className={FILTER_SELECT_CLASS}
          >
            <option value="">Deployed and local</option>
            {ORIGIN_FILTER_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>{o.label}</option>
            ))}
          </select>
        </label>
        <label className="inline-flex flex-col gap-0.5">
          <span className="sr-only">From</span>
          <select
            value={source}
            onChange={(e) => onSetFilter('source', e.currentTarget.value)}
            aria-label="Filter by where the bug came from"
            title="User reports, Sentry, alarms, setup tasks, Mushi Mushi checks or tests."
            className={FILTER_SELECT_CLASS}
          >
            <option value="">Every source</option>
            {REPORT_SOURCE_FILTER_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>{o.label}</option>
            ))}
          </select>
        </label>
        {/* Eleven "already fixed" verdicts took eleven page visits to close (live walk 2026-12-04):
            this lists them, so Select all and Close as fixed close them at once. */}
        <label className="inline-flex flex-col gap-0.5">
          <span className="sr-only">Agent's answer</span>
          <select
            value={verdict}
            onChange={(e) => onSetFilter('verdict', e.currentTarget.value)}
            aria-label="Filter by the coding agent's answer"
            className={FILTER_SELECT_CLASS}
            data-testid="reports-verdict-filter"
          >
            <option value="">Any agent answer</option>
            <option value="already_fixed">Agent says already fixed</option>
          </select>
        </label>
        </div>
      </div>
      </PhoneCollapse>
      <div className={embedded && railFilters.length > 0 ? 'px-3 pb-2' : undefined}>
        <ActiveFiltersRail
          filters={railFilters}
          onClearAll={onClearAll}
          ariaLabel="Active report filters"
        />
      </div>
    </div>
  )
}
