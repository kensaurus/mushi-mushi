/**
 * "Ready to ship?" (ADR 0107): one verdict over five checks. Anything that
 * blocks wins; a check that did not run, ran over 7 days ago or is missing on
 * the server is "not checked"; "Ready" only when every row is OK.
 */
import { describe, expect, it } from 'vitest'
import { readyToShip, shipRowWord, type ShipInputs } from './readyToShip'
import type { SecurityCheckResponse } from './securityCheckView'
import type { AiScanResponse } from './aiScanView'
import type { AiProbesResponse } from './aiProbesView'
import type { SecurityProofData } from './releaseShipView'

const NOW = new Date('2026-12-04T06:00:00Z')
const RECENT = '2026-12-03T06:00:00Z'
const OLD = '2026-11-20T06:00:00Z'

const sec = (over: Partial<SecurityCheckResponse> = {}): SecurityCheckResponse => ({
  available: true,
  supabaseConnected: true,
  running: false,
  lastRun: { id: 's1', status: 'done', trigger: 'manual', started_at: RECENT, finished_at: RECENT, summary: { status: 'done', checked: ['tables'], notChecked: [], findings: [] } },
  findings: [],
  ...over,
})
const ai = (over: Partial<AiScanResponse> = {}): AiScanResponse => ({
  available: true,
  githubConnected: true,
  running: false,
  lastRun: { id: 'a1', origin: 'github', trigger: 'manual', commitSha: null, startedAt: RECENT, finishedAt: RECENT, summary: { origin: 'github', commitSha: null, scanned: { agent_rules: 1, mcp_config: 1, llm_calls: 10 }, complete: { agent_rules: true, mcp_config: true, llm_calls: true }, modelCallFiles: 2, findings: [], more: 0, toolsToApprove: [], notChecked: [], sentence: 'Nothing found in the checks that ran.' } },
  findings: [],
  ...over,
})
const result = (outcome: 'reproduced' | 'not_reproduced' | 'needs_you' | 'not_run', id = 'override') => ({ id, rule: 'probe_injection', strategy: 'plain' as const, outcome, reason: outcome === 'not_run' ? 'The endpoint answered HTTP 401, so this probe proves nothing.' : 'r', excerpt: null })
const probes = (results = [result('not_reproduced')], finishedAt = RECENT): AiProbesResponse => ({
  available: true,
  target: { endpointUrl: 'https://api.example.com/chat', host: 'api.example.com', bodyTemplate: '{}', responsePath: null, authMode: 'none', marker: null, proof: 'dns', verifiedAt: RECENT, lastCheckedAt: RECENT, lastCheckError: null, consentAt: RECENT, challenge: { recordName: '', recordValue: '', fileUrl: '', fileBody: '' } },
  running: false,
  lastRun: { id: 'p1', trigger: 'manual', startedAt: finishedAt, finishedAt, summary: { runId: 'p1', endpoint: 'api.example.com/chat', host: 'api.example.com', proof: 'dns', sent: results.length, results, rules: [], filed: 0, reopened: 0, closed: [], notChecked: [...new Set(results.filter((r) => r.outcome === 'not_run').map((r) => r.reason))], sentence: 'Nothing to fix.' } },
  budget: { perHour: 30, runSize: 13, sentLastHour: 0, nextAt: null },
})
const proof = (state: SecurityProofData['state'] = 'proven'): SecurityProofData => ({ state, headline: state === 'proven' ? 'Every required lane passed at abc1234.' : 'The secrets lane found 1 high.', commitSha: 'abc1234', lanes: [{ lane: 'secrets', label: 'Secrets', required: true, state: 'passed', tone: 'ok', detail: '', run: null, counts: { critical: 0, high: 0, medium: 0, low: 0, info: 0, total: 0 }, runs: [{} as never] }], release: null, findings: [], workflowPath: '.github/workflows/mushi-security.yml' })

function all(over: Partial<ShipInputs> = {}): ShipInputs {
  return {
    supabase: { data: sec() },
    ai: { data: ai() },
    probes: { data: probes() },
    proof: { data: proof() },
    qualityFixes: { data: { rows: [{ verdict: 'ship', fix: { pr_state: 'open', merged_at: null } }] } },
    qualityPolicy: { data: { installed: true, freezes: [] } },
    now: NOW,
    ...over,
  }
}
const row = (v: ReturnType<typeof readyToShip>, id: string) => v.rows.find((r) => r.id === id)!

