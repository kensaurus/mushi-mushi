/**
 * `_shared/finding-evidence.ts` — how sure a finding is. "Secret function open to anyone" was red
 * on 5 apps for a week and false: it had matched words. Red is for what was checked.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { CHECKED_RULES, SUSPECTED_RULES, capSuspected, cappedSeverity, evidenceTier, storedTier } from '../../supabase/functions/_shared/finding-evidence.ts'
import { PQ_RULE_IDS, RADAR_RULE_IDS, type DetectorResult } from '../../supabase/functions/_shared/radar/types.ts'
import { runStatus } from '../../supabase/functions/_shared/radar/record.ts'
import { groupRepeatedFindings } from '../../supabase/functions/_shared/portfolio.ts'
import { evaluateSecretRpcs, type SecretRpcRow } from '../../supabase/functions/_shared/radar/supabase-detectors.ts'

const FUNCTIONS = join(__dirname, '../../supabase/functions')
const known = new Set([...CHECKED_RULES, ...Object.keys(SUSPECTED_RULES)])

/** Rule ids of checks whose findings never reach gate_findings or portfolio_findings. */
const NOT_A_GATE_FINDING = /security-check|migration-safety|pr-check|quality-gate/
/** Ids a linter, oasdiff or the store check names itself (LINE_GATES classifies them by gate). */
const BY_GATE = new Set(['god_file', 'contrast_below_aa', 'listing_drift', 'listing_locale_out_of_sync', 'listing_limit_exceeded', 'screenshot_platform_mismatch', 'screenshot_stale', 'off_token_literal'])
/** The made-up advisory in the API reference's example request (api/routes/openapi.ts): documentation, no detector writes it. */
const DOC_EXAMPLE = 'GHSA-xxxx-xxxx-xxxx'

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return name === 'node_modules' ? [] : sources(path)
    return /\.ts$/.test(name) && !/\.test\.ts$/.test(name) && !NOT_A_GATE_FINDING.test(path) ? [path] : []
  })
}

describe('every detector has a tier', () => {
  it('classifies every radar and post-quantum rule, in one list only', () => {
    for (const id of [...RADAR_RULE_IDS, ...PQ_RULE_IDS]) expect(known.has(id), id).toBe(true)
    for (const id of Object.keys(SUSPECTED_RULES)) expect(CHECKED_RULES.includes(id), id).toBe(false)
  })

  it('classifies every rule id written anywhere in the functions', () => {
    const missing = new Set<string>()
    for (const path of sources(FUNCTIONS)) {
      for (const m of readFileSync(path, 'utf8').matchAll(/\brule(?:Id|_id): '([a-zA-Z][\w-]*)'/g)) {
        if (!known.has(m[1]!) && !BY_GATE.has(m[1]!) && m[1] !== DOC_EXAMPLE) missing.add(m[1]!)
      }
    }
    expect([...missing]).toEqual([])
  })

  it('reads a rule nobody classified as suspected, so a new detector cannot open red', () => {
    expect(evidenceTier('brand_new_rule')).toBe('suspected')
    expect(evidenceTier(null)).toBe('suspected')
    expect(evidenceTier('no-unused-vars', { gate: 'code_health' })).toBe('checked')
  })

  it('keeps a secret key in the built app red: the key in the bundle is the leak itself', () => {
    expect(evidenceTier('key_in_client_bundle')).toBe('checked')
  })
})

describe('a suspected finding is never serious', () => {
  it('caps error at warning and leaves the rest alone', () => {
    expect(cappedSeverity('error', 'suspected')).toBe('warn')
    expect(cappedSeverity('info', 'suspected')).toBe('info')
    expect(cappedSeverity('error', 'checked')).toBe('error')
    expect(capSuspected({ ruleId: 'rpc_secret_reachable_by_anon', severity: 'error' as const }).severity).toBe('warn')
    expect(capSuspected({ ruleId: 'rpc_secret_reachable_by_anon', severity: 'error' as const, evidence: { tier: 'checked' } }).severity).toBe('error')
  })

  it('never fails a radar run, and a checked one still does', () => {
    const result = (evidence?: Record<string, unknown>): DetectorResult[] => [{
      ruleId: 'rpc_secret_reachable_by_anon', state: 'finding', reason: 'r',
      findings: [{ ruleId: 'rpc_secret_reachable_by_anon', severity: 'error', message: 'm', target: null, fix: 'f', evidence }],
    }]
    expect(runStatus(result())).toBe('warn')
    expect(runStatus(result({ tier: 'checked' }))).toBe('fail')
  })

  it('groups five stored false alarms as one suspected warning, below a checked warning', () => {
    const groups = groupRepeatedFindings([
      ...['a', 'b', 'c', 'd', 'e'].map((project_id) => ({ project_id, gate: 'portfolio_radar', rule_id: 'rpc_secret_reachable_by_anon', severity: 'error', message: 'm' })),
      ...['a', 'b'].map((project_id) => ({ project_id, gate: 'radar', rule_id: 'spend_cap_unset', severity: 'warn', message: 'm' })),
    ])
    expect(groups.map((g) => [g.ruleId, g.severity, g.evidence])).toEqual([
      ['spend_cap_unset', 'warn', 'checked'],
      ['rpc_secret_reachable_by_anon', 'warn', 'suspected'],
    ])
  })

  it('reads one checked finding in a group as checked', () => {
    const row = { gate: 'portfolio_radar', rule_id: 'rpc_secret_reachable_by_anon', severity: 'error', message: 'm' }
    expect(groupRepeatedFindings([{ ...row, project_id: 'a' }, { ...row, project_id: 'b', tier: 'checked' }])[0]).toMatchObject({ severity: 'error', evidence: 'checked' })
    expect(storedTier({ fix: 'f', evidence: { tier: 'checked' } })).toBe('checked')
    expect(storedTier(null)).toBeUndefined()
  })
})

describe('a secret function is red only when grants and vault access were read', () => {
  const row = (over: Partial<SecretRpcRow>): SecretRpcRow => ({ schema: 'public', name: 'f', args: '', security_definer: true, anon_execute: true, public_execute: false, reads_secrets: true, ...over })
  const first = (over: Partial<SecretRpcRow>) => evaluateSecretRpcs([row(over)]).findings[0]!

  it('is checked when anyone can call it, its owner reads the vault view it names, and it never looks at the caller', () => {
    expect(first({ reads_vault: true, checks_caller: false })).toMatchObject({ severity: 'error', evidence: { tier: 'checked' } })
  })

  it('is suspected on words alone, when it looks at the caller, or from an older snapshot', () => {
    for (const over of [{ reads_vault: false, checks_caller: false }, { reads_vault: true, checks_caller: true }, {}]) {
      expect(first(over)).toMatchObject({ severity: 'warn', evidence: { tier: 'suspected' } })
    }
    expect(first({}).message).toContain('Check what it returns')
  })
})
