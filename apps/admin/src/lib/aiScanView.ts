/**
 * FILE: apps/admin/src/lib/aiScanView.ts
 * PURPOSE: Plain words for the Security page's "AI and agents" section
 *          (ADR 0101): the status line, each finding's state, and what did
 *          not run. Never "secure": nothing found means only that nothing
 *          was found in the checks that ran.
 *
 * Data: GET /v1/admin/projects/:id/ai-scan (api/routes/ai-scan.ts).
 */

import type { BadgeTone } from '../components/ui'

export type AiSeverity = 'high' | 'medium' | 'low' | 'info'
export type AiState = 'open' | 'fixing' | 'reopened' | 'merged_rescan_pending' | 'merged_still_open' | 'closed_proven' | 'dismissed' | 'closed'
type AiScanner = 'agent_rules' | 'mcp_config' | 'llm_calls'

export interface AiFindingView {
  reportId: string
  key: string | null
  ruleId: string | null
  title: string
  why: string | null
  fix: string | null
  severity: AiSeverity | null
  scanner: AiScanner | 'endpoint_probes' | null
  file: string | null
  line: number | null
  owasp: string[]
  state: AiState
  proof: string | null
  updatedAt: string | null
  /** Endpoint probes: the kinds of instruction the finding is about, and the ones that opened it again. */
  kinds?: InjectionKind[]
  newKinds?: InjectionKind[]
}

/** Typed by the person using the app, or hidden in text the model reads (probe-light.ts). */
export type InjectionKind = 'typed' | 'hidden'

export interface AiRunFinding {
  key: string
  ruleId: string
  severity: AiSeverity
  title: string
  message: string
  file: string
  line: number
  guess: boolean
  owasp: string[]
  reportId: string | null
  state: string
  accepted: { reason: string | null; at: string | null } | null
}

export interface AiRunSummary {
  origin: 'cli' | 'github'
  commitSha: string | null
  scanned: Record<AiScanner, number>
  complete: Record<AiScanner, boolean>
  modelCallFiles: number
  findings: AiRunFinding[]
  more: number
  /** What this run changed (absent on runs recorded before these fields). */
  filed?: number
  reopened?: number
  closed?: Array<{ reportId: string; key: string }>
  toolsToApprove: string[]
  notChecked: string[]
  sentence: string
}

interface AcceptedEntry {
  key: string
  reason: string | null
  at: string | null
  kinds?: InjectionKind[]
}

export interface AiScanResponse {
  available: boolean
  githubConnected?: boolean
  running?: boolean
  lastRun?: { id: string; origin: 'cli' | 'github'; trigger: string; commitSha: string | null; startedAt: string; finishedAt: string | null; summary: AiRunSummary | null } | null
  lastProblem?: { status: string; error: string | null; at: string } | null
  findings?: AiFindingView[]
  settings?: { rulesOff: Array<{ ruleId: string; reason: string | null }>; accepted: AcceptedEntry[]; pinnedTools: number; updatedAt: string | null }
}

/** A finding no agent may fix: opening the repo, or loading its skills, is what runs the script, so its steps are for a person (the server's NO_AGENT_RULES). */
export function fixedByHand(f: { ruleId: string | null }): boolean {
  return f.ruleId === 'agent_autorun_planted' || f.ruleId === 'skill_packed_code'
}

export const AI_SEVERITY_LABEL: Record<AiSeverity, { label: string; tone: BadgeTone }> = {
  high: { label: 'High', tone: 'danger' },
  medium: { label: 'Medium', tone: 'warn' },
  low: { label: 'Low', tone: 'neutral' },
  info: { label: 'Note', tone: 'neutral' },
}

export const AI_STATE_LABEL: Record<AiState, { label: string; tone: BadgeTone }> = {
  open: { label: 'Open', tone: 'danger' },
  fixing: { label: 'Fix in progress', tone: 'info' },
  reopened: { label: 'Back again', tone: 'danger' },
  merged_rescan_pending: { label: 'Merged, re-scan pending', tone: 'info' },
  merged_still_open: { label: 'Merged, still found', tone: 'warn' },
  closed_proven: { label: 'Closed, proven', tone: 'ok' },
  dismissed: { label: 'Dismissed', tone: 'neutral' },
  closed: { label: 'Closed', tone: 'neutral' },
}

const SCANNER_LABEL: Record<AiScanner, string> = {
  agent_rules: 'Agent skills and rules',
  mcp_config: 'MCP servers',
  llm_calls: 'Model calls in your code',
}

export const CLI_COMMAND = 'npx mushi-mushi security scan --push'

