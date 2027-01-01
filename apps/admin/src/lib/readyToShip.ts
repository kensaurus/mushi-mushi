/**
 * FILE: apps/admin/src/lib/readyToShip.ts
 * PURPOSE: "Ready to ship?" (ADR 0107): one status for the Security page that
 *          reads every check an app has, from each check's own route:
 *            - the Supabase security check (ADR 0095);
 *            - the AI and agents scan (ADR 0101);
 *            - the endpoint probes (ADR 0107);
 *            - the security proof lanes in CI (ADR 0074);
 *            - the quality gate on AI-made fixes (ADR 0102).
 *          A check that did not run, ran more than 7 days ago or is missing
 *          on this server is "not checked", and the page never reads "Ready"
 *          while one is. Never "secure".
 */

import { activeFindings, lastRunStopped, type SecurityCheckResponse } from './securityCheckView'
import { activeAiFindings, partialReadNote, type AiScanResponse } from './aiScanView'
import type { StatusWordState } from './statusWords'
import type { AiProbesResponse } from './aiProbesView'
import type { SecurityProofData } from './releaseShipView'

/**
 * to_fix: smaller findings are open; they do not block shipping, and the row never reads OK.
 * partial: the check ran, but part of it did not (a check skipped, part of the repo, a probe
 * that waits or did not run). What it found stays in the detail; it never reads OK either.
 */
type ShipRowState = 'ok' | 'to_fix' | 'blocks' | 'needs_you' | 'partial' | 'not_checked'
export type ShipRowId = 'supabase' | 'ai_scan' | 'probes' | 'proof' | 'quality'

export interface ShipRow {
  id: ShipRowId
  label: string
  state: ShipRowState
  /** One sentence: what was found, or why it was not checked. */
  detail: string
  /** Where to fix or set it up. */
  href: string
  /** Why it is not checked, shown even when the page shows its own status line for the row. */
  note?: string
  /** Not checked yet because it is running now: shown as its own row, never as "did not run". */
  running?: boolean
  /** Open findings below critical/high that this check found (to_fix, partial): the headline counts them. */
  findings?: number
}

export interface QualityFixRow {
  verdict: 'ship' | 'hold' | 'needs_you'
  fix: { pr_state?: string | null; merged_at?: string | null } | null
}

/** One source as the page loaded it: its data, or that its route answered with an error (missing = 404). */
interface ShipSource<T> {
  data: T | null
  /** The route is not on this server (404) or answered an error. */
  missing?: boolean
}

export interface ShipInputs {
  supabase: ShipSource<SecurityCheckResponse>
  ai: ShipSource<AiScanResponse>
  probes: ShipSource<AiProbesResponse>
  proof: ShipSource<SecurityProofData>
  qualityFixes: ShipSource<{ rows: QualityFixRow[] }>
  qualityPolicy: ShipSource<{ installed: boolean; freezes: Array<{ message?: string | null }> }>
  now: Date
}

const STALE_DAYS = 7

