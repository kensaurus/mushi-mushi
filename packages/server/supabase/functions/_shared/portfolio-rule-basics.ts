/** The shapes every portfolio rule works on, and the defensive readers they share (portfolio-rules.ts). */

export type ProjectKindValue = 'app' | 'site' | 'service' | 'library' | 'other'

export interface PortfolioProject {
  id: string
  name: string
  kind: ProjectKindValue | null
  /** mushi.recipe.json; untrusted, read defensively. */
  manifest: unknown
}

export const PORTFOLIO_RESOURCE_KINDS = [
  'auth_provider',
  'supabase_project',
  'stripe_account',
  'domain',
  'deep_link_domain',
  'bundle_id',
  'push_channel',
  'slack_channel',
  'posthog_project',
  'sentry_project',
  'repo',
  'legacy_system',
  'revenuecat_project',
] as const
export type PortfolioResourceKind = (typeof PORTFOLIO_RESOURCE_KINDS)[number]

export interface PortfolioResource {
  id: string
  kind: PortfolioResourceKind
  externalId: string
  metadata: Record<string, unknown>
}

export interface PortfolioResourceUse {
  resourceId: string
  projectId: string
  role: string
}

export interface DerivedResourceUse {
  kind: PortfolioResourceKind
  externalId: string
  role: string
  projectId: string
  source: 'manifest'
}

export type PortfolioRuleSeverity = 'info' | 'warn' | 'error'

export interface PortfolioRuleFinding {
  ruleId: string
  severity: PortfolioRuleSeverity
  projectIds: string[]
  /** `${kind}:${externalId}` of the shared resource, when there is one. */
  resourceKey: string | null
  message: string
  evidence: Record<string, unknown>
  suggestedFix: string
}

/** A check that could not decide. Shown as "not checked", never as a finding. */
export interface PortfolioRuleUnknown {
  ruleId: string
  projectIds: string[]
  resourceKey: string | null
  reason: string
}

// ── defensive readers ────────────────────────────────────────────────────────

type Obj = Record<string, unknown>

export function obj(v: unknown): Obj {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {}
}

export function str(v: unknown, max = 300): string | null {
  return typeof v === 'string' && v.trim() && v.trim().length <= max ? v.trim() : null
}

export function strList(v: unknown, max = 50): string[] {
  return Array.isArray(v) ? v.map((x) => str(x)).filter((x): x is string => x !== null).slice(0, max) : []
}

export function names(projects: readonly { id: string; name: string }[], ids: readonly string[]): string {
  const byId = new Map(projects.map((p) => [p.id, p.name]))
  return ids.map((id) => byId.get(id) ?? id.slice(0, 8)).join(', ')
}

export function resourceKey(kind: PortfolioResourceKind, externalId: string): string {
  return `${kind}:${externalId}`
}

export function hostOf(value: string): string {
  try {
    return new URL(value.includes('://') ? value : `https://${value}`).hostname.toLowerCase() || value.toLowerCase()
  } catch {
    return value.toLowerCase()
  }
}