/**
 * What a run that read only part of the repo leads with, on the AI and agents section and on
 * "Ready to ship?" alike (walk r9 #12). Its word stays "Not checked" (ADR 0118: a check that ran
 * in part proves nothing about the rest), so the line says how much it read and that the rest is
 * not checked, before what the part it read found. A run stores the files each scanner read, not
 * how many the repo has, so the line gives the count read ("300 files for model calls in your
 * code") and never an invented total; a run without counts names the part only. Null when it read
 * everything.
 */
export function partialReadNote(summary: { complete?: Partial<Record<AiScanner, boolean>>; scanned?: Partial<Record<AiScanner, number>> } | null | undefined): string | null {
  const cut = (['agent_rules', 'mcp_config', 'llm_calls'] as const).filter((s) => summary?.complete?.[s] === false)
  if (!cut.length) return null
  const name = (s: AiScanner) => (/^[A-Z]{2}/.test(SCANNER_LABEL[s]) ? SCANNER_LABEL[s] : SCANNER_LABEL[s].charAt(0).toLowerCase() + SCANNER_LABEL[s].slice(1))
  const counted = cut.every((s) => typeof summary?.scanned?.[s] === 'number')
  if (!counted) return `It read only part of your repo (${cut.map(name).join(', ')}); the rest is not checked.`
  const parts = cut.map((s) => `${summary!.scanned![s]} ${summary!.scanned![s] === 1 ? 'file' : 'files'} for ${name(s)}`)
  return `It read only part of your repo: ${parts.join(', ')}; the rest is not checked.`
}

const ACTIVE: readonly AiState[] = ['open', 'fixing', 'reopened', 'merged_rescan_pending', 'merged_still_open']

/** An example reason for "Meant to be this way?", fitting the kind of finding. */
export function acceptExample(scanner: AiFindingView['scanner']): string {
  if (scanner === 'endpoint_probes') return 'Our app shows replies as plain text'
  if (scanner === 'mcp_config') return 'Our own package, released with this repo'
  if (scanner === 'llm_calls') return 'A test fixture, not a real key'
  return 'Read by the agent only in our own CI'
}

export function activeAiFindings(findings: readonly AiFindingView[]): AiFindingView[] {
  return findings.filter((f) => ACTIVE.includes(f.state))
}

/** Unfiled findings of the latest run: guesses and low ones, not accepted or turned off. */
export function worthALook(run: AiRunSummary | null | undefined, filedKeys: ReadonlySet<string> = new Set()): AiRunFinding[] {
  // A listed item a person filed to fix shows under To fix, not twice.
  return (run?.findings ?? []).filter((f) => f.state === 'listed' && !filedKeys.has(f.key))
}

/** Keys of findings a person filed and that are not closed: those show under To fix, not as worth a look. */
export function filedAiKeys(findings: readonly AiFindingView[]): Set<string> {
  return new Set(findings.filter((f) => !['closed_proven', 'dismissed', 'closed'].includes(f.state)).map((f) => f.key ?? ''))
}

/**
 * The one status line. Never says "secure". `withProbes: false` leaves the endpoint probes' findings
 * out, for "Ready to ship?": they have a row of their own there, and the AI row said "Not checked"
 * over "1 to fix, 1 high", the probe's finding a second time (console walk, 2027-01-01).
 */
export function aiStatusLine(data: AiScanResponse | null, { withProbes = true }: { withProbes?: boolean } = {}): { text: string; tone: 'info' | 'warn' | 'danger' | 'neutral' } {
  if (!data) return { text: 'Loading.', tone: 'info' }
  if (!data.available) return { text: 'The AI and agents scan is not set up on this server yet.', tone: 'neutral' }
  if (data.running) return { text: 'Scanning your repo now. The result appears here when it finishes.', tone: 'info' }
  if (data.lastProblem) return { text: `The last scan did not finish: ${data.lastProblem.error ?? data.lastProblem.status}.`, tone: 'warn' }
  if (!data.lastRun) {
    // No command in a status line (2026-12-05): the AI and agents section shows it once, under a disclosure.
    return { text: data.githubConnected ? 'Not scanned yet. Scan now, or run the scan in your own CI.' : 'Not scanned yet. Connect GitHub, or run the scan in your own CI.', tone: 'info' }
  }
  const active = activeAiFindings(data.findings ?? []).filter((f) => withProbes || f.scanner !== 'endpoint_probes')
  const high = active.filter((f) => f.severity === 'high').length
  const worth = worthALook(data.lastRun.summary, filedAiKeys(data.findings ?? [])).length
  if (active.length) return { text: `${active.length} to fix${high ? `, ${high} high` : ''}${worth ? `, ${worth} worth a look` : ''}.`, tone: high ? 'danger' : 'warn' }
  // A run that read only part of the repo proves nothing about the rest (N4). Runs stored before
  // r8 say "in the checks that ran" beside a "Not checked" row (walk #12), so the line is built
  // here: what was not read first (partialReadNote), then what the part it read found (r9 #12).
  const note = partialReadNote(data.lastRun.summary)
  if (note) {
    return { text: `${note} ${worth ? `In the part it read: nothing to fix, ${worth} worth a look.` : 'In the part it read: nothing found.'}`, tone: 'neutral' }
  }
  return { text: data.lastRun.summary?.sentence ?? 'Nothing found in the checks that ran.', tone: 'neutral' }
}