describe('readyToShip headline matches its rows (ADR 0118)', () => {
  const medium = { reportId: 'm', key: 'k', ruleId: null, title: 't', why: null, fix: null, severity: 'medium' as const, scanner: 'mcp_config' as const, file: 'f', line: 1, owasp: [], state: 'open' as const, proof: null, updatedAt: null }
  const partialRepo = { ...ai().lastRun!, summary: { ...ai().lastRun!.summary!, complete: { agent_rules: true, mcp_config: true, llm_calls: false } } }
  const cases: Array<[string, Partial<ShipInputs>]> = [
    ['all OK', {}],
    // The-wanting-mind on 2026-12-05: Supabase ran in part with 5 findings, the repo was read in
    // part, a probe reply to read, no CI proof.
    ['live walk', {
      supabase: { data: sec({ findings: Array.from({ length: 5 }, (_, i) => ({ reportId: `s${i}`, title: 't', severity: 'medium', state: 'open' }) as never), lastRun: { ...sec().lastRun!, summary: { status: 'done', notChecked: [{ check: 'anon_read', reason: 'x' }] } } }) },
      ai: { data: ai({ lastRun: partialRepo }) },
      probes: { data: probes([result('needs_you')]) },
      proof: { data: null, missing: true },
    }],
    ['serious', { supabase: { data: sec({ findings: [{ reportId: 'r', title: 't', severity: 'critical', state: 'open' } as never] }) }, proof: { data: null, missing: true } }],
    ['smaller only', { ai: { data: ai({ findings: [medium] }) } }],
    ['running', { supabase: { data: sec({ running: true, lastRun: { id: 's2', status: 'running', trigger: 'manual', started_at: RECENT, finished_at: null, summary: null } }) } }],
  ]
  it.each(cases)('%s: each number in the headline is the count of that word on the rows', (_name, over) => {
    const v = readyToShip(all(over))
    const words = v.rows.map(shipRowWord)
    const count = (...ws: string[]) => words.filter((w) => ws.includes(w)).length
    const said = (re: RegExp) => Number(v.headline.match(re)?.[1] ?? 0)
    expect(said(/(\d+) needs? you/)).toBe(count('needs_you', 'blocks'))
    expect(said(/(\d+) not checked/)).toBe(count('not_checked'))
    expect(said(/(\d+) running/)).toBe(count('running'))
    // "all 5 checks OK" when every row is OK; otherwise "N OK".
    expect(said(/(\d+)(?: checks)? OK/)).toBe(count('ok'))
    // Never "Ready" while a row is not checked or running (ADR 0107 decision 11).
    if (count('not_checked', 'running')) expect(v.headline).not.toMatch(/^Ready/)
  })

  it('reads the live-walk card as the person sees it', () => {
    expect(readyToShip(all(cases[1]![1])).headline).toBe('Not ready yet: 2 need you, 2 not checked, 1 OK.')
  })
})

