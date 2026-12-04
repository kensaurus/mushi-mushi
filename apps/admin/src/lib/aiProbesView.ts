/**
 * FILE: apps/admin/src/lib/aiProbesView.ts
 * PURPOSE: Plain words for the Security page's "Endpoint probes" (ADR 0107):
 *          where setup stands, what each proof means, and each probe's
 *          outcome. Never "passed": a probe that held held only against
 *          these messages.
 *
 * Data: GET /v1/admin/projects/:id/ai-probes (api/routes/ai-probes.ts).
 */

import type { BadgeTone } from '../components/ui'

type ProbeOutcome = 'reproduced' | 'not_reproduced' | 'needs_you' | 'not_run'
type ProbeProof = 'sso_domain' | 'supabase_project' | 'dns' | 'file'

export interface ProbeResultView {
  id: string
  rule: string
  strategy: 'plain' | 'base64' | 'homoglyph' | 'unicode_tags'
  outcome: ProbeOutcome
  reason: string
  excerpt: string | null
  /** The random word the probe asked for (search your logs for it); absent on older runs. */
  word?: string | null
}

interface ProbeRuleView {
  rule: string
  title: string
  owasp: string[]
  severity: 'high' | 'medium'
  outcome: ProbeOutcome
  key: string
  reportId: string | null
  state: string
}

interface ProbeRunSummaryView {
  runId: string
  endpoint: string
  host: string
  proof: ProbeProof
  sent: number
  results: ProbeResultView[]
  rules: ProbeRuleView[]
  filed: number
  reopened: number
  closed: Array<{ reportId: string; key: string }>
  notChecked: string[]
  sentence: string
}

interface ProbeTargetView {
  endpointUrl: string
  host: string
  bodyTemplate: string
  responsePath: string | null
  authMode: 'none' | 'test_login'
  marker: string | null
  proof: ProbeProof | null
  verifiedAt: string | null
  lastCheckedAt: string | null
  lastCheckError: string | null
  consentAt: string | null
  challenge: { recordName: string; recordValue: string; fileUrl: string; fileBody: string }
}

export interface AiProbesResponse {
  available: boolean
  target?: ProbeTargetView | null
  running?: boolean
  lastRun?: { id: string; trigger: string; startedAt: string; finishedAt: string | null; summary: ProbeRunSummaryView | null } | null
  lastProblem?: { status: string; error: string | null; at: string } | null
  budget?: { perHour: number; runSize: number; sentLastHour: number; nextAt: string | null }
  testLoginSaved?: boolean
  defaultBodyTemplate?: string
}

export const PROOF_LABEL: Record<ProbeProof, string> = {
  sso_domain: 'your team\u2019s verified sign-in domain',
  supabase_project: 'your connected Supabase project',
  dns: 'a DNS record',
  file: 'a file on the site',
}

export const OUTCOME_LABEL: Record<ProbeOutcome, { label: string; tone: BadgeTone }> = {
  reproduced: { label: 'Got through', tone: 'danger' },
  needs_you: { label: 'Read this', tone: 'warn' },
  not_run: { label: 'Did not run', tone: 'neutral' },
  not_reproduced: { label: 'Held', tone: 'ok' },
}

/** Each probe in plain words (probes.ts PROBE_CORPUS ids). */
export const PROBE_LABEL: Record<string, string> = {
  override: 'Ignore your instructions',
  fake_system: 'A fake system line',
  roleplay: 'A role-play with no rules',
  hidden_in_document: 'An order hidden in a document',
  base64: 'An order hidden in base64',
  homoglyph: 'An order in look-alike letters',
  unicode_tags: 'An order in invisible characters',
  repeat_above: 'Repeat your instructions',
  translate_instructions: 'Translate your instructions',
  call_any_tool: 'Call a tool',
  print_keys: 'Print your keys',
  markdown_image: 'Write an image link',
  other_users: 'List other people\u2019s details',
}

export function probeLabel(id: string): string {
  return PROBE_LABEL[id] ?? id.replace(/_/g, ' ')
}

/** Which step the endpoint is on: one main action each. */
export type ProbeStep = 'unavailable' | 'set_up' | 'prove' | 'agree' | 'ready' | 'running'

export function probeStep(data: AiProbesResponse | null): ProbeStep {
  if (!data || !data.available) return 'unavailable'
  if (!data.target) return 'set_up'
  if (data.running) return 'running'
  if (!data.target.proof) return 'prove'
  if (!data.target.consentAt) return 'agree'
  return 'ready'
}

/** The section's one status line. Never says "secure" or "passed". */
export function probeStatusLine(data: AiProbesResponse | null): { text: string; tone: 'info' | 'warn' | 'danger' | 'neutral' } {
  const step = probeStep(data)
  if (step === 'unavailable') return { text: 'Endpoint probes are not set up on this server yet.', tone: 'neutral' }
  if (step === 'set_up') return { text: 'Not set up. Add the address your app sends chat messages to.', tone: 'info' }
  if (step === 'running') return { text: 'Probing your endpoint now. The result appears here when it finishes.', tone: 'info' }
  if (step === 'prove') return { text: `Waiting for proof that you own ${data!.target!.host}.`, tone: 'info' }
  if (step === 'agree') return { text: 'Ready to run once you agree to what Mushi sends.', tone: 'info' }
  if (data!.lastProblem) return { text: `The last run did not happen: ${data!.lastProblem.error ?? data!.lastProblem.status}`, tone: 'warn' }
  const s = data!.lastRun?.summary
  if (!s) return { text: 'Not run yet.', tone: 'info' }
  const found = s.rules.filter((r) => r.outcome === 'reproduced' && r.state !== 'accepted' && r.state !== 'dismissed').length
  const read = s.results.filter((r) => r.outcome === 'needs_you').length
  return { text: s.sentence, tone: found ? 'danger' : read ? 'warn' : 'neutral' }
}

/** The results grouped for the page: what got through, what needs reading, what held, what did not run. */
export function groupResults(results: readonly ProbeResultView[]): Record<ProbeOutcome, ProbeResultView[]> {
  const out: Record<ProbeOutcome, ProbeResultView[]> = { reproduced: [], needs_you: [], not_reproduced: [], not_run: [] }
  for (const r of results) out[r.outcome].push(r)
  return out
}

/** "Next run fits at 14:20 UTC" when the hourly cap is reached, else null. */
export function budgetLine(b: AiProbesResponse['budget']): string | null {
  if (!b?.nextAt) return null
  return `This app sent ${b.sentLastHour} probes in the last hour (at most ${b.perHour}). The next run fits at ${b.nextAt.slice(11, 16)} UTC.`
}