/**
 * A not-checked line without its "Run <command> in CI" sentence: the section shows the command once
 * (live walk 2026-12-05: the same command three times on the Security page).
 */
export function withoutScanCommand(text: string): string {
  return text.split(/(?<=\.)\s+/).filter((s) => !s.includes(CLI_COMMAND)).join(' ')
}

/** Where and how much the latest run read, and whether each scanner read everything. */
export function coverageLine(run: AiRunSummary): string {
  const where = run.origin === 'github' ? 'your GitHub repo' : 'the CLI'
  const parts = (['agent_rules', 'mcp_config', 'llm_calls'] as const).map((s) => `${SCANNER_LABEL[s]}: ${run.scanned[s]} file${run.scanned[s] === 1 ? '' : 's'}${run.complete[s] ? '' : ' (partial)'}`)
  return `Read by ${where}${run.commitSha ? ` at ${run.commitSha.slice(0, 7)}` : ''}. ${parts.join('; ')}. ${run.modelCallFiles} source file${run.modelCallFiles === 1 ? ' calls' : 's call'} a model.`
}

/**
 * What the latest run changed: the findings it proved closed, and one line
 * with how many it closed, filed new and found back again.
 */
export function runChanges(run: AiRunSummary, findings: readonly AiFindingView[]): { closed: AiFindingView[]; line: string } {
  const ids = new Set((run.closed ?? []).map((c) => c.reportId))
  const closed = findings.filter((f) => ids.has(f.reportId))
  const n = ids.size
  const parts: string[] = []
  if (n) parts.push(`closed ${n}`)
  if (run.filed) parts.push(`filed ${run.filed} new`)
  if (run.reopened) parts.push(`found ${run.reopened} back again`)
  const line = parts.length
    ? `This scan ${parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : parts[0]}.`
    : 'This scan closed nothing and filed nothing new.'
  return { closed, line }
}

export function whereLine(f: { file: string | null; line: number | null }): string | null {
  if (!f.file) return null
  return f.line ? `${f.file}:${f.line}` : f.file
}

const keptEntry = (a: AcceptedEntry) => ({ key: a.key, ...(a.reason ? { reason: a.reason } : {}), ...(a.at ? { at: a.at } : {}), ...(a.kinds?.length ? { kinds: a.kinds } : {}) })

/** Only the endpoint probes' injection finding has kinds: one key for typed and hidden instructions. */
function hasKinds(key: string | null): boolean {
  return Boolean(key?.startsWith('ai_probe:probe_injection:'))
}

/** The kinds an accept of this finding covers: what it is about, with what was accepted before. None for a finding without kinds. */
export function kindsToAccept(settings: AiScanResponse['settings'] | null | undefined, f: { key: string | null; kinds?: InjectionKind[] }): InjectionKind[] {
  if (!hasKinds(f.key)) return []
  const before = settings?.accepted.find((a) => a.key === f.key)
  const all = [...(before ? (before.kinds ?? ['typed']) : []), ...(f.kinds?.length ? f.kinds : ['typed'])]
  return (['typed', 'hidden'] as const).filter((k) => all.includes(k))
}

const KIND_WORDS: Record<InjectionKind, string> = { typed: 'an instruction a user types', hidden: 'an instruction hidden in a document' }

/** What an accept or a dismiss of this finding covers, in a sentence. Null for a finding without kinds. */
export function kindsCovered(kinds: readonly InjectionKind[]): string | null {
  if (!kinds.length) return null
  if (kinds.length > 1) return `This covers ${KIND_WORDS.typed} and ${KIND_WORDS.hidden}.`
  const other = kinds[0] === 'typed' ? 'hidden' : 'typed'
  return `This covers only ${KIND_WORDS[kinds[0]!]}. If ${KIND_WORDS[other]} gets through, the finding opens again.`
}

