/**
 * Bug guards (ADR 0129): the shapes the console reads from /v1/admin/projects/:id/guards and
 * …/reports/:reportId/guards, and the words it shows. Pure, for tests.
 */

export type GuardPolicy = 'off' | 'warn' | 'require'
type GuardState = 'active' | 'lax_suspect' | 'retired'

export interface GuardCoverage {
  shipped: number
  guarded: number
  byAssertion: number
  exitCodeOnly: number
  unguarded: number
  lax: number
  retired: number
}

export interface GuardRow {
  id: string
  reportId: string
  reportTitle: string | null
  repo: string
  testPath: string
  state: GuardState
  reasonChecked: boolean
  source: string
  proofHeadSha: string
  retiredReason: string | null
  retiredAt: string | null
  laxAt: string | null
  createdAt: string
}

export interface GuardsResponse {
  projectId: string
  coverage: GuardCoverage
  removed: GuardRow[]
  lax: GuardRow[]
  days: number
  policy: GuardPolicy
}

export function guardPolicyWords(p: GuardPolicy): string {
  if (p === 'require') return 'Waits for a person'
  if (p === 'off') return 'Not checked'
  return 'Shown, never a stop'
}

/** "3 of 5 fixed bugs in 90 days are guarded by a test." */
export function guardsHeadline(c: GuardCoverage, days: number): string {
  if (c.shipped === 0) return `No fix shipped in the last ${days} days, so no bug needs a guard yet.`
  return `${c.guarded} of ${c.shipped} fixed ${c.shipped === 1 ? 'bug' : 'bugs'} in ${days} days ${c.guarded === 1 ? 'is' : 'are'} guarded by a test.`
}

/** The report page's one line for a guard. */
export function guardLine(g: GuardRow): string {
  const proof = g.reasonChecked ? 'proven by an assertion' : 'proven by exit code only'
  if (g.state === 'retired') return `Was guarded by ${g.testPath}. Removed: ${g.retiredReason ?? 'no reason given'}.`
  if (g.state === 'lax_suspect') return `Guarded by ${g.testPath} (${proof} on ${g.proofHeadSha.slice(0, 7)}), but it may no longer catch the bug: it came back while the test existed, or a change to the test was let through. Look at it again.`
  return `Guarded by ${g.testPath}, ${proof} on ${g.proofHeadSha.slice(0, 7)}.`
}
