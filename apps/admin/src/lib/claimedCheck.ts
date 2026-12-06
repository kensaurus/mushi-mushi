/**
 * FILE: apps/admin/src/lib/claimedCheck.ts
 * PURPOSE: The free check a new account signed up from (ADR 0075 §10, A1 =
 *          a diagnosis of your own app). The docs site's check report links
 *          to `/signup?check=<id>`; signupAttribution.ts stores the id on the
 *          user, and onboarding shows that report's failed checks as the
 *          first thing the person sees, before the pre-written sample.
 *
 *          The report comes from the same public route the docs page reads
 *          (`GET /v1/public/production-check/:id`, packages/server/.../
 *          production-check.ts): anyone holding the id can already read it,
 *          so nothing here grants access to anything new. Nothing is written.
 *          Reports are deleted 90 days after the check (retention-sweep).
 */

export type ClaimedSeverity = 'high' | 'medium' | 'low'

interface ClaimedFinding {
  rule: string
  severity: ClaimedSeverity
  title: string
  why: string
  fix: string
  /** What to paste into an AI builder; older reports have none. */
  prompt?: string
}

interface ClaimedCheck {
  id: string
  url: string
  status: 'running' | 'done' | 'failed'
  findings: ClaimedFinding[]
  created_at: string
}

export type ClaimedCheckState =
  | { phase: 'none' }
  | { phase: 'loading' }
  | { phase: 'gone' }
  | { phase: 'error' }
  | { phase: 'ready'; check: ClaimedCheck }

const SEVERITY_ORDER: Record<ClaimedSeverity, number> = { high: 0, medium: 1, low: 2 }

/** At most this many findings are shown; the rest stay in the full report. */
const CLAIMED_CHECK_MAX_FINDINGS = 5

/** The full report on the docs site, the page the person came from. */
export function claimedCheckReportUrl(id: string): string {
  return `https://kensaur.us/mushi-mushi/docs/check?id=${encodeURIComponent(id)}`
}

function isSeverity(v: unknown): v is ClaimedSeverity {
  return v === 'high' || v === 'medium' || v === 'low'
}

/**
 * Keep only well-formed findings: the body is public JSON, so shape it before rendering.
 * @internal Exported for unit tests only.
 */
export function parseClaimedCheck(raw: unknown): ClaimedCheck | null {
  if (!raw || typeof raw !== 'object') return null
  const d = raw as Record<string, unknown>
  if (typeof d.id !== 'string' || typeof d.url !== 'string' || typeof d.created_at !== 'string') return null
  if (d.status !== 'running' && d.status !== 'done' && d.status !== 'failed') return null
  const findings: ClaimedFinding[] = []
  for (const f of Array.isArray(d.findings) ? d.findings : []) {
    if (!f || typeof f !== 'object') continue
    const r = f as Record<string, unknown>
    if (typeof r.title !== 'string' || typeof r.why !== 'string' || typeof r.fix !== 'string' || !isSeverity(r.severity)) continue
    findings.push({
      rule: typeof r.rule === 'string' ? r.rule : '',
      severity: r.severity,
      title: r.title,
      why: r.why,
      fix: r.fix,
      ...(typeof r.prompt === 'string' && r.prompt.trim() ? { prompt: r.prompt } : {}),
    })
  }
  return { id: d.id, url: d.url, status: d.status, findings, created_at: d.created_at }
}

/** Worst first, at most {@link CLAIMED_CHECK_MAX_FINDINGS}. */
export function worstFindings(check: ClaimedCheck): ClaimedFinding[] {
  return [...check.findings]
    .sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity])
    .slice(0, CLAIMED_CHECK_MAX_FINDINGS)
}

/** "kensaur.us/glot-it": host plus path, the way the check report names a site. */
export function checkedAddress(url: string): string {
  try {
    const u = new URL(url)
    return `${u.host}${u.pathname.replace(/\/+$/, '')}`
  } catch {
    return url
  }
}

/**
 * A name for the new app from the checked address: the last path segment
 * when the app lives under a path (kensaur.us/glot-it → "glot-it"), else the
 * host without "www." (example.com → "example.com").
 */
export function suggestedAppName(url: string): string {
  try {
    const u = new URL(url)
    const segment = u.pathname.split('/').filter(Boolean).pop()
    return (segment ?? u.host.replace(/^www\./, '')).slice(0, 60)
  } catch {
    return ''
  }
}

/** What to paste into the person's editor or AI builder for one finding. */
export function findingPrompt(f: Pick<ClaimedFinding, 'prompt' | 'fix'>): string {
  return f.prompt?.trim() || f.fix
}

/** Load the public report. 404 = deleted (90-day retention) or never existed. */
export async function loadClaimedCheck(
  apiBase: string,
  id: string,
  fetchImpl: typeof fetch = fetch,
): Promise<ClaimedCheckState> {
  try {
    const res = await fetchImpl(`${apiBase}/v1/public/production-check/${encodeURIComponent(id)}`)
    if (res.status === 404) return { phase: 'gone' }
    if (!res.ok) return { phase: 'error' }
    const body = (await res.json()) as { ok?: boolean; data?: unknown }
    const check = body?.ok ? parseClaimedCheck(body.data) : null
    return check ? { phase: 'ready', check } : { phase: 'error' }
  } catch {
    return { phase: 'error' }
  }
}
