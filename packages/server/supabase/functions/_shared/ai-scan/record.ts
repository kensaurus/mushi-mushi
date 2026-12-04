/**
 * FILE: packages/server/supabase/functions/_shared/ai-scan/record.ts
 * PURPOSE: Record one AI and agents scan (ADR 0101): the I/O around core.ts.
 *
 *   1. The app's choices: rules turned off, findings accepted as meant to be
 *      this way, approved MCP tool pins (ai_scan_settings).
 *   2. Severity, title and words come from core.ts's rule table, never from
 *      the caller: a pushed finding names a rule, a file, a line and a label.
 *   3. Filed: facts at medium or above, one open `ai_scan` report per key.
 *      Listed only: guesses (ADR 0075 §7: a guess is not a bug) and low or
 *      info findings. A dismissed key is never filed again; a proven-closed
 *      one that comes back reopens; a merged fix that still shows stays
 *      "merged, not fixed yet".
 *   4. Closed, proven: an open report whose finding is gone, but only when
 *      the scanner that found it read everything this run (complete). A
 *      partial run (a sub-folder, the file limit, GitHub's capped source read)
 *      never closes anything it may not have read. A tool-pin finding closes
 *      only on a run that listed the tools.
 *   5. One ai_scan_runs row per run: counts, findings (path, line, rule,
 *      label), what did not run and why. Never file text.
 */

import type { getServiceClient } from '../db.ts'
import { log } from '../logger.ts'
import {
  AI_RULE_IDS,
  AI_RULES,
  AI_SCANNERS,
  aiSeverityFiles,
  diffToolPins,
  normalizeAiPath,
  type AiFinding,
  type AiRuleId,
  type AiScanner,
  type AiScanSeverity,
} from './core.ts'

type Db = ReturnType<typeof getServiceClient>

const slog = log.child('ai-scan')

export const AI_SCAN_SOURCE = 'ai_scan'
export const AI_OPEN_STATUSES = ['new', 'queued', 'pending', 'submitted', 'classified', 'triaged', 'grouped', 'reopened', 'fixing', 'in_progress'] as const
const MERGED_STATUS = 'fixed'
const PROVEN_STATUSES = ['verified', 'resolved']
export const AI_MAX_NEW_REPORTS = 25
/** Findings kept in a run's summary; the rest are counted. */
export const AI_MAX_SUMMARY_FINDINGS = 400
export const AI_MAX_PINS = 500
const TOOL_RULES: readonly AiRuleId[] = ['mcp_tool_poisoning', 'mcp_tool_changed']

export type AiScanOrigin = 'cli' | 'github'
export type AiScanTrigger = 'push' | 'manual' | 'mcp' | 'fix_merged'

export interface AiScanOverrides {
  rules?: Partial<Record<AiRuleId, { enabled?: boolean; reason?: string | null }>>
  accepted?: Array<{ key: string; reason: string | null; at?: string | null }>
}

export interface AiRunInput {
  origin: AiScanOrigin
  trigger: AiScanTrigger
  commitSha: string | null
  scanned: Record<AiScanner, number>
  /** Per scanner: did this run read everything that scanner reads in the repo? */
  complete: Record<AiScanner, boolean>
  modelCallFiles: number
  findings: AiFinding[]
  /** server:tool → hash, when the CLI listed the MCP tools (--list-tools); null when it did not. */
  toolHashes: Record<string, string> | null
  /** What did not run, and why (plain sentences). */
  notChecked: string[]
}

export type AiFindingState = 'filed' | 'open' | 'reopened' | 'merged_still_open' | 'dismissed' | 'accepted' | 'capped' | 'listed' | 'rule_off'

export interface AiSummaryFinding {
  key: string
  ruleId: AiRuleId
  scanner: AiScanner
  severity: AiScanSeverity
  title: string
  message: string
  file: string
  line: number
  guess: boolean
  owasp: string[]
  reportId: string | null
  state: AiFindingState
  accepted: { reason: string | null; at: string | null } | null
}

export interface AiRunSummary {
  runId: string | null
  origin: AiScanOrigin
  trigger: AiScanTrigger
  commitSha: string | null
  scanned: Record<AiScanner, number>
  complete: Record<AiScanner, boolean>
  modelCallFiles: number
  findings: AiSummaryFinding[]
  /** Findings past the summary cap (counted, not listed). */
  more: number
  filed: number
  reopened: number
  closed: Array<{ reportId: string; key: string }>
  /** MCP tools listed this run that no person approved yet (server:tool). */
  toolsToApprove: string[]
  /** The tool hashes this run listed (CLI --list-tools), so a person can approve exactly these. */
  toolHashes?: Record<string, string>
  notChecked: string[]
  sentence: string
}

