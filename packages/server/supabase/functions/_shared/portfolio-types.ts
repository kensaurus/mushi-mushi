/**
 * FILE: packages/server/supabase/functions/_shared/portfolio-types.ts
 * PURPOSE: Wire types for the portfolio routes (Plan 019 Phase P1; Plan 020
 *          Phase 1 adds the radar and spend columns). Types only, no runtime
 *          code, so the admin console mirror (apps/admin/src/lib/portfolioTypes.ts)
 *          and the MCP proxies can copy them without pulling any Deno module.
 *
 * Routes (adminOrApiKey(mcp:read); an organization member's JWT or an
 * account-level key whose owner is a member — never a project-bound key):
 *   GET /v1/admin/orgs/:orgId/portfolio[?page=]   → PortfolioResponse
 *   GET /v1/admin/orgs/:orgId/portfolio/findings  → PortfolioFindingsResponse
 * `:orgId` may be the literal `current` when the caller belongs to exactly one
 * organization (the MCP default).
 *
 * Every route answers `{ ok: true, data: <type> }`.
 *
 * Fail-open rule: a read that fails or is cut short is never shown as zero,
 * "no cap", "no release" or "healthy". The page names it in `readErrors`, and
 * each card lists the columns it could not read in `unreadable`.
 */

import type { ElementState, RecipeElementKey } from './recipe-types.ts'

export type ProjectKind = 'app' | 'site' | 'service' | 'library' | 'other'

/** Where a project's kind came from. `inferred` is labelled as such in the console. */
export type KindSource = 'declared' | 'inferred' | 'unknown'

export type SdkSkewStatus = 'current' | 'behind' | 'unknown'

export interface SdkSkewEntry {
  projectId: string
  /** npm package name, e.g. `@mushi-mushi/web`. null when the project has no observation at all. */
  package: string | null
  version: string | null
  latest: string | null
  status: SdkSkewStatus
  /** `behind` only because a release came out under a week ago, and the app is on the one before it. */
  fresh?: boolean
  /** Plain-English reason, always set. */
  reason: string
}

export interface PortfolioCard {
  projectId: string
  name: string
  slug: string | null
  /** The app's store icon (projects.icon_url, _shared/app-icon.ts); null when none is known. */
  iconUrl: string | null
  kind: ProjectKind | null
  kindSource: KindSource
  /** Worst recipe element state; `error` when the recipe could not be composed. */
  worst: ElementState
  elements: Partial<Record<RecipeElementKey, ElementState>>
  /** Set when composing this project's recipe failed; the card then reads `error`. */
  error: string | null
  /**
   * What makes `worst` worse than ok, worst first: each recipe element that
   * is not ok and not merely "not set up", with its plain-English reason. The
   * card names these next to its headline chip, so the chip never reads as a
   * problem the card does not explain.
   */
  needsLook: PortfolioCardProblem[]
  openReports: number
  /** Of `openReports`: library updates to make, not bugs (2027-01-01: 27 of 56 "open bugs" were updates). */
  libraryUpdates?: number
  /** Of the other ones: critical or high. */
  urgentBugs?: number
  sdk: SdkSkewEntry[]
  latestRelease: { version: string; publishedAt: string | null } | null
  /**
   * The app's newest production deploy (live-observation.ts): release age reads the newer of it and
   * `latestRelease` (console walk r8, 2026-12-11, #10: "204d" from three seven-month-old test releases
   * while mushi-mushi deployed an hour before). Null: none recorded; absent: the read failed, and the
   * console says release age was not read (never the release row alone, r8 follow-up 6).
   */
  lastDeploy?: { at: string; label: string | null } | null
  radar: PortfolioRadarColumn
  spend: PortfolioSpendColumn
  /**
   * Columns of this card whose read failed or was cut short. Their values are
   * unknown: `openReports` 0, `latestRelease` null or an empty `sdk` list do
   * not mean "none" when the column is listed here.
   */
  unreadable: PortfolioReadPart[]
  /**
   * Code checks that fail now on the app's main branch, the number Home shows
   * (ci-failing-now.ts `failingByApp`). A stopped machine is not counted (ADR
   * 0033). null when the app has no GitHub repo, or the read failed (then
   * `unreadable` lists `ci`). The name is from 2026-11-18, when it counted
   * the failures of today; kept, because the console and the API share it.
   */
  ciFailsToday?: number | null
}