/** The coverage of a closed finding: its acceptance, else its dismissal. One accepted before the kinds were kept covers typed only, and says so. */
export function closedCoverage(settings: AiScanResponse['settings'] | null | undefined, f: AiFindingView): string | null {
  if (!hasKinds(f.key) || f.state !== 'dismissed') return null
  const entry = settings?.accepted.find((a) => a.key === f.key)
  const line = kindsCovered(kindsToAccept(settings, f))
  const old = entry ? !entry.kinds?.length : !f.kinds?.length
  return old ? `${entry ? 'Accepted' : 'Dismissed'} before Mushi Mushi kept the two kinds apart. ${line}` : line
}

/** Why a finding a person had accepted or dismissed is open again, or null. */
export function openedAgainLine(f: AiFindingView): string | null {
  if (!f.newKinds?.length || !(f.state === 'reopened' || f.state === 'open')) return null
  return `Open again: when it was accepted or dismissed, ${f.newKinds.map((k) => KIND_WORDS[k]).join(' and ')} had not got through. Now it has.`
}

/** The settings payload that accepts one finding by key, keeping every other choice. */
export function withAcceptedKey(settings: NonNullable<AiScanResponse['settings']>, key: string, reason: string, at: string, kinds: InjectionKind[] = []): Record<string, unknown> {
  const rules: Record<string, { enabled: boolean; reason?: string }> = {}
  for (const r of settings.rulesOff) rules[r.ruleId] = { enabled: false, ...(r.reason ? { reason: r.reason } : {}) }
  const accepted: Array<ReturnType<typeof keptEntry>> = settings.accepted.filter((a) => a.key !== key).map(keptEntry)
  accepted.push({ key, reason, at, ...(kinds.length ? { kinds } : {}) })
  return { rules, accepted }
}

/** The accept list without one key: Reopen puts the finding back on the next scan. */
export function withoutAcceptedKey(settings: NonNullable<AiScanResponse['settings']>, key: string): Record<string, unknown> {
  const rules: Record<string, { enabled: boolean; reason?: string }> = {}
  for (const r of settings.rulesOff) rules[r.ruleId] = { enabled: false, ...(r.reason ? { reason: r.reason } : {}) }
  const accepted = settings.accepted.filter((a) => a.key !== key).map(keptEntry)
  return { rules, accepted }
}

/** Why a person accepted this finding, and when, or null. */
export function acceptedNote(settings: AiScanResponse['settings'] | null | undefined, key: string | null): { reason: string | null; at: string | null } | null {
  if (!settings || !key) return null
  const a = settings.accepted.find((x) => x.key === key)
  return a ? { reason: a.reason ?? null, at: a.at ?? null } : null
}

export interface TokenReportView {
  days: number
  sampled: boolean
  calls: number
  costUsd: number
  stages: Array<{ stage: string; calls: number; costUsd: number; share: number; inputMedian: number; inputP95: number; outputMedian: number; cacheReadRate: number | null; failRate: number; models: string[] }>
  suggestions: Array<{ kind: string; stage: string; text: string }>
}

/** One line per stage: calls, spend share, input median/p95, cache read rate. */
export function stageLine(s: TokenReportView['stages'][number]): string {
  const cache = s.cacheReadRate === null ? 'no cache data' : `${Math.round(s.cacheReadRate * 100)}% from cache`
  return `${s.calls} calls, ${Math.round(s.share * 100)}% of spend, input ${s.inputMedian} median / ${s.inputP95} p95 tokens, ${cache}`
}

/**
 * What the page's one Scan now will run, and what it cannot run and why, so
 * the result says what was skipped instead of failing quietly.
 */
export function scanPlan(
  sec: { available: boolean; supabaseConnected?: boolean; running?: boolean } | null,
  ai: AiScanResponse | null,
): { supabase: boolean; ai: boolean; running: boolean; skipped: string[] } {
  const supabase = Boolean(sec?.available && sec.supabaseConnected)
  const aiOk = Boolean(ai?.available && ai.githubConnected)
  const skipped: string[] = []
  if (sec?.available && !sec.supabaseConnected) skipped.push('your Supabase data (connect Supabase on Connect).')
  if (ai?.available && !ai.githubConnected) skipped.push(`your repo's agents and model calls (connect GitHub on Connect, or run ${CLI_COMMAND}).`)
  return { supabase, ai: aiOk, running: Boolean((supabase && sec?.running) || (aiOk && ai?.running)), skipped }
}