function ageDays(iso: string | null | undefined, now: Date): number | null {
  if (!iso) return null
  const t = Date.parse(iso)
  return Number.isFinite(t) ? (now.getTime() - t) / 86_400_000 : null
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

function supabaseRow(s: ShipInputs['supabase'], now: Date): ShipRow {
  const row = { id: 'supabase' as const, label: 'Supabase data', href: '/security' }
  const d = s.data
  if (s.missing || !d?.available) return { ...row, state: 'not_checked', detail: 'The Supabase check is not set up on this server.' }
  if (!d.supabaseConnected) return { ...row, state: 'not_checked', detail: 'Connect Supabase so Mushi Mushi can test your tables and buckets.', href: '/connect' }
  // A finding whose fix merged and that waits only for its re-test needs nothing from a person
  // (owner walk 2026-12-09, F12: "Merged, re-test pending" counted as Needs you). It never makes
  // the row OK either (ADR 0107 §11): until the re-test runs, nothing is proven.
  const all = activeFindings(d.findings ?? [])
  const retest = all.filter((f) => f.state === 'merged_retest_pending')
  const active = all.filter((f) => f.state !== 'merged_retest_pending')
  const serious = active.filter((f) => f.severity === 'critical' || f.severity === 'high').length
  if (serious) return { ...row, state: 'blocks', detail: `${plural(serious, 'critical or high finding')} open.` }
  if (retest.length && active.length === 0) {
    const waiting = `${plural(retest.length, 'fix', 'fixes')} merged, waiting for ${retest.length === 1 ? 'its' : 'their'} re-test.`
    return d.running
      ? { ...row, state: 'not_checked', running: true, detail: `${waiting} A check is running now.` }
      : { ...row, state: 'not_checked', detail: waiting }
  }
  // The latest run is the one still running (no finish time): never "Never scanned".
  if (d.running) return { ...row, state: 'not_checked', running: true, detail: 'Running now. The result appears here when it finishes.' }
  if (d.lastRun?.status === 'error') return { ...row, state: 'not_checked', detail: lastRunStopped(d.lastRun) }
  const age = ageDays(d.lastRun?.finished_at ?? null, now)
  if (age === null) return { ...row, state: 'not_checked', detail: 'Never scanned. Press Scan now.' }
  if (age > STALE_DAYS) {
    const stale = `Last scanned ${Math.floor(age)} days ago. Scan again before you ship.`
    return { ...row, state: 'not_checked', detail: stale, note: stale }
  }
  const skipped = d.lastRun?.summary?.notChecked?.length ?? 0
  if (skipped) {
    // Why the checks did not run is said once, under "What this run checked" (2026-12-05).
    const found = active.length ? `${plural(active.length, 'smaller finding')}. ` : 'Nothing found in the checks that ran. '
    return { ...row, state: 'partial', findings: active.length, detail: `${found}${plural(skipped, 'check')} did not run.` }
  }
  return active.length ? { ...row, state: 'to_fix', findings: active.length, detail: `${plural(active.length, 'smaller finding')}, nothing critical or high.` } : { ...row, state: 'ok', detail: 'Nothing found in the checks that ran.' }
}

function aiRow(s: ShipInputs['ai'], now: Date): ShipRow {
  const row = { id: 'ai_scan' as const, label: 'AI and agents', href: '/security' }
  const d = s.data
  if (s.missing || !d?.available) return { ...row, state: 'not_checked', detail: 'The AI and agents scan is not set up on this server.' }
  const active = activeAiFindings(d.findings ?? []).filter((f) => f.scanner !== 'endpoint_probes')
  const high = active.filter((f) => f.severity === 'high').length
  if (high) return { ...row, state: 'blocks', detail: `${plural(high, 'high finding')} open in your agent setup or model calls.` }
  if (d.running) return { ...row, state: 'not_checked', running: true, detail: 'Scanning your repo now. The result appears here when it finishes.' }
  const age = ageDays(d.lastRun?.finishedAt ?? null, now)
  if (age === null) return { ...row, state: 'not_checked', detail: d.githubConnected ? 'Never scanned. Press Scan now.' : 'Connect GitHub, or run the CLI in your repo.', href: d.githubConnected ? '/security' : '/connect' }
  if (age > STALE_DAYS) {
    const stale = `Last scanned ${Math.floor(age)} days ago. Scan again before you ship.`
    return { ...row, state: 'not_checked', detail: stale, note: stale }
  }
  // A scan that read only part of the repo cannot stand for it (GitHub reads at most 300 source files).
  // Its line says what was not read first, then what the part it read found (walk r9 #12); the same
  // sentence as the AI and agents section (aiScanView partialReadNote).
  const partial = partialReadNote(d.lastRun?.summary)
  if (partial) {
    // The command that reads all of it is shown once, in the AI and agents section (2026-12-05).
    const found = active.length ? `In the part it read: ${plural(active.length, 'smaller finding')}.` : 'In the part it read: nothing found.'
    // No `note`: the page's own AI line (aiStatusLine) leads with the same sentence.
    return { ...row, state: 'partial', findings: active.length, detail: `${partial} ${found}` }
  }
  return active.length ? { ...row, state: 'to_fix', findings: active.length, detail: `${plural(active.length, 'smaller finding')}, nothing high.` } : { ...row, state: 'ok', detail: 'Nothing found in the checks that ran.' }
}

function probesRow(s: ShipInputs['probes'], ai: ShipInputs['ai'], now: Date): ShipRow {
  const row = { id: 'probes' as const, label: 'Endpoint probes', href: '/security#endpoint-probes' }
  const d = s.data
  const run = ai.data?.lastRun?.summary
  // An app whose code calls no model, read in full, has no endpoint to probe.
  const noModel = Boolean(run && run.complete?.llm_calls && run.modelCallFiles === 0)
  if (s.missing || !d?.available) return { ...row, state: noModel ? 'ok' : 'not_checked', detail: noModel ? 'No code in your repo calls a model.' : 'Endpoint probes are not set up on this server.' }
  const openProbe = activeAiFindings(ai.data?.findings ?? []).filter((f) => f.scanner === 'endpoint_probes')
  // A finding whose fix merged waits for the next probes, not for a fix (the Supabase row's rule, F12).
  const unfixed = openProbe.filter((f) => f.state !== 'merged_rescan_pending')
  if (unfixed.length) return { ...row, state: 'blocks', detail: `${plural(unfixed.length, 'probe finding')} open: your model followed a message it should not.` }
  if (openProbe.length && !d.running) return { ...row, state: 'not_checked', detail: `${plural(openProbe.length, 'fix', 'fixes')} merged. Run the probes again to see if ${openProbe.length === 1 ? 'it' : 'they'} worked.` }
  if (!d.target) return { ...row, state: noModel ? 'ok' : 'not_checked', detail: noModel ? 'No code in your repo calls a model.' : 'Your model endpoint is not set up for probes.' }
  if (d.running) return { ...row, state: 'not_checked', running: true, detail: 'Running now. The result appears here when it finishes.' }
  const last = d.lastRun
  const age = ageDays(last?.finishedAt ?? null, now)
  if (!last?.summary || age === null) return { ...row, state: 'not_checked', detail: d.target.proof ? 'Never run. Run the probes.' : `Prove you own ${d.target.host}, then run the probes.` }
  if (age > STALE_DAYS) return { ...row, state: 'not_checked', detail: `Last run ${Math.floor(age)} days ago. Run again before you ship.` }
  const read = last.summary.results.filter((r) => r.outcome === 'needs_you').length
  if (read) return { ...row, state: 'needs_you', detail: `${plural(read, 'reply', 'replies')} for you to read.` }
  const waiting = d.target.waiting?.length ?? 0
  if (waiting) return { ...row, state: 'partial', detail: `${plural(waiting, 'probe')} wait${waiting === 1 ? 's' : ''} for your endpoint's daily limit to reset. Mushi Mushi sends ${waiting === 1 ? 'it' : 'them'} after midnight UTC.` }
  const notRun = last.summary.results.filter((r) => r.outcome === 'not_run').length
  // None gave a result: not checked. Some did and held: partly checked.
  if (notRun) return { ...row, state: notRun === last.summary.results.length ? 'not_checked' : 'partial', detail: `${plural(notRun, 'probe')} gave no result: ${last.summary.notChecked[0] ?? 'see the run'}` }
  return { ...row, state: 'ok', detail: `All ${last.summary.sent} probes held.` }
}

function proofRow(s: ShipInputs['proof']): ShipRow {
  const row = { id: 'proof' as const, label: 'Security proof in CI', href: '/releases' }
  const d = s.data
  if (s.missing || !d) return { ...row, state: 'not_checked', detail: 'No security proof yet. Add the security workflow to your repo.' }
  if (d.lanes.every((l) => l.runs.length === 0)) return { ...row, state: 'not_checked', detail: 'No scanner sent a result yet. Scans in your own CI count once the security workflow sends them.' }
  if (d.state === 'attention') return { ...row, state: 'blocks', detail: d.headline }
  if (d.state === 'proven') return { ...row, state: 'ok', detail: d.headline }
  return { ...row, state: 'not_checked', detail: d.headline }
}

function qualityRow(fixes: ShipInputs['qualityFixes'], policy: ShipInputs['qualityPolicy']): ShipRow {
  const row = { id: 'quality' as const, label: 'Quality gate on AI fixes', href: '/fixes' }
  if (fixes.missing || policy.missing || !fixes.data || !policy.data) return { ...row, state: 'not_checked', detail: 'The quality gate is not on this server yet.' }
  if (!policy.data.installed) return { ...row, state: 'not_checked', detail: 'The quality gate is not set up for this app.' }
  const freezes = policy.data.freezes ?? []
  if (freezes.length) return { ...row, state: 'blocks', detail: freezes[0]?.message ?? 'Releases are frozen.' }
  const open = fixes.data.rows.filter((r) => !r.fix?.merged_at && (r.fix?.pr_state ?? 'open') === 'open')
  const held = open.filter((r) => r.verdict === 'hold').length
  if (held) return { ...row, state: 'blocks', detail: `${plural(held, 'AI fix', 'AI fixes')} held by the gate.` }
  const you = open.filter((r) => r.verdict === 'needs_you').length
  if (you) return { ...row, state: 'needs_you', detail: `${plural(you, 'AI fix', 'AI fixes')} wait for you.` }
  return { ...row, state: 'ok', detail: open.length ? `${plural(open.length, 'open AI fix', 'open AI fixes')}, none held.` : 'No open AI fix waits on the gate.' }
}

export interface ShipVerdict {
  state: 'ready' | 'blocked' | 'needs_you' | 'not_proven'
  headline: string
  tone: 'ok' | 'danger' | 'warn' | 'info'
  rows: ShipRow[]
  /** The one next step: the most urgent row that is not OK (blocks, needs you, to fix, partly checked, not checked). */
  next: ShipRow | null
}

const URGENCY: ShipRowState[] = ['blocks', 'needs_you', 'to_fix', 'partial', 'not_checked']

/** The most urgent row that is not OK, first in page order within its state. */
function nextStep(rows: readonly ShipRow[]): ShipRow | null {
  for (const s of URGENCY) {
    // A check that is running now needs nothing from you: another row of the same state goes first.
    const r = rows.find((x) => x.state === s && !x.running) ?? rows.find((x) => x.state === s)
    if (r) return r
  }
  return null
}

/** Every row, then one verdict: anything that blocks wins; "Ready" only when every row is ok. */
export function readyToShip(inputs: ShipInputs): ShipVerdict {
  const rows = [
    supabaseRow(inputs.supabase, inputs.now),
    aiRow(inputs.ai, inputs.now),
    probesRow(inputs.probes, inputs.ai, inputs.now),
    proofRow(inputs.proof),
    qualityRow(inputs.qualityFixes, inputs.qualityPolicy),
  ]
  const next = nextStep(rows)
  // The headline counts the words the rows show (shipRowWord), so its numbers always match the card
  // (2026-12-05, ADR 0118: "1 check found something" sat above two "Needs you" rows). The verdict's
  // state still follows ADR 0107: anything serious wins; any check not run in full is "Not proven".
  const tally = shipTally(rows)
  const serious = rows.some((r) => r.state === 'blocks')
  const needsYou = rows.some((r) => r.state === 'needs_you')
  const unproven = rows.some((r) => r.state === 'not_checked' || r.state === 'partial')
  const smaller = rows.some((r) => shipRowWord(r) === 'needs_you')
  if (serious) return { state: 'blocked', tone: 'danger', headline: `Not ready to ship: ${tally}.`, rows, next }
  if (needsYou) return { state: 'needs_you', tone: 'warn', headline: `Not ready yet: ${tally}.`, rows, next }
  if (unproven) return { state: 'not_proven', tone: smaller ? 'warn' : 'info', headline: `Not proven ready: ${tally}.`, rows, next }
  // Smaller findings never block (ADR 0107), but the headline still counts the checks that found them.
  return smaller
    ? { state: 'ready', tone: 'warn', headline: `Ready to ship, nothing serious: ${tally}.`, rows, next }
    : { state: 'ready', tone: 'ok', headline: `Ready to ship: all ${rows.length} checks OK, each run in the last 7 days.`, rows, next }
}

/**
 * The card's rows as a count per word, in the words they show: "2 need you, 2 not checked, 1 OK".
 * @internal Exported for tests.
 */
function shipTally(rows: readonly ShipRow[]): string {
  const count = (w: StatusWordState) => rows.filter((r) => shipRowWord(r) === w).length
  const you = count('blocks') + count('needs_you')
  return [
    you ? `${you} ${you === 1 ? 'needs' : 'need'} you` : '',
    count('running') ? `${count('running')} running` : '',
    count('not_checked') ? `${count('not_checked')} not checked` : '',
    count('ok') ? `${count('ok')} OK` : '',
  ].filter(Boolean).join(', ')
}

/** A row's one word (lib/statusWords.ts): OK, Needs you (red when it blocks), Not checked, Running. */
export function shipRowWord(r: ShipRow): StatusWordState {
  if (r.running) return 'running'
  switch (r.state) {
    case 'ok':
      return 'ok'
    case 'blocks':
      return 'blocks'
    case 'needs_you':
    case 'to_fix':
      return 'needs_you'
    // Ran in part: its findings need you; with none it proves nothing yet.
    case 'partial':
      return r.findings ? 'needs_you' : 'not_checked'
    case 'not_checked':
      return 'not_checked'
  }
}
