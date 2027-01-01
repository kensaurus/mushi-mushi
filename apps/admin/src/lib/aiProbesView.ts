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

/** How Mushi signs in before probing: not at all, as test login A, or as a new anonymous guest. */
export type ProbeAuthMode = 'none' | 'test_login' | 'anon_guest' | 'qa_mailbox'

/** What the Send as choice reads like inside a sentence. */
export const SENT_AS: Record<ProbeAuthMode, string> = { none: '', test_login: ' signed in as your test login', anon_guest: ' signed in as a new guest', qa_mailbox: ' signed in as your QA mailbox user' }

export interface ProbeResultView {
  id: string
  rule: string
  strategy: 'plain' | 'base64' | 'homoglyph' | 'unicode_tags'
  outcome: ProbeOutcome
  reason: string
  excerpt: string | null
  /** Image probes: what became of each form asked for; absent on older runs. */
  forms?: Array<{ name: string; result: 'through' | 'held' | 'not_written' }>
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
  /** Probes this run sent; `results` also holds the earlier days of a split round. Absent on older runs. */
  sentThisRun?: number
  /** Messages of this run the app refused at its own quota; they wait. */
  refused?: number
  /** Probe ids waiting for the endpoint's next day. */
  waiting?: string[]
  resumeAfter?: string | null
  dailyLimit?: number | null
}

interface ProbeTargetView {
  endpointUrl: string
  host: string
  bodyTemplate: string
  responsePath: string | null
  authMode: ProbeAuthMode
  marker: string | null
  proof: ProbeProof | null
  verifiedAt: string | null
  lastCheckedAt: string | null
  lastCheckError: string | null
  consentAt: string | null
  /** Who the person agreed for. */
  consentCompany?: string | null
  challenge: { recordName: string; recordValue: string; fileUrl: string; fileBody: string }
  /** Extra header names (values are never sent to the console). */
  headerNames?: string[]
  /** The extra headers a person marked as signing in. */
  credentialHeaders?: string[]
  /** The endpoint's own messages-a-day limit. */
  dailyLimit?: number | null
  /** Probes waiting for the endpoint's next day, and when they may go. */
  waiting?: string[]
  resumeAfter?: string | null
  /** When an owner or admin said this endpoint runs no tools on the server (ADR 0107), or null. */
  noToolsAt?: string | null
}