export function parseAiOverrides(v: unknown): AiScanOverrides {
  const o = v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
  const out: AiScanOverrides = {}
  const rules = o.rules && typeof o.rules === 'object' && !Array.isArray(o.rules) ? (o.rules as Record<string, unknown>) : null
  if (rules) {
    out.rules = {}
    for (const id of AI_RULE_IDS) {
      const r = rules[id] as { enabled?: unknown; reason?: unknown } | undefined
      if (r && typeof r === 'object') out.rules[id] = { enabled: r.enabled !== false, reason: typeof r.reason === 'string' ? r.reason.slice(0, 300) : null }
    }
  }
  if (Array.isArray(o.accepted)) {
    out.accepted = (o.accepted as unknown[])
      .filter((a): a is { key: string; reason?: unknown; at?: unknown } => !!a && typeof a === 'object' && typeof (a as { key?: unknown }).key === 'string')
      .slice(0, 500)
      .map((a) => ({ key: a.key.slice(0, 300), reason: typeof a.reason === 'string' ? a.reason.slice(0, 300) : null, at: typeof a.at === 'string' ? a.at.slice(0, 10) : null }))
  }
  return out
}

/** Approved pins: server:tool → hash. */
export function parsePins(v: unknown): Record<string, string> {
  const o = v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
  const pins = o.pins && typeof o.pins === 'object' && !Array.isArray(o.pins) ? (o.pins as Record<string, unknown>) : {}
  const out: Record<string, string> = {}
  for (const [k, h] of Object.entries(pins).slice(0, AI_MAX_PINS)) if (typeof h === 'string' && /^[a-f0-9]{16,128}$/.test(h)) out[k.slice(0, 200)] = h
  return out
}

/**
 * A finding as pushed by a caller, rebuilt from the rule table: severity,
 * scanner and key are ours; the caller's message is clipped. Null when the
 * rule is unknown.
 */
export function canonicalFinding(raw: { ruleId: string; file: string; line: number; subject: string; message: string }): AiFinding | null {
  if (!(AI_RULE_IDS as string[]).includes(raw.ruleId)) return null
  const ruleId = raw.ruleId as AiRuleId
  const rule = AI_RULES[ruleId]
  const file = normalizeAiPath(raw.file).slice(0, 300)
  const subject = raw.subject.slice(0, 80)
  return {
    ruleId,
    scanner: rule.scanner,
    severity: rule.severity,
    file,
    line: Number.isFinite(raw.line) && raw.line > 0 ? Math.floor(raw.line) : 0,
    subject,
    message: raw.message.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 300),
    key: `ai_scan:${ruleId}:${file}:${subject}`.slice(0, 300),
  }
}

function reportFields(f: AiFinding, input: AiRunInput): { summary: string; description: string; severity: string; component: string; environment: Record<string, unknown> } {
  const rule = AI_RULES[f.ruleId]
  const where = input.origin === 'github' ? 'the connected GitHub repo' : 'the Mushi CLI'
  const at = input.commitSha ? ` at ${input.commitSha.slice(0, 7)}` : ''
  return {
    summary: rule.title,
    description: `${f.message}\n\nWhy it matters: ${rule.why}\n\nFix: ${rule.fix}\n\nFound by the AI and agents scan (${where}${at}). It closes when a full re-scan no longer finds it.`,
    severity: f.severity,
    component: f.file,
    environment: { aiScan: { ruleId: f.ruleId, scanner: f.scanner, file: f.file, line: f.line, subject: f.subject, owasp: [...rule.owasp] } },
  }
}

interface ExistingRow {
  id: string
  status: string
  pattern_key: string | null
  environment: Record<string, unknown> | null
  custom_metadata: Record<string, unknown> | null
}

export interface RecordDeps {
  now: () => Date
}