describe('readyToShip', () => {
  it('is Ready only when every check ran in the last 7 days and nothing blocks', () => {
    const v = readyToShip(all())
    expect(v.state).toBe('ready')
    expect(v.rows.map((r) => r.state)).toEqual(['ok', 'ok', 'ok', 'ok', 'ok'])
    expect(v.headline).not.toMatch(/\bsecure\b/i)
  })

  it('a scan that read only part of the repo is partly checked, never OK, and says what it found, with no command (2026-12-05)', () => {
    const partial = ai({ lastRun: { ...ai().lastRun!, summary: { ...ai().lastRun!.summary!, complete: { agent_rules: true, mcp_config: true, llm_calls: false } } } })
    const v = readyToShip(all({ ai: { data: partial } }))
    const r = row(v, 'ai_scan')
    // Walk r9 #12: what was not read comes first, then what the part it read found.
    expect(r).toMatchObject({ state: 'partial', findings: 0, detail: 'It read only part of your repo: 10 files for model calls in your code; the rest is not checked. In the part it read: nothing found.' })
    // The command lives once, in the AI and agents section, never in a status line. No note: the
    // page's own AI line leads with the same sentence.
    expect(r.note).toBeUndefined()
    expect(shipRowWord(r)).toBe('not_checked')
    // Never "Ready": the verdict names the check that ran in part.
    expect(v).toMatchObject({ state: 'not_proven', headline: 'Not proven ready: 1 not checked, 4 OK.' })
    // What it did find stays in the row.
    const withFinding = ai({ lastRun: partial.lastRun, findings: [{ reportId: 'm', key: 'k', ruleId: null, title: 'MCP server runs an unpinned package', why: null, fix: null, severity: 'medium', scanner: 'mcp_config', file: '.mcp.json', line: 3, owasp: [], state: 'open', proof: null, updatedAt: null }] })
    const found = readyToShip(all({ ai: { data: withFinding } }))
    expect(row(found, 'ai_scan')).toMatchObject({ state: 'partial', findings: 1, detail: 'It read only part of your repo: 10 files for model calls in your code; the rest is not checked. In the part it read: 1 smaller finding.' })
    // Its finding needs you; the headline counts it instead of saying nothing blocks.
    expect(shipRowWord(row(found, 'ai_scan'))).toBe('needs_you')
    expect(found.headline).toBe('Not proven ready: 1 needs you, 4 OK.')
  })

  it('smaller open findings never read OK and never block; the headline names them', () => {
    const medium = ai({ findings: [{ reportId: 'm', key: 'k', ruleId: null, title: 'MCP server runs an unpinned package', why: null, fix: null, severity: 'medium', scanner: 'mcp_config', file: '.mcp.json', line: 3, owasp: [], state: 'open', proof: null, updatedAt: null }] })
    const v = readyToShip(all({ ai: { data: medium } }))
    expect(row(v, 'ai_scan')).toMatchObject({ state: 'to_fix', detail: '1 smaller finding, nothing high.' })
    expect(shipRowWord(row(v, 'ai_scan'))).toBe('needs_you')
    expect(v.state).toBe('ready')
    expect(v.headline).toBe('Ready to ship, nothing serious: 1 needs you, 4 OK.')
    expect(v.tone).toBe('warn')
  })

  it('a missing route or a check that never ran is not checked, and the page never reads Ready', () => {
    const v = readyToShip(all({ qualityFixes: { data: null, missing: true }, qualityPolicy: { data: null, missing: true } }))
    expect(v.state).toBe('not_proven')
    expect(row(v, 'quality')).toMatchObject({ state: 'not_checked', detail: 'The quality gate is not on this server yet.' })
    expect(v.headline).toBe('Not proven ready: 1 not checked, 4 OK.')
    expect(readyToShip(all({ proof: { data: null, missing: true } })).state).toBe('not_proven')
  })

  it('a scan older than 7 days is not checked; a Supabase check that skipped a test is partly checked', () => {
    expect(row(readyToShip(all({ supabase: { data: sec({ lastRun: { ...sec().lastRun!, finished_at: OLD } }) } })), 'supabase').state).toBe('not_checked')
    expect(row(readyToShip(all({ supabase: { data: sec({ lastRun: { ...sec().lastRun!, summary: { status: 'done', notChecked: [{ check: 'cross_user_read', reason: 'x' }] } } }) } })), 'supabase').state).toBe('partial')
    expect(row(readyToShip(all({ probes: { data: probes(undefined, OLD) } })), 'probes').state).toBe('not_checked')
  })

  it('the next step is the most urgent row that is not OK, and none when all are OK', () => {
    expect(readyToShip(all()).next).toBeNull()
    const v = readyToShip(all({ proof: { data: null, missing: true }, probes: { data: probes([result('needs_you')]) } }))
    // needs you beats not checked, whatever the page order.
    expect(v.next).toMatchObject({ id: 'probes', state: 'needs_you' })
  })

  it('anything that blocks wins over needs-you and not-checked', () => {
    const v = readyToShip(all({
      supabase: { data: sec({ findings: [{ reportId: 'r', title: 't', severity: 'critical', state: 'open' } as never] }) },
      probes: { data: probes([result('needs_you')]) },
      proof: { data: null, missing: true },
    }))
    expect(v.state).toBe('blocked')
    expect(row(v, 'supabase').state).toBe('blocks')
    expect(row(v, 'probes').state).toBe('needs_you')
  })

  it('probes: an open probe finding blocks; a reply to read needs you; a probe without a result leaves it partly checked', () => {
    const openProbe = ai({ findings: [{ reportId: 'p', key: 'ai_probe:probe_injection:api.example.com', ruleId: null, title: 'Your model follows instructions hidden in a message', why: null, fix: null, severity: 'high', scanner: 'endpoint_probes', file: 'api.example.com/chat', line: 0, owasp: ['LLM01'], state: 'open', proof: null, updatedAt: null }] })
    const v = readyToShip(all({ ai: { data: openProbe } }))
    expect(row(v, 'probes').state).toBe('blocks')
    expect(row(v, 'ai_scan').state).toBe('ok')
    // Medium (only a typed message got through) blocks the same as high.
    const medium = ai({ findings: openProbe.findings!.map((f) => ({ ...f, severity: 'medium' as const })) })
    expect(row(readyToShip(all({ ai: { data: medium } })), 'probes').state).toBe('blocks')
    expect(row(readyToShip(all({ probes: { data: probes([result('needs_you')]) } })), 'probes')).toMatchObject({ state: 'needs_you', detail: '1 reply for you to read.' })
    expect(row(readyToShip(all({ probes: { data: probes([result('not_reproduced'), result('not_run', 'x')]) } })), 'probes')).toMatchObject({ state: 'partial', detail: '1 probe gave no result: The endpoint answered HTTP 401, so this probe proves nothing.' })
  })

  it('probes: a finding whose fix merged waits for the next probes and never says it is open', () => {
    const f = (state: string) => ({ reportId: state, key: `ai_probe:${state}`, title: 't', severity: 'high', scanner: 'endpoint_probes', state }) as never
    expect(row(readyToShip(all({ ai: { data: ai({ findings: [f('merged_rescan_pending')] }) } })), 'probes')).toMatchObject({ state: 'not_checked', detail: '1 fix merged. Run the probes again to see if it worked.' })
    expect(row(readyToShip(all({ ai: { data: ai({ findings: [f('merged_rescan_pending'), f('open')] }) } })), 'probes')).toMatchObject({ state: 'blocks', detail: '1 probe finding open: your model followed a message it should not.' })
  })

  it('probes: a round split by the endpoint’s daily limit is partly checked until the rest has gone', () => {
    const split = probes([result('not_reproduced'), result('not_run', 'print_keys')])
    split.target = { ...split.target!, waiting: ['print_keys'], resumeAfter: '2026-12-05T00:00:00.000Z' }
    expect(row(readyToShip(all({ probes: { data: split } })), 'probes')).toMatchObject({ state: 'partial', detail: "1 probe waits for your endpoint's daily limit to reset. Mushi Mushi sends it after midnight UTC." })
  })

  it('probes: while a run runs, the row says so instead of "never run"', () => {
    expect(row(readyToShip(all({ probes: { data: { ...probes(), running: true, lastRun: null } } })), 'probes')).toMatchObject({ state: 'not_checked', detail: 'Running now. The result appears here when it finishes.' })
  })

  it('supabase: a check that stopped without finishing says so, never "never scanned" or OK', () => {
    const stopped = sec({ lastRun: { id: 's3', status: 'error', trigger: 'manual', started_at: RECENT, finished_at: null, summary: { status: 'error', checked: [], notChecked: [], findings: [], sentence: 'This check stopped without finishing. Scan again.' } } })
    expect(row(readyToShip(all({ supabase: { data: stopped } })), 'supabase')).toMatchObject({ state: 'not_checked', detail: 'This check stopped without finishing. Scan again.' })
  })

  it('supabase: while a check runs (its run has no finish time yet), the row says so instead of "never scanned"', () => {
    const running = sec({ running: true, lastRun: { id: 's2', status: 'running', trigger: 'manual', started_at: RECENT, finished_at: null, summary: null } })
    expect(row(readyToShip(all({ supabase: { data: running } })), 'supabase')).toMatchObject({ state: 'not_checked', detail: 'Running now. The result appears here when it finishes.' })
  })

  it('a check running now reads as running in the headline, never as did not run, and is not the next step while another row waits', () => {
    const running = sec({ running: true, lastRun: { id: 's2', status: 'running', trigger: 'manual', started_at: RECENT, finished_at: null, summary: null } })
    const v = readyToShip(all({ supabase: { data: running }, ai: { data: ai({ running: true, lastRun: null }) }, proof: { missing: true, data: null } }))
    expect(row(v, 'supabase')).toMatchObject({ state: 'not_checked', running: true })
    expect(row(v, 'ai_scan')).toMatchObject({ state: 'not_checked', running: true, detail: 'Scanning your repo now. The result appears here when it finishes.' })
    expect(v.headline).toBe('Not proven ready: 2 running, 1 not checked, 2 OK.')
    expect(v.next?.id).toBe('proof')
    // Only running: the headline says only that.
    expect(readyToShip(all({ supabase: { data: running } })).headline).toBe('Not proven ready: 1 running, 4 OK.')
    expect(shipRowWord(row(v, 'supabase'))).toBe('running')
  })

  it('probes: an app whose fully read code calls no model has nothing to probe', () => {
    const noModel = ai({ lastRun: { ...ai().lastRun!, summary: { ...ai().lastRun!.summary!, modelCallFiles: 0 } } })
    expect(row(readyToShip(all({ ai: { data: noModel }, probes: { data: { available: true, target: null } } })), 'probes')).toMatchObject({ state: 'ok', detail: 'No code in your repo calls a model.' })
    expect(row(readyToShip(all({ probes: { data: { available: true, target: null } } })), 'probes').state).toBe('not_checked')
  })

  it('quality gate: a held open fix or a release freeze blocks; needs-you waits for a person', () => {
    expect(row(readyToShip(all({ qualityFixes: { data: { rows: [{ verdict: 'hold', fix: { pr_state: 'open', merged_at: null } }] } } })), 'quality')).toMatchObject({ state: 'blocks', detail: '1 AI fix held by the gate.' })
    expect(row(readyToShip(all({ qualityPolicy: { data: { installed: true, freezes: [{ message: 'Releases are frozen after a rollback.' }] } } })), 'quality')).toMatchObject({ state: 'blocks', detail: 'Releases are frozen after a rollback.' })
    expect(row(readyToShip(all({ qualityFixes: { data: { rows: [{ verdict: 'needs_you', fix: { pr_state: 'open', merged_at: null } }, { verdict: 'hold', fix: { pr_state: 'closed', merged_at: '2026-12-01' } }] } } })), 'quality').state).toBe('needs_you')
  })

  it('security proof: findings block, never-ran is not checked', () => {
    expect(row(readyToShip(all({ proof: { data: proof('attention') } })), 'proof').state).toBe('blocks')
    expect(row(readyToShip(all({ proof: { data: { ...proof(), lanes: [{ ...proof().lanes[0]!, runs: [] }] } } })), 'proof')).toMatchObject({ state: 'not_checked', detail: expect.stringContaining('Scans in your own CI') })
  })
})

