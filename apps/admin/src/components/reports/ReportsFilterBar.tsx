/**
 * FILE: apps/admin/src/components/reports/ReportsFilterBar.tsx
 * PURPOSE: Reports table filter controls plus `<ActiveFiltersRail>` for applied
 *          search, status/category/severity, and cross-page context chips.
 */

import type { ReactNode, RefObject } from 'react'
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
  contextChips,
  hasFilters,
  onSetFilter,
  onClearAll,
  savedViews,
  quickFilters,
}: Props) {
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
    <div className="mb-3 space-y-2">
      <PhoneCollapse label="Filters" hint={activeCount > 0 ? `${activeCount} on` : null} testId="reports-filters-collapse">
      {/* One row: chips, search, selects. Sticky from lg, where it stays one or
          two lines; on a phone it would take the screen. */}
      <div
        // mushi-mushi-allowlist: the sticky filter strip, a toolbar rather than a content card
        className={
          quickFilters
            ? 'z-10 flex flex-wrap items-center gap-2 rounded-card border border-edge-subtle bg-surface-raised/95 px-3 py-2.5 shadow-card backdrop-blur-sm lg:sticky lg:top-0'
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
          className="w-64"
        />
        {/* Status and severity are filtered by the quick-filter chips. */}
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
        {savedViews ? (
          <div className="flex flex-wrap items-center gap-1 min-w-0">{savedViews}</div>
        ) : null}
        {hasFilters && (
          <button
            type="button"
            onClick={onClearAll}
            className="ml-auto text-2xs text-fg-faint hover:text-fg-muted underline"
          >
            Clear all
          </button>
        )}
      </div>
      </PhoneCollapse>
      <ActiveFiltersRail
        filters={railFilters}
        onClearAll={onClearAll}
        ariaLabel="Active report filters"
      />
    </div>
  )
}