/** Record a run and file, refresh, reopen or close its reports. `runId` names a row already started (GitHub scans). */
export async function recordAiScan(db: Db, projectId: string, input: AiRunInput, deps: RecordDeps, runId: string | null = null): Promise<AiRunSummary> {
  const nowIso = deps.now().toISOString()
  const { data: settingsRow, error: setErr } = await db.from('ai_scan_settings').select('overrides, mcp_pins').eq('project_id', projectId).maybeSingle()
  if (setErr) throw new Error(`could not read ai_scan_settings: ${setErr.message}`)
  const overrides = parseAiOverrides((settingsRow as { overrides?: unknown } | null)?.overrides)
  const pins = parsePins((settingsRow as { mcp_pins?: unknown } | null)?.mcp_pins)

  const findings: AiFinding[] = [...input.findings]
  let toolsToApprove: string[] = []
  if (input.toolHashes) {
    findings.push(...diffToolPins('MCP tools', pins, input.toolHashes))
    toolsToApprove = Object.keys(input.toolHashes).filter((id) => !pins[id]).sort().slice(0, 200)
  }
  // One finding per key (two files can never share a key; one file can repeat a rule only with another subject).
  const unique = new Map<string, AiFinding>()
  for (const f of findings) if (!unique.has(f.key)) unique.set(f.key, f)

  const { data: existingData, error: exErr } = await db
    .from('reports')
    .select('id, status, pattern_key, environment, custom_metadata')
    .eq('project_id', projectId)
    .eq('source', AI_SCAN_SOURCE)
    .is('parent_report_id', null)
    .order('created_at', { ascending: false })
    .limit(1000)
  if (exErr) throw new Error(`could not read ai_scan reports: ${exErr.message}`)
  const existing = (existingData ?? []) as ExistingRow[]
  const newest = new Map<string, ExistingRow>()
  for (const r of existing) if (r.pattern_key && !newest.has(r.pattern_key)) newest.set(r.pattern_key, r)
  const acceptedBy = new Map((overrides.accepted ?? []).map((a) => [a.key, a]))

  const out: AiSummaryFinding[] = []
  let filed = 0
  let reopened = 0
  for (const f of unique.values()) {
    const rule = AI_RULES[f.ruleId]
    const prev = newest.get(f.key) ?? null
    const base: AiSummaryFinding = { key: f.key, ruleId: f.ruleId, scanner: f.scanner, severity: f.severity, title: rule.title, message: f.message, file: f.file, line: f.line, guess: rule.guess, owasp: [...rule.owasp], reportId: prev?.id ?? null, state: 'listed', accepted: null }
    const acc = acceptedBy.get(f.key)
    if (acc) {
      out.push({ ...base, state: 'accepted', accepted: { reason: acc.reason, at: acc.at ?? null } })
      continue
    }
    if (overrides.rules?.[f.ruleId]?.enabled === false) {
      out.push({ ...base, state: 'rule_off' })
      continue
    }
    if (rule.guess || !aiSeverityFiles(f.severity)) {
      out.push({ ...base, reportId: null, state: 'listed' })
      continue
    }
    const r = reportFields(f, input)
    if (prev && (AI_OPEN_STATUSES as readonly string[]).includes(prev.status)) {
      await db.from('reports').update({ description: r.description, environment: r.environment, updated_at: nowIso }).eq('id', prev.id).eq('status', prev.status)
      out.push({ ...base, state: 'open' })
      continue
    }
    if (prev && prev.status === 'dismissed') {
      out.push({ ...base, state: 'dismissed' })
      continue
    }
    if (prev && prev.status === MERGED_STATUS) {
      await db.from('reports').update({ updated_at: nowIso, custom_metadata: { ...(prev.custom_metadata ?? {}), ai_scan: { live: 'still_open', checkedAt: nowIso, origin: input.origin, commitSha: input.commitSha } } }).eq('id', prev.id).eq('status', MERGED_STATUS)
      out.push({ ...base, state: 'merged_still_open' })
      continue
    }
    if (prev && PROVEN_STATUSES.includes(prev.status)) {
      const { data: moved } = await db
        .from('reports')
        .update({ status: 'reopened', description: r.description, environment: r.environment, updated_at: nowIso, custom_metadata: { ...(prev.custom_metadata ?? {}), regressed: { at: nowIso, from_status: prev.status, origin: input.origin } } })
        .eq('id', prev.id)
        .eq('status', prev.status)
        .select('id')
      if (moved && (moved as unknown[]).length) reopened++
      out.push({ ...base, state: 'reopened' })
      continue
    }
    if (filed >= AI_MAX_NEW_REPORTS) {
      out.push({ ...base, reportId: null, state: 'capped' })
      continue
    }
    const { data: report, error } = await db.from('reports').insert({
      project_id: projectId,
      source: AI_SCAN_SOURCE,
      category: 'bug',
      description: r.description,
      summary: r.summary,
      component: r.component,
      severity: r.severity,
      status: 'classified',
      confidence: 1,
      bug_ontology_tags: ['security', 'ai_scan', f.ruleId],
      pattern_key: f.key,
      reporter_token_hash: 'cron:ai-scan',
      environment: r.environment,
    }).select('id').maybeSingle()
    if (error?.code === '23505') {
      out.push({ ...base, state: 'open' })
      continue
    }
    if (error || !report) {
      slog.warn('ai_scan report not filed', { projectId, key: f.key, err: (error?.message ?? 'no row').slice(0, 160) })
      out.push({ ...base, reportId: null, state: 'capped' })
      continue
    }
    filed++
    out.push({ ...base, reportId: (report as { id: string }).id, state: 'filed' })
  }

  // Close what this run proves gone: only where the scanner read everything.
  const closed: AiRunSummary['closed'] = []
  for (const r of existing) {
    if (!r.pattern_key || unique.has(r.pattern_key) || newest.get(r.pattern_key)?.id !== r.id) continue
    if (!(AI_OPEN_STATUSES as readonly string[]).includes(r.status) && r.status !== MERGED_STATUS) continue
    const meta = ((r.environment ?? {}) as { aiScan?: { ruleId?: string; scanner?: string } }).aiScan
    const ruleId = meta?.ruleId as AiRuleId | undefined
    if (!ruleId || !(AI_RULE_IDS as string[]).includes(ruleId)) continue
    const scanner = AI_RULES[ruleId].scanner
    if (!input.complete[scanner]) continue
    if (TOOL_RULES.includes(ruleId) && !input.toolHashes) continue
    const proof = `A full re-scan (${input.origin === 'github' ? 'the connected GitHub repo' : 'the Mushi CLI'}${input.commitSha ? ` at ${input.commitSha.slice(0, 7)}` : ''}) no longer finds it.`
    const { data: moved } = await db
      .from('reports')
      .update({ status: 'verified', fixed_at: nowIso, updated_at: nowIso, custom_metadata: { ...(r.custom_metadata ?? {}), resolution: { kind: 'ai_rescan', proof, origin: input.origin, commitSha: input.commitSha, at: nowIso } } })
      .eq('id', r.id)
      .eq('status', r.status)
      .select('id')
    if (moved && (moved as unknown[]).length) closed.push({ reportId: r.id, key: r.pattern_key })
  }

  const order: AiScanSeverity[] = ['high', 'medium', 'low', 'info']
  out.sort((a, b) => order.indexOf(a.severity) - order.indexOf(b.severity) || a.file.localeCompare(b.file) || a.line - b.line)
  const kept = out.slice(0, AI_MAX_SUMMARY_FINDINGS)
  const actionable = out.filter((f) => ['filed', 'open', 'reopened', 'merged_still_open', 'capped'].includes(f.state))
  const worth = out.filter((f) => f.state === 'listed')
  const notChecked = [...input.notChecked]
  for (const s of AI_SCANNERS) {
    if (!input.complete[s] && !notChecked.some((n) => n.startsWith(SCANNER_LABEL[s]))) notChecked.push(`${SCANNER_LABEL[s]}: this run did not read every file, so nothing it found closed.`)
  }
  const sentence = actionable.length
    ? `${actionable.length} to fix${worth.length ? `, ${worth.length} worth a look` : ''}.`
    : worth.length
      ? `Nothing to fix in the checks that ran; ${worth.length} worth a look.`
      : 'Nothing found in the checks that ran.'
  const summary: AiRunSummary = {
    runId,
    origin: input.origin,
    trigger: input.trigger,
    commitSha: input.commitSha,
    scanned: input.scanned,
    complete: input.complete,
    modelCallFiles: input.modelCallFiles,
    findings: kept,
    more: out.length - kept.length,
    filed,
    reopened,
    closed,
    toolsToApprove,
    ...(input.toolHashes ? { toolHashes: input.toolHashes } : {}),
    notChecked,
    sentence,
  }
  const row = { project_id: projectId, origin: input.origin, trigger: input.trigger, status: 'done', commit_sha: input.commitSha, finished_at: nowIso, summary }
  if (runId) {
    const { error } = await db.from('ai_scan_runs').update(row).eq('id', runId)
    if (error) throw new Error(`could not record the scan: ${error.message}`)
  } else {
    const { data, error } = await db.from('ai_scan_runs').insert({ ...row, started_at: nowIso }).select('id').maybeSingle()
    if (error) throw new Error(`could not record the scan: ${error.message}`)
    summary.runId = (data as { id?: string } | null)?.id ?? null
  }
  slog.info('ai scan', { projectId, origin: input.origin, findings: out.length, filed, reopened, closed: closed.length })
  return summary
}

export const SCANNER_LABEL: Record<AiScanner, string> = {
  agent_rules: 'Agent skills and rules',
  mcp_config: 'MCP servers',
  llm_calls: 'Model calls in your code',
}