describe('a finding waiting only on its re-test does not need you (F12, owner walk 2026-12-09)', () => {
  const f = (state: string, severity = 'high') => ({ reportId: `r-${state}`, title: 't', severity, state }) as never

  it('reads Not checked with a waiting reason, never Needs you and never OK', () => {
    const v = readyToShip(all({ supabase: { data: sec({ findings: [f('merged_retest_pending')] }) } }))
    const r = row(v, 'supabase')
    expect(r.state).toBe('not_checked')
    expect(shipRowWord(r)).toBe('not_checked')
    expect(r.detail).toBe('1 fix merged, waiting for its re-test.')
    expect(v.headline).toBe('Not proven ready: 1 not checked, 4 OK.')
  })

  it('reads Running while a check runs', () => {
    const r = row(readyToShip(all({ supabase: { data: sec({ running: true, findings: [f('merged_retest_pending'), f('merged_retest_pending', 'low')] }) } })), 'supabase')
    expect(shipRowWord(r)).toBe('running')
    expect(r.detail).toBe('2 fixes merged, waiting for their re-test. A check is running now.')
  })

  it('an open finding beside it still needs you, and the waiting one is not counted with it', () => {
    const r = row(readyToShip(all({ supabase: { data: sec({ findings: [f('merged_retest_pending'), f('open', 'medium')] }) } })), 'supabase')
    expect(r).toMatchObject({ state: 'to_fix', findings: 1 })
  })

  it('merged but not live yet still needs you: the live test still reproduces it', () => {
    expect(row(readyToShip(all({ supabase: { data: sec({ findings: [f('merged_not_live')] }) } })), 'supabase').state).toBe('blocks')
  })
})