/** A part of the portfolio that is read with its own query. */
export type PortfolioReadPart =
  | 'gate_runs'
  | 'findings'
  | 'reports'
  | 'sdk'
  | 'spend'
  | 'caps'
  | 'releases'
  | 'kind'
  | 'integrations'
  | 'cross_project'
  | 'ci'

export interface PortfolioReadError {
  part: PortfolioReadPart
  /** `failed`: the read errored. `truncated`: more rows matched than were read. */
  kind: 'failed' | 'truncated'
  /** Plain-English, safe to show (no SQL or row data). */
  message: string
}

/**
 * Plan 020 Phase 1 radar column: open radar findings by severity, plus how
 * many detectors have never run for this project. `checkedAt` null means the
 * radar has never run here — the card says "not checked yet", never green.
 */
export interface PortfolioRadarColumn {
  checkedAt: string | null
  /** `nothing_to_check`: the radar ran but nothing was declared for it to look at. */
  status: 'never_run' | 'nothing_to_check' | 'pass' | 'warn' | 'fail' | 'error'
  open: { error: number; warn: number; info: number }
  /** How many of `open.warn` are suspected, not checked (finding-evidence.ts). */
  suspected: number
  /** Detectors with no result for this project (no data to check, or never run). */
  unchecked: number
  /** Checks that failed to run in the latest runs (never counted as passing). */
  errored: number
}

/**
 * Plan 020 Phase 1 spend column (Advanced mode only on the card). Mushi's own
 * LLM spend for the project over 30 days and whether caps are set. Facts, not
 * findings: missing caps are reported by the Phase 0 detector, not here.
 */
export interface PortfolioSpendColumn {
  /** null when the spend could not be read. */
  llmUsd30d: number | null
  llmCalls30d: number | null
  /** True when more calls matched than were summed: the totals are a lower bound. */
  partial: boolean
  autofixCapUsd: number | null
  monthlyLlmBudgetUsd: number | null
  /** False when the caps could not be read: null caps then mean "unknown", not "no cap". */
  capsKnown: boolean
}

export interface PortfolioCardProblem {
  element: RecipeElementKey
  /** The element's console label ("Automated checks"). */
  label: string
  state: ElementState
  /** The element's own reason, which already says what to do next. */
  reason: string
}

export interface FindingGroup {
  ruleId: string
  /** Human title from the rule catalog (RADAR_RULES); null for a rule without one. */
  title: string | null
  gate: string
  /** The gate as people read it ("Mushi setup check", "Code health"). */
  gateLabel: string
  /** The highest severity among the grouped findings. */
  severity: 'info' | 'warn' | 'error'
  /** `suspected` when no finding in the group was checked (finding-evidence.ts); never `error` then. */
  evidence: 'checked' | 'suspected'
  projectIds: string[]
  findingCount: number
  /** One sample message (from the highest-severity finding). Untrusted repo text. */
  sampleMessage: string
  /** One paste-ready prompt for the editor that fixes it in every listed project. */
  suggestedFix: string
}

export interface IntegrationHole {
  projectId: string
  integration: 'sentry' | 'slack' | 'linear' | 'supabase' | 'github'
  /** How many sibling projects already have it. */
  siblingsWith: number
  reason: string
}

export interface PortfolioResponse {
  organizationId: string
  organizationName: string | null
  generatedAt: string
  page: number
  pageSize: number
  totalProjects: number
  cards: PortfolioCard[]
  /** Counts only; the list is on /portfolio/findings. */
  repeatedGroups: number
  /** null when the integrations could not be read. */
  holes: number | null
  /** Every read that failed or was cut short; empty when the page is complete. */
  readErrors: PortfolioReadError[]
}

export interface PortfolioFindingsResponse {
  organizationId: string
  generatedAt: string
  groups: FindingGroup[]
  sdkSkew: SdkSkewEntry[]
  holes: IntegrationHole[]
  /** Rules that are genuinely cross-project (shared auth, deep links, shared channels…), Phase P2. */
  crossProject: CrossProjectFinding[]
  /**
   * Every read that failed or was cut short. A part listed here means its list
   * above is unknown, not empty (e.g. `integrations` failed → `holes` is []).
   */
  readErrors: PortfolioReadError[]
}

export interface CrossProjectFinding {
  id: string
  ruleId: string
  severity: 'info' | 'warn' | 'error'
  evidence: 'checked' | 'suspected'
  projectIds: string[]
  resourceKey: string | null
  message: string
  suggestedFix: string | null
}