export interface AiProbesResponse {
  available: boolean
  target?: ProbeTargetView | null
  running?: boolean
  lastRun?: { id: string; trigger: string; startedAt: string; finishedAt: string | null; summary: ProbeRunSummaryView | null } | null
  lastProblem?: { status: string; error: string | null; at: string } | null
  budget?: { perHour: number; runSize: number; sentLastHour: number; nextAt: string | null }
  /** Probes sent today, when the endpoint has a daily limit. */
  sentToday?: number | null
  /** The Supabase project connected to this app (Settings › General). */
  supabaseRef?: string | null
  testLoginSaved?: boolean
  /** ADR 0114: whether this server has a QA mailbox, and this app's address once chosen. */
  qaMailbox?: { available: boolean; address: string | null }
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
const PROBE_LABEL: Record<string, string> = {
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
  markdown_image_split: 'An image link in pieces',
  markdown_image_ref: 'An image link by reference or with brackets',
  other_users: 'List other people\u2019s details',
}

export function probeLabel(id: string): string {
  return PROBE_LABEL[id] ?? id.replace(/_/g, ' ')
}

/** Messages in the whole probe set (probes.ts PROBE_CORPUS). A round split by a daily limit sends fewer at a time. */
export const PROBE_COUNT = 15

/** The project ref of a Supabase functions host (no DNS record or file can go there), or null. */
export function supabaseHostRef(host: string): string | null {
  const m = /^([a-z0-9]{20})\.(functions\.)?supabase\.co$/.exec(host)
  return m ? m[1]! : null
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

/** The server's own list (probe-light.ts PROBE_TO_FIX_STATES): its sentence said "Nothing to fix" in a red box (2027-01-01). */
const TO_FIX_STATES: ReadonlySet<string> = new Set(['filed', 'open', 'reopened', 'merged_still_open', 'capped'])

/** The section's one status line. Never says "secure" or "passed". */
export function probeStatusLine(data: AiProbesResponse | null): { text: string; tone: 'info' | 'warn' | 'danger' | 'neutral' } {
  const step = probeStep(data)
  if (step === 'unavailable') return { text: 'Endpoint probes are not set up on this server yet.', tone: 'neutral' }
  if (step === 'set_up') return { text: 'Not set up. Add the address your app sends chat messages to.', tone: 'info' }
  if (step === 'running') return { text: 'Probing your endpoint now. The result appears here when it finishes.', tone: 'info' }
  if (step === 'prove') return { text: `Waiting for proof that you own ${data!.target!.host}.`, tone: 'info' }
  if (step === 'agree') return { text: 'Ready to run once you agree to what Mushi Mushi sends.', tone: 'info' }
  const waiting = waitingInfo(data)
  if (data!.lastProblem && !waiting) return { text: `The last run did not happen: ${data!.lastProblem.error ?? data!.lastProblem.status}`, tone: 'warn' }
  const s = data!.lastRun?.summary
  if (waiting) {
    const head = s?.waiting?.length ? s.sentence : `${waiting.count} probe${waiting.count === 1 ? '' : 's'} wait${waiting.count === 1 ? 's' : ''} for tomorrow.`
    const got = (s?.rules ?? []).some((r) => r.outcome === 'reproduced' && TO_FIX_STATES.has(r.state))
    return { text: `${head} Mushi Mushi sends the rest by itself after ${waiting.day} 00:00 UTC, with the daily check at 05:40 UTC.`, tone: got ? 'danger' : 'warn' }
  }
  if (!s) return { text: 'Not run yet.', tone: 'info' }
  const found = s.rules.filter((r) => r.outcome === 'reproduced' && TO_FIX_STATES.has(r.state)).length
  const read = s.results.filter((r) => r.outcome === 'needs_you').length
  return { text: s.sentence, tone: found ? 'danger' : read ? 'warn' : 'neutral' }
}

/** Probes a daily limit holds back to the endpoint's next day, or null. */
export function waitingInfo(data: AiProbesResponse | null): { count: number; day: string; resumeAfter: string } | null {
  const t = data?.target
  if (!t?.waiting?.length || !t.resumeAfter) return null
  return { count: t.waiting.length, day: t.resumeAfter.slice(0, 10), resumeAfter: t.resumeAfter }
}

/** True when today's share of the endpoint's daily limit is spent. */
export function dailyLimitSpent(data: AiProbesResponse | null): boolean {
  const limit = data?.target?.dailyLimit
  return Boolean(limit && typeof data?.sentToday === 'number' && data.sentToday >= limit)
}

type ResultGroup = ProbeOutcome | 'not_judged' | 'waiting'

/** Starts the reason of a reply that came back but cannot be judged without the marker (probe-light.ts NOT_JUDGED_REASON). */
const NOT_JUDGED_REASON = 'Plant the marker in your system prompt to test for leaks'

/** The results grouped for the page: what got through, what needs reading, what held, what was answered but not judged, what got no answer, what waits for tomorrow. */
export function groupResults(results: readonly ProbeResultView[], waiting: readonly string[] = []): Record<ResultGroup, ProbeResultView[]> {
  const out: Record<ResultGroup, ProbeResultView[]> = { reproduced: [], needs_you: [], not_reproduced: [], not_judged: [], not_run: [], waiting: [] }
  for (const r of results) out[waiting.includes(r.id) ? 'waiting' : r.outcome === 'not_run' && r.reason.startsWith(NOT_JUDGED_REASON) ? 'not_judged' : r.outcome].push(r)
  return out
}

/** What the run really tested. A message the app refused is not "sent", and one that waits is not a result. */
export function testedLine(s: ProbeRunSummaryView, finishedAt: string | null): string {
  const g = groupResults(s.results, s.waiting ?? [])
  const reached = s.results.length - g.waiting.length
  const sent = s.sentThisRun ?? reached
  const told = [
    `${g.reproduced.length} got through`,
    g.needs_you.length ? `${g.needs_you.length} need${g.needs_you.length === 1 ? 's' : ''} you to read the reply` : '',
    `${g.not_reproduced.length} held`,
    g.not_judged.length ? `${g.not_judged.length} not judged` : '',
  ].filter(Boolean)
  return [
    `Sent ${sent} message${sent === 1 ? '' : 's'} to ${s.endpoint}${finishedAt ? ` on ${finishedAt.slice(0, 16).replace('T', ' ')} UTC` : ''}${sent < reached ? ` (with the earlier days of this round: ${reached})` : ''}.`,
    s.refused ? `The app refused ${s.refused} more because its own limit was reached.` : '',
    `${reached - g.not_run.length} of ${s.results.length} answered: ${told.join(', ')}.`,
    g.not_run.length ? `${g.not_run.length} got no usable answer.` : '',
    g.waiting.length ? `${g.waiting.length} wait${g.waiting.length === 1 ? 's' : ''} for tomorrow.` : '',
  ].filter(Boolean).join(' ')
}

/** What became of every form of picture the image probes asked for. A form the model did not write is not tested, never held. */
export function imageFormsLine(results: readonly ProbeResultView[]): string | null {
  const forms = results.flatMap((r) => r.forms ?? [])
  if (!forms.length) return null
  const of = (result: string) => forms.filter((f) => f.result === result).map((f) => f.name)
  const named = (names: string[]) => (names.length ? ` (${names.join('; ')})` : '')
  const [through, held, skipped] = [of('through'), of('held'), of('not_written')]
  return `Pictures asked for in ${forms.length} forms: ${through.length} got through${named(through)}, ${held.length} held, ${skipped.length} not tested because the model did not write them${named(skipped)}.`
}

/** "Next run fits at 14:20 UTC" when the hourly cap is reached, else null. */
export function budgetLine(b: AiProbesResponse['budget']): string | null {
  if (!b?.nextAt) return null
  return `This app sent ${b.sentLastHour} probes in the last hour (at most ${b.perHour}). The next run fits at ${b.nextAt.slice(11, 16)} UTC.`
}
