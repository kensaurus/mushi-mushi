/**
 * FILE: packages/server/supabase/functions/_shared/security-check/run.ts
 * PURPOSE: One app's security check run (ADR 0095): the I/O around check.ts
 *          and probe.ts.
 *
 *   1. Take the app's lease (one run at a time; security_check_claim).
 *   2. Proof of ownership: the app's connected Supabase project (its ref and
 *      the app's own access token). No connection, no check, no live test.
 *   3. Read the catalog through the hosted Supabase MCP with read_only=true:
 *      relations, policies, buckets, storage policies, the security advisor.
 *   4. Live tests on that same project only (https://<ref>.supabase.co), when
 *      the app has not turned them off: anon read, anon list, the opt-in
 *      two-account read, and the live site's scripts for secret keys.
 *   5. Severity (decideSeverity: critical only with live evidence) and the
 *      app's overrides (accepted findings are listed, never filed).
 *   6. One `security_check` report per finding (pattern_key). A dismissed one
 *      is never filed again; a proven-closed one that comes back reopens; a
 *      merged fix that still reproduces stays "merged, not live yet".
 *   7. A report whose finding is gone closes as verified with
 *      custom_metadata.resolution.kind = 'security_recheck' and what proved
 *      it, but only when the check that found it ran this time.
 *
 * Never kept: row contents, keys, logins, tokens. Nothing is ever written to
 * the customer's project.
 */

import type { getServiceClient } from '../db.ts'
import { log } from '../logger.ts'
import { errorForLog } from '../log-error.ts'
import { stampCheckFindingBreakdown } from '../experience-writeback.ts'
import { mcpCallTool, type FetchLike } from '../mcp-http-session.ts'
import { parseMcpSqlText } from '../connectors/supabase.ts'
import { RUN_STOPPED_REASON, SEC_OPEN_STATUSES, STALE_RUN_MS } from './read.ts'
import { putOffUntil } from './later.ts'
import { policyRefsOf, type PolicyRef } from '../rls-blast-radius.ts'
import { unwrapUntrusted } from '../supabase-mcp-client.ts'
import { declaredIn, driftRemoveOf, evaluateDrift, liveOnly, MAX_DRIFT_TARGETS, setDriftChoices, sqlDefinerDefs, sqlPolicyDefs, SQL_DRIFT_NAMES, type LiveDefinerDef, type LivePolicyDef } from './drift.ts'
import type { RepoMigrations } from './drift-repo.ts'
import { attributeDrift, outsideGroups, type Sibling } from './drift-owner.ts'
import { driftRemovalAwaitingConfirm } from './drift-confirm.ts'
import {
  applyAuthSettings,
  baseFinding,
  emptyResultSentence,
  evaluateServedKeys,
  evaluateSnapshot,
  finalizeFindings,
  parseOverrides,
  probeSelectOf,
  reportForSecFinding,
  SEC_CHECK_LABELS,
  SQL_SECURITY_BUCKETS,
  SQL_SECURITY_POLICIES,
  SQL_SECURITY_RELATIONS,
  SQL_SECURITY_STORAGE_POLICIES,
  type AdvisorLint,
  type BucketRow,
  type PolicyRow,
  type ProbeEvidence,
  type RelationRow,
  type SecCheckId,
  type SecFinding,
  type SecRuleId,
  type SecuritySnapshot,
  type StoragePolicyRow,
} from './check.ts'
import { anonListProbe, anonReadProbe, assertPublicKey, crossUserProbe, MAX_PROBES, readAuthSettings, scanServedKeys, type ProbeFetch, type ProbeTarget, type TestLogin } from './probe.ts'
import { mergedFixOf } from '../bug-guards-ship.ts'
import { detectTenancyModel, evaluateTenancy, parseTenancyChoice, SQL_TENANCY_CATALOG, type TenancyCatalog, type TenancyChoice, type TenancySummary } from './tenancy.ts'

type Db = ReturnType<typeof getServiceClient>

const slog = log.child('security-check')

export const SECURITY_CHECK_SOURCE = 'security_check'
const MCP_URL = 'https://mcp.supabase.com/mcp'
const REF_RE = /^[a-z0-9]{20}$/
export { SEC_OPEN_STATUSES }
/** Merged by a fix, waiting for the re-test to prove it. */
const MERGED_STATUS = 'fixed'
const PROVEN_STATUSES = ['verified', 'resolved']
/** A fix is running on the report: a scan never closes it under the fix. */
const FIX_RUNNING = ['fixing', 'in_progress']
/** New reports per run; the rest are listed on the page and filed next run. */
export const MAX_NEW_REPORTS = 25
export const RUN_LEASE_SEC = 600

export type SecurityCheckTriggerAll = 'manual' | 'mcp' | 'cron' | 'fix_merged' | 'verify_fix' | 'fix_live'

/**
 * A re-test of one report, once its fix is seen live (fix-verifier, trigger 'fix_live'). The app is
 * read as in any run, but only that report's own finding is judged and probed, and the only write is
 * an update of that report: still open, or gone and closed as proven. It never files a report, never
 * reopens or dismisses one, and its run is left out of "the latest scan" (latestSecurityRun).
 */
export interface SecurityRetestScope {
  reportId: string
}

/** The hosted Supabase MCP, read-only, with the app's own token. */
export interface SecurityMcp {
  sql<T>(query: string): Promise<T[] | null>
  tool(name: string, args?: Record<string, unknown>): Promise<{ text: string | null; error: string | null; status: number }>
}

export interface SecurityCheckDeps {
  now: () => Date
  lease?: {
    claim: (db: Db, projectId: string) => Promise<string | null>
    release: (db: Db, projectId: string, runId: string) => Promise<void>
  }
  resolvePat: (db: Db, projectId: string) => Promise<string | null>
  mcpFor: (ref: string, pat: string) => SecurityMcp
  /** Read a vault://… ref; null when it cannot be read. */
  readSecret: (db: Db, ref: string | null) => Promise<string | null>
  probeFetch: ProbeFetch
  /** SSRF-guarded public GET for the site scan. */
  fetchText: (url: string) => Promise<{ status: number; text: string } | null>
  /** The SQL migrations of the app's connected GitHub repo (drift-repo.ts). Absent: the drift check is not run. */
  repoMigrations?: (db: Db, projectId: string) => Promise<RepoMigrations>
}

export interface SummaryFinding {
  key: string
  ruleId: SecRuleId
  severity: SecFinding['severity']
  title: string
  message: string
  target: SecFinding['target']
  evidence: ProbeEvidence | null
  probe: SecFinding['probe']
  advisors: string[]
  migration: string | null
  accepted: { reason: string | null; at?: string | null } | null
  /** For an advisor lint: the targets it names (at most 50), so an acceptance can name them. */
  targets?: string[]
  reportId: string | null
  /** filed | open | reopened | merged_still_open | dismissed | accepted | capped | proposed (a tenancy finding on an unconfirmed model) */
  state: string
}

export interface SecurityRunSummary {
  status: 'done' | 'not_connected' | 'already_running' | 'error'
  runId: string | null
  checked: SecCheckId[]
  notChecked: Array<{ check: SecCheckId; reason: string }>
  findings: SummaryFinding[]
  filed: number
  reopened: number
  closed: Array<{ reportId: string; key: string; proof: string }>
  /** Drift reports closed because their objects now show where they belong (not fixed). */
  moved?: Array<{ reportId: string; key: string; proof: string }>
  mergedStillOpen: number
  capped: number
  /** One line for the page: never "secure". */
  sentence: string
  warnings: string[]
  /**
   * What the live tests had to work with this run, so the page says what
   * happened instead of guessing: the public key's source ('supabase' read
   * through the app's token, 'saved' in the settings, null when there was
   * none) and, when there was none, why.
   */
  liveTests?: { on: boolean; publicKey: 'supabase' | 'saved' | null; problem: string | null }
  /**
   * Each live policy that reads another table or calls a function, with what
   * it reads (rls-blast-radius.ts). The Mushi check on a pull request reads it
   * to name the tables a permission change reaches (ADR 0122 decision 8).
   */
  policyRefs?: PolicyRef[]
  /**
   * The tenancy check (tenancy.ts): the model it judged against and per-rule marks for the page.
   * `files` is true only when a person confirmed the model: until then findings are listed as
   * proposed and never filed or closed.
   */
  tenancy?: TenancyRunSummary
}

export interface TenancyRunSummary {
  /** model: judged; none: no tenant column (one user per row), or marked so; not_checked: could not read. */
  status: 'model' | 'none' | 'not_checked'
  files: boolean
  reason: string | null
  candidates: Array<{ column: string; root: string; tables: number }>
  summary: TenancySummary | null
}

/**
 * Why the app's token could not hand Mushi the public key, in plain words.
 *
 * @internal Exported for tests only.
 */
export function publicKeyProblem(toolError: string | null, listed: boolean): string {
  if (toolError && /permission|forbidden|unauthori[sz]ed|\b40[13]\b/i.test(toolError)) {
    return "Your Supabase access token is not allowed to read this project's API keys, so Mushi Mushi has no public key to test with."
  }
  if (toolError) return `Mushi Mushi could not read this project's API keys (${toolError.slice(0, 120)}), so it has no public key to test with.`
  return listed ? 'The only key Supabase listed is a secret key, which Mushi Mushi never tests with.' : 'Supabase listed no enabled publishable key for this project.'
}

const ADD_KEY = 'Paste the publishable (anon) key under Settings › Security, Live tests, and the live tests run on the next scan.'

// ── Live MCP ─────────────────────────────────────────────────────────────────

export function liveSecurityMcp(fetchImpl: FetchLike): (ref: string, pat: string) => SecurityMcp {
  return (ref, pat) => {
    const url = `${MCP_URL}?project_ref=${encodeURIComponent(ref)}&read_only=true`
    const tool: SecurityMcp['tool'] = async (name, args = {}) => {
      const r = await mcpCallTool({ url, token: pat, fetchImpl, timeoutMs: 20_000 }, name, args)
      if (r.status !== 200) return { status: r.status, text: null, error: `Supabase answered HTTP ${r.status}` }
      if (r.error || !r.result) return { status: 200, text: null, error: r.error ?? 'Supabase MCP returned no result' }
      const text = r.result.content?.[0]?.text ?? null
      if (r.result.isError) return { status: 200, text: null, error: (text ?? 'tool error').slice(0, 200) }
      return { status: 200, text, error: null }
    }
    return {
      tool,
      async sql<T>(query: string) {
        const r = await tool('execute_sql', { query })
        if (r.error || r.text == null) return null
        return parseMcpSqlText(r.text) as T[] | null
      },
    }
  }
}

/**
 * A hosted MCP tool's text → its JSON value. Handles a bare value, the
 * untrusted-data block, and the `{"result": …}` wrapper the hosted MCP uses
 * since 2026-12 (its `result` is the value, or text with the block).
 *
 * @internal Exported for tests only.
 */
export function mcpToolValue(text: string | null, depth = 0): unknown {
  if (text == null || depth > 2) return null
  let v: unknown
  try {
    v = JSON.parse(text)
  } catch {
    v = unwrapUntrusted(text)
  }
  if (typeof v === 'string' && v !== text) return mcpToolValue(v, depth + 1)
  if (typeof v === 'string') return null
  if (v && typeof v === 'object' && !Array.isArray(v) && 'result' in v && Object.keys(v).length === 1) {
    const r = (v as { result: unknown }).result
    return typeof r === 'string' ? mcpToolValue(r, depth + 1) : r
  }
  return v
}

/** get_advisors output → lints; null when unreadable. */
export function parseAdvisors(text: string | null): AdvisorLint[] | null {
  const v = mcpToolValue(text)
  if (v == null) return null
  const list = Array.isArray(v) ? v : Array.isArray((v as { lints?: unknown })?.lints) ? (v as { lints: unknown[] }).lints : null
  if (!list) return null
  const out: AdvisorLint[] = []
  for (const l of list as Array<Record<string, unknown>>) {
    if (!l || typeof l.name !== 'string') continue
    // Since 2026-12 the advisor groups a lint's targets: { name, count, findings: [{ detail, metadata }] }.
    // One lint per target, so a lint about a table joins Mushi's finding for that table.
    const grouped = Array.isArray(l.findings) ? (l.findings as Array<Record<string, unknown>>) : null
    if (!grouped) {
      out.push(l as unknown as AdvisorLint)
    } else {
      for (const f of grouped.slice(0, 500)) {
        if (!f || typeof f !== 'object') continue
        out.push({ name: l.name, title: (l.title as string | null) ?? null, level: (l.level as string | null) ?? null, remediation: (l.remediation as string | null) ?? null, detail: typeof f.detail === 'string' ? f.detail : null, metadata: (f.metadata as AdvisorLint['metadata']) ?? null })
      }
      if (grouped.length === 0) out.push({ name: l.name, title: (l.title as string | null) ?? null, level: (l.level as string | null) ?? null, remediation: (l.remediation as string | null) ?? null })
    }
    if (out.length >= 5000) break
  }
  return out
}

/** get_publishable_keys output → the first enabled publishable or anon key. */
export function pickPublicKey(text: string | null): string | null {
  const v = mcpToolValue(text)
  if (v == null) return null
  const list = (Array.isArray(v) ? v : Array.isArray((v as { keys?: unknown })?.keys) ? (v as { keys: unknown[] }).keys : []) as Array<Record<string, unknown>>
  const usable = list.filter((k) => typeof k.api_key === 'string' && k.disabled !== true)
  const pub = usable.find((k) => String(k.api_key).startsWith('sb_publishable_')) ?? usable.find((k) => /anon/i.test(String(k.name ?? k.type ?? '')))
  const key = pub ? String(pub.api_key) : null
  if (!key) return null
  try {
    assertPublicKey(key)
  } catch {
    return null
  }
  return key
}

// ── Run ──────────────────────────────────────────────────────────────────────

const RULE_CHECK: Readonly<Record<SecRuleId, SecCheckId>> = {
  rls_off_exposed: 'tables',
  view_bypasses_rls: 'tables',
  policy_public_read_user_data: 'policies',
  policy_signed_in_read_all: 'policies',
  policy_open_write: 'policies',
  bucket_public_listing: 'storage',
  supabase_advisor: 'advisors',
  secret_key_in_client: 'served_keys',
  live_only: 'drift',
  tenant_rls_off: 'tenancy',
  tenant_policy_unscoped: 'tenancy',
  tenant_write_unbound: 'tenancy',
  tenant_user_metadata: 'tenancy',
  tenant_unique_global: 'tenancy',
  tenant_fk_cross: 'tenancy',
  tenant_no_index: 'tenancy',
  tenant_no_root_fk: 'tenancy',
  tenant_rls_bypass_role: 'tenancy',
}

/** A tenancy rule (tenancy.ts). */
export function isTenancyRule(ruleId: string): boolean {
  return ruleId.startsWith('tenant_')
}

/** Tenancy findings whose fix is a plain index: anything else changes who reaches which tenant's data. */
const TENANCY_AUTO_FIX: ReadonlySet<string> = new Set(['tenant_no_index'])

/** The drift check for one run: findings, or why it was not checked (never a pass). */
/**
 * The other apps connected to this Supabase project, with their repos' declared objects (null when
 * unreadable). An app in another workspace is never read: it counts as unreadable (fail closed).
 */
async function siblingsOf(db: Db, projectId: string, ref: string, deps: SecurityCheckDeps): Promise<Sibling[] | null> {
  const { data, error } = await db.from('project_settings').select('project_id').eq('supabase_project_ref', ref).neq('project_id', projectId)
  if (error) return [{ name: 'another app', declared: null, elsewhere: true }]
  const ids = ((data ?? []) as Array<{ project_id: string }>).map((r) => r.project_id)
  if (!ids.length) return null
  const [mine, others] = await Promise.all([
    db.from('projects').select('organization_id').eq('id', projectId).maybeSingle(),
    db.from('projects').select('id, name, organization_id').in('id', ids),
  ])
  const org = (mine.data as { organization_id?: string | null } | null)?.organization_id ?? null
  const byId = new Map(((others.data ?? []) as Array<{ id: string; name: string | null; organization_id: string | null }>).map((p) => [p.id, p]))
  return Promise.all(ids.map(async (id) => {
    const p = byId.get(id)
    if (!p || !org || p.organization_id !== org) return { name: 'another app', declared: null, elsewhere: true }
    if (!deps.repoMigrations) return { name: p.name ?? 'another app', declared: null }
    const repo = await deps.repoMigrations(db, id).catch(() => null)
    return { name: p.name ?? 'another app', declared: repo && repo.ok ? declaredIn(repo.files) : null }
  }))
}

async function checkDrift(db: Db, projectId: string, ref: string, mcp: SecurityMcp, deps: SecurityCheckDeps): Promise<{ ok: true; findings: SecFinding[]; moves: DriftMoves | null; ownTables: Set<string> } | { ok: false; reason: string }> {
  if (!deps.repoMigrations) return { ok: false, reason: 'This server cannot read GitHub repos yet.' }
  const repo = await deps.repoMigrations(db, projectId).catch((e) => ({ ok: false as const, reason: `Mushi Mushi could not read your repo: ${String((e as Error)?.message ?? e).slice(0, 160)}.` }))
  if (!repo.ok) return repo
  const names = await mcp.sql<{ kind: string; schema: string; table: string | null; name: string; args: string | null; oid: string | null }>(SQL_DRIFT_NAMES)
  if (names === null) return { ok: false, reason: 'Mushi Mushi could not read your live policies and functions. Check that your access token has Database (Read).' }
  const declared = declaredIn(repo.files)
  const all = liveOnly(
    {
      policies: names.filter((n) => n.kind === 'policy' && n.table).map((n) => ({ schema: n.schema, table: n.table!, name: n.name })),
      definers: names.filter((n) => n.kind === 'function' && n.oid).map((n) => ({ schema: n.schema, name: n.name, args: n.args ?? '', oid: n.oid! })),
    },
    declared,
  )
  // A database other apps use too: only this app's own objects go in the draft (drift-owner.ts).
  const siblings = await siblingsOf(db, projectId, ref, deps)
  // Every object has one place: this app, another connected app, or "outside" (no connected app
  // made it), shown once on the database's holder app.
  const owner = siblings ? attributeDrift(all, declared, siblings) : null
  const only = owner ? owner.owned : all
  const unclaimedObjs = owner ? owner.unclaimed : null
  const unclaimed = unclaimedObjs ? [...unclaimedObjs.policies.map(policyKey), ...unclaimedObjs.definers.map(definerKey)] : []
  const otherTotal = owner ? Object.values(owner.otherApps).reduce((a, b) => a + b, 0) : 0
  const outside = owner ? [...owner.outside.policies.map(policyKey), ...owner.outside.definers.map(definerKey)] : []
  const holder = owner && outside.length ? await driftHolder(db, projectId, ref) : null
  const isHolder = !holder || holder.id === projectId
  const shared = owner && siblings
    ? { sharedWith: siblings.map((s) => s.name).slice(0, 20), owned: [...only.policies.map(policyKey), ...only.definers.map(definerKey)].slice(0, MAX_DRIFT_TARGETS), unclaimed: unclaimed.slice(0, MAX_DRIFT_TARGETS), unclaimedCount: unclaimed.length, excludedCount: otherTotal, ownerNote: owner.failClosed, otherApps: owner.otherApps }
    : null
  // The sentence added to this app's own finding about objects it does not list as its own.
  const extraSentence = (): string => {
    if (!shared || !owner) return ''
    const parts: string[] = []
    if (shared.unclaimedCount) parts.push(ambiguousSentence(shared.unclaimedCount, owner.failClosed))
    if (otherTotal) parts.push(otherAppsSentence(owner.otherApps))
    if (outside.length && !isHolder && holder) parts.push(`${outside.length} more that no connected app made ${outside.length === 1 ? 'is' : 'are'} listed once, on ${holder.name}.`)
    return parts.length ? ` ${parts.join(' ')}` : ''
  }
  const policyNames = only.policies.slice(0, MAX_DRIFT_TARGETS)
  const definerNames = only.definers.slice(0, MAX_DRIFT_TARGETS)
  // Full text only for what the drafts copy (at most 50 of each).
  const [pdefs, fdefs] = await Promise.all([
    policyNames.length ? mcp.sql<LivePolicyDef>(sqlPolicyDefs(policyNames.slice(0, 50))) : Promise.resolve([] as LivePolicyDef[]),
    definerNames.length ? mcp.sql<{ oid: string; def: string | null; grantees: string[] | null }>(sqlDefinerDefs(definerNames.slice(0, 50))) : Promise.resolve([]),
  ])
  if (pdefs === null || fdefs === null) return { ok: false, reason: 'Mushi Mushi could not read the definitions of your live policies and functions. Check that your access token has Database (Read).' }
  const pByKey = new Map(pdefs.map((p) => [`${p.schema}.${p.table}.${p.name}`, p]))
  const fByOid = new Map(fdefs.map((f) => [f.oid, f]))
  const policies: LivePolicyDef[] = policyNames.map((p) => pByKey.get(`${p.schema}.${p.table}.${p.name}`) ?? { ...p, permissive: true, roles: [], cmd: 'ALL', qual: null, with_check: null })
  const definers: LiveDefinerDef[] = definerNames.map((f) => ({ ...f, def: fByOid.get(f.oid)?.def ?? null, grantees: fByOid.get(f.oid)?.grantees ?? null }))
  // One finding for every live-only object: one row to decide on, one Fix it, one pull request.
  const repoAt = `${repo.repo}@${repo.sha.slice(0, 7)}`
  const findings = evaluateDrift(repoAt, policies, definers, (message, facts, migration) => {
    const targets = [...((facts.targets as string[] | undefined) ?? []), ...(shared?.unclaimed ?? [])].slice(0, MAX_DRIFT_TARGETS)
    const f = baseFinding('live_only', 'drift', 'objects', 'medium', `${message}${extraSentence()}`, { ...facts, targets, targetCount: only.policies.length + only.definers.length + (shared?.unclaimedCount ?? 0), ...(shared ?? {}) }, migration)
    f.title = 'Policies and functions made outside your migrations'
    return f
  })
  // Shared, and none of it is this app's: one read-only finding that lists them, with no draft.
  if (!findings.length && shared && shared.unclaimedCount) {
    const f = baseFinding('live_only', 'drift', 'objects', 'medium', extraSentence().trim(), { repo: repoAt, targets: shared.unclaimed, targetCount: shared.unclaimedCount, policyCount: 0, functionCount: 0, ...shared }, null)
    f.title = 'Policies and functions made outside your migrations'
    findings.push(f)
  }
  // Objects no connected app made: ONE read-only finding on the database's holder app.
  if (owner && outside.length && isHolder) {
    const groups = outsideGroups([...owner.outside.policies.map((p) => (p.schema === 'storage' && p.table === 'objects' ? p.name : p.table)), ...owner.outside.definers.map((d) => d.name)])
    const shown = groups.slice(0, 8).map((g) => `${g.prefix} ${g.count}`).join(' · ') + (groups.length > 8 ? ` · ${groups.length - 8} more name${groups.length - 8 === 1 ? '' : 's'}` : '')
    const where = holder ? `Shown on ${holder.name} because it was the first connected to this database.` : 'Shown on this app because Mushi Mushi could not tell which app was connected to this database first.'
    const n = outside.length
    const message = `${n} ${n === 1 ? 'policy or function' : 'policies and functions'} in this database ${n === 1 ? 'is' : 'are'} not in any connected app's migrations: ${shown}. ${where} If an app or tool of yours makes them, connect it to Mushi Mushi and its own scan claims them; otherwise mark this as meant to be this way. They are listed, never dropped.`
    const f = baseFinding('live_only', 'drift', 'outside', 'low', message, {
      repo: repoAt,
      targets: outside.slice(0, MAX_DRIFT_TARGETS),
      targetCount: n,
      policyCount: owner.outside.policies.length,
      functionCount: owner.outside.definers.length,
      sharedWith: siblings!.map((s) => s.name).slice(0, 20),
      owned: [],
      unclaimed: outside.slice(0, MAX_DRIFT_TARGETS),
      unclaimedCount: n,
      excludedCount: 0,
      ownerNote: where,
      groups: groups.slice(0, 50),
      holder: holder?.name ?? null,
    }, null)
    f.title = 'Policies and functions no connected app made'
    findings.push(f)
  }
  const moves: DriftMoves | null = owner
    ? {
        liveOnly: new Set([...all.policies.map(policyKey), ...all.definers.map(definerKey)]),
        here: new Set([...only.policies.map(policyKey), ...only.definers.map(definerKey), ...unclaimed]),
        outside: new Set(outside),
        cannotTell: new Set(siblings!.some((s) => s.elsewhere) ? unclaimed : []),
        holder: isHolder ? null : holder!.name,
        otherApps: Object.keys(owner.otherApps),
      }
    : null
  return { ok: true, findings, moves, ownTables: declared.tables ?? new Set<string>() }
}

/** Other apps connected to the same Supabase project (an unreadable answer counts as shared). */
async function databaseShared(db: Db, projectId: string, ref: string): Promise<boolean> {
  const { data, error } = await db.from('project_settings').select('project_id').eq('supabase_project_ref', ref).neq('project_id', projectId).limit(1)
  return Boolean(error) || ((data ?? []) as unknown[]).length > 0
}

/**
 * The tenancy check for one run. On a database other apps share, only the tables this app's own
 * migrations create are judged; without that list there is no model (fail closed).
 */
async function checkTenancy(
  db: Db, projectId: string, ref: string, mcp: SecurityMcp, rawChoice: unknown,
  ownTables: Set<string> | null, existingKeys: ReadonlySet<string>, advisorLints: ReadonlySet<string> | null,
): Promise<{ findings: SecFinding[]; run: TenancyRunSummary }> {
  const rows = await mcp.sql<{ tenancy: TenancyCatalog }>(SQL_TENANCY_CATALOG)
  const cat = rows?.[0]?.tenancy ?? null
  if (!cat || !Array.isArray(cat.tables)) {
    return { findings: [], run: { status: 'not_checked', files: false, reason: 'Mushi Mushi could not read your tables and policies for the tenancy check. Check that your access token has Database (Read).', candidates: [], summary: null } }
  }
  const choice: TenancyChoice | null = parseTenancyChoice(rawChoice)
  const shared = await databaseShared(db, projectId, ref)
  if (shared && (!ownTables || ownTables.size === 0)) {
    return { findings: [], run: { status: 'none', files: false, reason: 'This database is shared with other apps, and Mushi Mushi could not read which tables your migrations create (connect your repo), so it cannot tell your tenants\' tables from theirs.', candidates: [], summary: null } }
  }
  const det = detectTenancyModel(cat, choice, shared ? ownTables : null)
  if (!det.model) return { findings: [], run: { status: 'none', files: false, reason: det.reason, candidates: det.candidates.slice(0, 10), summary: null } }
  const { findings, summary } = evaluateTenancy(cat, det.model, { existingKeys, advisorLints, shared })
  return { findings, run: { status: 'model', files: det.model.source === 'confirmed', reason: null, candidates: det.candidates.slice(0, 10), summary } }
}

/** On a shared database: what a vanished drift report's objects became (closeGone). */
interface DriftMoves {
  /** Every object this app's migrations do not make that still exists live. */
  liveOnly: Set<string>
  /** Of those, on this app's own finding. */
  here: Set<string>
  /** Of those, made by no connected app: on the holder app's finding. The rest are other apps'. */
  outside: Set<string>
  /** Of those, whose nobody can say while an app this workspace cannot see uses the database too. */
  cannotTell: Set<string>
  /** The holder app when it is another one; null when this app shows the outside objects. */
  holder: string | null
  otherApps: string[]
}

function policyKey(p: { schema: string; table: string; name: string }): string {
  return `${p.schema}.${p.table}.${p.name}`
}

function definerKey(f: { schema: string; name: string }): string {
  return `${f.schema}.${f.name}`
}

function ambiguousSentence(n: number, why: string | null): string {
  return `${n} more ${n === 1 ? 'is' : 'are'} listed, never dropped: ${why ?? 'Mushi Mushi cannot tell which app made them.'}`
}

function otherAppsSentence(otherApps: Record<string, number>): string {
  const list = Object.entries(otherApps).sort((a, b) => b[1] - a[1]).map(([name, c]) => `${name} ${c}`)
  const total = Object.values(otherApps).reduce((a, b) => a + b, 0)
  return `${total} more belong${total === 1 ? 's' : ''} to other connected apps (${list.join(', ')}) and ${total === 1 ? 'is' : 'are'} on their own findings.`
}

/**
 * The database's holder app: the earliest-created Mushi app in this app's workspace connected to
 * the same Supabase project. Null when it cannot be read (this app then shows the objects itself).
 */
async function driftHolder(db: Db, projectId: string, ref: string): Promise<{ id: string; name: string } | null> {
  const { data, error } = await db.from('project_settings').select('project_id').eq('supabase_project_ref', ref)
  if (error) return null
  const ids = ((data ?? []) as Array<{ project_id: string }>).map((r) => r.project_id)
  if (!ids.length) return null
  const { data: rows, error: e2 } = await db.from('projects').select('id, name, organization_id, created_at').in('id', ids)
  if (e2) return null
  const all = (rows ?? []) as Array<{ id: string; name: string | null; organization_id: string | null; created_at: string | null }>
  const me = all.find((r) => r.id === projectId)
  if (!me) return null
  const first = all
    .filter((r) => r.organization_id === me.organization_id)
    .sort((a, b) => (a.created_at ?? '9999').localeCompare(b.created_at ?? '9999') || a.id.localeCompare(b.id))[0]
  return first ? { id: first.id, name: first.name ?? 'another app' } : null
}

function emptySummary(status: SecurityRunSummary['status'], runId: string | null, sentence: string): SecurityRunSummary {
  return { status, runId, checked: [], notChecked: [], findings: [], filed: 0, reopened: 0, closed: [], mergedStillOpen: 0, capped: 0, sentence, warnings: [] }
}

export async function runSecurityCheck(db: Db, projectId: string, deps: SecurityCheckDeps, trigger: SecurityCheckTriggerAll, scope?: SecurityRetestScope): Promise<SecurityRunSummary> {
  if ((trigger === 'fix_live') !== Boolean(scope)) throw new Error('a fix_live re-test needs its report, and only it has one')
  if (!deps.lease) return checkProject(db, projectId, deps, trigger, scope)
  const leaseId = await deps.lease.claim(db, projectId)
  if (!leaseId) return emptySummary('already_running', null, 'A security check of this app is running. Its result appears here when it finishes.')
  try {
    return await checkProject(db, projectId, deps, trigger, scope)
  } finally {
    await deps.lease.release(db, projectId, leaseId)
  }
}

interface ExistingRow {
  id: string
  status: string
  pattern_key: string | null
  severity: string | null
  environment: Record<string, unknown> | null
  custom_metadata: Record<string, unknown> | null
  closed_reason?: string | null
}

/** custom_metadata with any "fix later" choice removed: a finding that comes back is open now. */
/**
 * What a scan keeps when it rewrites a report's security_check: that only a person starts its fix,
 * and their keep/remove choice ("made outside your migrations"). Dropping them would let a later
 * reopen be fixed on its own with the keep-all draft.
 */
function keptChoices(meta: Record<string, unknown> | null): Record<string, unknown> {
  const sc = ((meta ?? {}) as { security_check?: { person_only?: unknown; person_why?: unknown; remove?: unknown } }).security_check ?? {}
  return { ...(sc.person_only === true ? { person_only: true } : {}), ...(sc.person_why === 'tenancy' ? { person_why: 'tenancy' } : {}), ...(driftRemoveOf(meta).length ? { remove: sc.remove } : {}) }
}

function withoutLater(meta: Record<string, unknown> | null): Record<string, unknown> {
  const m = { ...(meta ?? {}) }
  const sc = m.security_check
  if (sc && typeof sc === 'object' && 'later' in (sc as Record<string, unknown>)) {
    const { later: _later, ...rest } = sc as Record<string, unknown>
    m.security_check = rest
  }
  return m
}

/**
 * "Accept the risk" on the bug page saves no targets in the app's overrides. It covers the ones its
 * report named when the person accepted it (a dismissed report's facts no longer change), until its
 * look-again day. A target the report did not name is not covered.
 */
function riskAcceptedFor(prev: ExistingRow, f: SecFinding, today: string): boolean {
  if (prev.closed_reason !== 'accepted_risk') return false
  const until = ((prev.custom_metadata ?? {}) as { accepted_risk?: { until?: unknown } }).accepted_risk?.until
  if (typeof until !== 'string' || until < today) return false
  const seen = ((prev.environment ?? {}) as { securityCheck?: { facts?: { targets?: unknown } } }).securityCheck?.facts?.targets
  const now = f.facts.targets
  if (!Array.isArray(seen) || !Array.isArray(now)) return false
  // More targets than the finding lists: some are unnamed, so nobody can have accepted them.
  if (typeof f.facts.targetCount === 'number' && f.facts.targetCount > now.length) return false
  return now.every((t) => seen.includes(t))
}

/**
 * A report whose finding this run still finds: fresh evidence on it. An open report gets the new
 * severity and text; ADR 0129 §4: a fix merged or shipped while the report stayed open (it never
 * says "fixed" over this scan), so the live project still showing it reads "merged, still open", as a
 * fixed report whose migration is not applied yet does.
 */
async function markStillFound(db: Db, prev: ExistingRow, f: SecFinding, runId: string, nowIso: string): Promise<'open' | 'merged_still_open'> {
  const stillOpen = { custom_metadata: { ...(prev.custom_metadata ?? {}), security_check: { ...keptChoices(prev.custom_metadata), live: 'still_open', checkedAt: nowIso, runId, evidence: f.evidence } } }
  if (prev.status === MERGED_STATUS) {
    await db.from('reports').update({ updated_at: nowIso, ...stillOpen }).eq('id', prev.id).eq('status', MERGED_STATUS)
    return 'merged_still_open'
  }
  const r = reportForSecFinding(f)
  const merged = mergedFixOf(prev.custom_metadata)
  await db.from('reports').update({
    severity: r.severity, description: r.description, environment: r.environment, updated_at: nowIso,
    ...(merged ? stillOpen : {}),
  }).eq('id', prev.id).eq('status', prev.status)
  return merged ? 'merged_still_open' : 'open'
}

/** Somebody accepted the finding: a decision about it, so its shared Linear issue may be complete (resolveExternalIssue). Never undoes the close. */
async function completeLinearIssue(db: Db, reportId: string, projectId: string): Promise<void> {
  try {
    const { resolveExternalIssue } = await import('../integrations.ts')
    await resolveExternalIssue(reportId, projectId, db, { dismissed: true })
  } catch (err) {
    slog.warn('the Linear issue of an accepted finding was not completed', { reportId, err: errorForLog(err) })
  }
}

/** What a run knows when it closes reports whose finding is gone. */
interface GoneCtx {
  readOk: Record<SecCheckId, boolean>
  tenancyModel: { column: string; root: string } | null
  driftMoves: DriftMoves | null
  target: ProbeTarget | null
  deps: SecurityCheckDeps
  selectOf: Map<string, string>
  runId: string
  nowIso: string
}

type GoneOutcome = { kind: 'skip' } | { kind: 'closed'; proof: string } | { kind: 'moved'; proof: string } | { kind: 'warning'; text: string }

/**
 * A report whose finding this run no longer finds closes as proven (verified, resolution
 * 'security_recheck'), but only when the check that found it ran this time, a tenancy finding was
 * judged on the same model, and a live test (when it had one) no longer reproduces it. A drift report
 * gone only because its objects now show on another app's finding closes as moved; one whose objects
 * nobody can place any more stays open.
 */
async function closeGone(db: Db, r: ExistingRow, ctx: GoneCtx): Promise<GoneOutcome> {
  const { readOk, tenancyModel, driftMoves, target, deps, selectOf, runId, nowIso } = ctx
  if (!r.pattern_key) return { kind: 'skip' }
  if (!(SEC_OPEN_STATUSES as readonly string[]).includes(r.status) && r.status !== MERGED_STATUS) return { kind: 'skip' }
  const sc = ((r.environment ?? {}) as { securityCheck?: { ruleId?: SecRuleId; target?: { kind?: string; name?: string }; probe?: string | null } }).securityCheck
  const ruleId = sc?.ruleId
  if (!ruleId || !(ruleId in RULE_CHECK) || !readOk[RULE_CHECK[ruleId]]) return { kind: 'skip' }
  // A tenancy finding judged against another model (a person changed the tenant column) is not fixed:
  // it stays as it is until a person closes it.
  if (isTenancyRule(ruleId)) {
    const was = ((r.environment ?? {}) as { securityCheck?: { facts?: { model?: { column?: unknown; root?: unknown } } } }).securityCheck?.facts?.model
    if (!tenancyModel || !was || was.column !== tenancyModel.column || was.root !== tenancyModel.root) return { kind: 'skip' }
  }
  // A drift report gone only because its objects now show where they
  // belong was not fixed. Objects it listed still exist, so it closes as moved, never as verified.
  if (ruleId === 'live_only' && driftMoves) {
    const listed = ((r.environment ?? {}) as { securityCheck?: { facts?: { targets?: unknown } } }).securityCheck?.facts?.targets
    const still = (Array.isArray(listed) ? listed : []).filter((t): t is string => typeof t === 'string' && driftMoves.liveOnly.has(t))
    const unsure = still.filter((t) => driftMoves.cannotTell.has(t)).length
    // Nothing moved: Mushi Mushi can no longer tell. The report stays open.
    if (unsure) return { kind: 'warning', text: `${unsure} object${unsure === 1 ? '' : 's'} an earlier report lists still exist${unsure === 1 ? 's' : ''}, and Mushi Mushi cannot tell which app made ${unsure === 1 ? 'it' : 'them'}, so that report stays open.` }
    if (still.length) {
      const to: string[] = []
      if (still.some((t) => driftMoves.here.has(t))) to.push('this app\'s finding "Policies and functions made outside your migrations"')
      if (still.some((t) => driftMoves.outside.has(t))) to.push(driftMoves.holder ? `${driftMoves.holder}'s finding of objects no connected app made` : 'this app\'s finding "Policies and functions no connected app made"')
      if (still.some((t) => !driftMoves.here.has(t) && !driftMoves.outside.has(t))) for (const name of driftMoves.otherApps) to.push(`${name}'s own finding`)
      const proof = `Moved, not fixed: ${still.length} object${still.length === 1 ? '' : 's'} it listed still exist${still.length === 1 ? 's' : ''}${to.length ? `, now shown on ${to.join(' and ')}` : ''}.`
      const { data: shifted } = await db
        .from('reports')
        .update({
          status: 'dismissed',
          closed_reason: 'moved_to_other_app',
          updated_at: nowIso,
          custom_metadata: { ...(r.custom_metadata ?? {}), resolution: { kind: 'drift_moved', proof, still: still.length, to, runId, at: nowIso } },
        })
        .eq('id', r.id)
        .eq('status', r.status)
        .select('id')
      return shifted && (shifted as unknown[]).length ? { kind: 'moved', proof } : { kind: 'skip' }
    }
  }
  let proof = `The check no longer finds it: ${SEC_CHECK_LABELS[RULE_CHECK[ruleId]].toLowerCase()} read this run show it gone.`
  let evidence: ProbeEvidence | null = null
  if (target && sc?.target?.name && (sc.probe === 'anon_read' || sc.probe === 'anon_list')) {
    evidence = sc.probe === 'anon_read' ? await anonReadProbe(target, sc.target.name, deps.probeFetch, deps.now, selectOf.get(sc.target.name) ?? '*') : await anonListProbe(target, sc.target.name, deps.probeFetch, deps.now)
    if (evidence.reproduced === true) return { kind: 'warning', text: `${sc.target.name}: the settings look fixed, but the live test still reproduces it, so it stays open.` }
    if (evidence.reproduced === false) proof = `Live test: ${evidence.detail}`
  }
  const { data: moved } = await db
    .from('reports')
    .update({
      status: 'verified',
      fixed_at: nowIso,
      updated_at: nowIso,
      custom_metadata: { ...(r.custom_metadata ?? {}), resolution: { kind: 'security_recheck', proof, evidence, runId, at: nowIso } },
    })
    .eq('id', r.id)
    .eq('status', r.status)
    .select('id')
  return moved && (moved as unknown[]).length ? { kind: 'closed', proof } : { kind: 'skip' }
}

/**
 * The report a fix_live re-test is for, when it should run: a security_check report of this app,
 * the newest of its finding, with a merged fix still waiting for proof (open with a merged fix, or
 * fixed). Read only. @internal Exported for unit tests.
 */
export async function retestTarget(db: Db, projectId: string, reportId: string): Promise<{ row: ExistingRow; ruleId: SecRuleId } | { skip: string }> {
  const { data } = await db
    .from('reports')
    .select('id, status, pattern_key, severity, environment, custom_metadata, closed_reason, parent_report_id')
    .eq('id', reportId)
    .eq('project_id', projectId)
    .eq('source', SECURITY_CHECK_SOURCE)
    .maybeSingle()
  const row = (data ?? null) as (ExistingRow & { parent_report_id?: string | null }) | null
  if (!row || row.parent_report_id || !row.pattern_key) return { skip: 'Nothing to re-test: this is not a security check finding of this app.' }
  const ruleId = ((row.environment ?? {}) as { securityCheck?: { ruleId?: SecRuleId } }).securityCheck?.ruleId
  if (!ruleId || !(ruleId in RULE_CHECK)) return { skip: 'Nothing to re-test: the finding names no rule this check knows.' }
  const waiting = row.status === MERGED_STATUS || ((SEC_OPEN_STATUSES as readonly string[]).includes(row.status) && Boolean(mergedFixOf(row.custom_metadata)))
  if (!waiting) return { skip: 'Nothing to re-test: no merged fix is waiting for proof on this finding.' }
  const { data: newestRow } = await db
    .from('reports')
    .select('id')
    .eq('project_id', projectId)
    .eq('source', SECURITY_CHECK_SOURCE)
    .eq('pattern_key', row.pattern_key)
    .is('parent_report_id', null)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  if ((newestRow as { id?: string } | null)?.id !== row.id) return { skip: 'Nothing to re-test: a newer report holds this finding.' }
  return { row, ruleId }
}

/**
 * The database handle a re-test writes through: it can update the one report and read nothing else,
 * so a re-test can never file, reopen another, or touch any other table. @internal Exported for unit tests.
 */
export function reportUpdatesOnly(db: Db, reportId: string): Db {
  return {
    from(table: string) {
      if (table !== 'reports') throw new Error(`a re-test writes only its report, not ${table}`)
      return {
        update(values: Record<string, unknown>) {
          return db.from('reports').update(values).eq('id', reportId)
        },
      }
    },
  } as unknown as Db
}

/** The re-test's one decision: still found (fresh evidence), or gone (closed as proven). Nothing else is written. */
async function retestOne(db: Db, row: ExistingRow, found: readonly SecFinding[], ctx: GoneCtx): Promise<{ findings: SummaryFinding[]; closed: SecurityRunSummary['closed']; moved: NonNullable<SecurityRunSummary['moved']>; mergedStillOpen: number; sentence: string; warnings: string[] }> {
  const f = found[0]
  if (f) {
    const base: SummaryFinding = { key: f.key, ruleId: f.ruleId, severity: f.severity, title: f.title, message: f.message, target: f.target, evidence: f.evidence, probe: f.probe, advisors: f.advisors, migration: f.migration, accepted: f.accepted ?? null, reportId: row.id, state: 'open' }
    // An acceptance is a person's choice on the Security page: a re-test leaves it to the next full run.
    if (f.accepted) return { findings: [{ ...base, state: 'accepted' }], closed: [], moved: [], mergedStillOpen: 0, sentence: 'Accepted since the fix merged: left as it is.', warnings: [] }
    const state = await markStillFound(db, row, f, ctx.runId, ctx.nowIso)
    return { findings: [{ ...base, state }], closed: [], moved: [], mergedStillOpen: state === 'merged_still_open' ? 1 : 0, sentence: 'The fix is live, but the check still finds it.', warnings: [] }
  }
  const out = await closeGone(db, row, ctx)
  if (out.kind === 'closed') return { findings: [], closed: [{ reportId: row.id, key: row.pattern_key!, proof: out.proof }], moved: [], mergedStillOpen: 0, sentence: 'The fix is live and the check no longer finds it: closed as proven.', warnings: [] }
  if (out.kind === 'moved') return { findings: [], closed: [], moved: [{ reportId: row.id, key: row.pattern_key!, proof: out.proof }], mergedStillOpen: 0, sentence: 'Moved to another app\'s finding.', warnings: [] }
  return { findings: [], closed: [], moved: [], mergedStillOpen: 0, sentence: 'Not found this time, but not proven gone: it stays as it is.', warnings: out.kind === 'warning' ? [out.text] : [] }
}

async function checkProject(db: Db, projectId: string, deps: SecurityCheckDeps, trigger: SecurityCheckTriggerAll, scope?: SecurityRetestScope): Promise<SecurityRunSummary> {
  const now = deps.now()
  const nowIso = now.toISOString()
  // Close runs that were cut off. Holding the lease, no other run of this app is alive;
  // without one (tests, a caller with no lease), only runs past the stale age.
  const cutOffBefore = deps.lease ? nowIso : new Date(now.getTime() - STALE_RUN_MS).toISOString()
  await db.from('security_check_runs').update({ status: 'error', finished_at: nowIso, error: RUN_STOPPED_REASON }).eq('project_id', projectId).eq('status', 'running').lt('started_at', cutOffBefore)
  const { data: runRow, error: runErr } = await db.from('security_check_runs').insert({ project_id: projectId, trigger, status: 'running', started_at: nowIso }).select('id').maybeSingle()
  if (runErr || !runRow) throw new Error(`could not record the run: ${runErr?.message ?? 'no row'}`)
  const runId = (runRow as { id: string }).id
  let summary: SecurityRunSummary
  try {
    summary = await doCheck(db, projectId, deps, runId, scope)
  } catch (e) {
    const msg = String((e as Error)?.message ?? e).slice(0, 400)
    slog.error('security check failed', { projectId, err: msg })
    summary = { ...emptySummary('error', runId, 'The check stopped with an error. Nothing was changed.'), warnings: [msg] }
  }
  const status = summary.status === 'already_running' ? 'error' : summary.status
  const { error: saveErr } = await db.from('security_check_runs').update({ status, finished_at: deps.now().toISOString(), summary: fitRunSummary(summary), error: summary.status === 'error' ? summary.warnings[0] ?? null : null }).eq('id', runId)
  if (saveErr) {
    // Never leave the run "running": the page would wait on it forever.
    slog.error('security check run not stored', { projectId, err: errorForLog(saveErr) })
    const why = 'The check finished, but Mushi Mushi could not store its result. Scan again.'
    await db.from('security_check_runs').update({ status: 'error', finished_at: deps.now().toISOString(), summary: emptySummary('error', runId, why), error: why }).eq('id', runId)
  }
  return summary
}

/** security_check_runs.summary holds at most 256 KiB (a CHECK); stay under it with room to spare. */
const RUN_SUMMARY_MAX_BYTES = 240_000

/**
 * The summary as stored. One app on a Supabase project shared with others can
 * carry long drift and advisor migrations; the reports keep each finding's
 * migration and evidence, so the stored run drops them first, then shortens
 * messages and target lists. The page reads checked, notChecked, accepted and targets.
 *
 * @internal Exported for tests.
 */
export function fitRunSummary(summary: SecurityRunSummary): SecurityRunSummary {
  const bytes = (s: SecurityRunSummary) => new TextEncoder().encode(JSON.stringify(s)).length
  if (bytes(summary) <= RUN_SUMMARY_MAX_BYTES) return summary
  // The policy list goes first: a pull request's check then says it has no recent scan (Not checked).
  if (summary.policyRefs) {
    const { policyRefs: _refs, ...withoutRefs } = summary
    return fitRunSummary(withoutRefs)
  }
  const note = 'This run listed too much to keep whole: each finding keeps its migration and evidence on its report.'
  const lean: SecurityRunSummary = { ...summary, findings: summary.findings.map((f) => ({ ...f, migration: null, evidence: null })), warnings: [...summary.warnings, note] }
  if (bytes(lean) <= RUN_SUMMARY_MAX_BYTES) return lean
  const short: SecurityRunSummary = { ...lean, findings: lean.findings.map((f) => ({ ...f, message: f.message.slice(0, 300), advisors: f.advisors.slice(0, 20), ...(f.targets ? { targets: f.targets.slice(0, 200) } : {}) })) }
  if (bytes(short) <= RUN_SUMMARY_MAX_BYTES) return short
  // Still too long: keep what a person decided (accepted) first, then as many as fit.
  const ranked = [...short.findings].sort((a, b) => Number(Boolean(b.accepted)) - Number(Boolean(a.accepted)))
  const kept: SummaryFinding[] = []
  let used = bytes({ ...short, findings: [] }) + 200 // room for the warning below
  for (const f of ranked) {
    const n = new TextEncoder().encode(JSON.stringify(f)).length + 1
    if (used + n > RUN_SUMMARY_MAX_BYTES) break
    used += n
    kept.push(f)
  }
  return { ...short, findings: kept, warnings: [...short.warnings, `${short.findings.length - kept.length} findings are listed on their reports only.`] }
}

async function doCheck(db: Db, projectId: string, deps: SecurityCheckDeps, runId: string, scope?: SecurityRetestScope): Promise<SecurityRunSummary> {
  const nowIso = deps.now().toISOString()
  const notChecked: SecurityRunSummary['notChecked'] = []
  const checked: SecCheckId[] = []
  const warnings: string[] = []

  // A re-test of one report: only a merged fix still waiting for proof, and only the newest report of its finding.
  let retest: { row: ExistingRow; ruleId: SecRuleId } | null = null
  if (scope) {
    const found = await retestTarget(db, projectId, scope.reportId)
    if ('skip' in found) return emptySummary('done', runId, found.skip)
    retest = found
  }

  // ── 2. Proof of ownership ─────────────────────────────────────────────────
  const { data: ps } = await db.from('project_settings').select('supabase_project_ref').eq('project_id', projectId).maybeSingle()
  const ref = (ps as { supabase_project_ref?: string | null } | null)?.supabase_project_ref ?? null
  const pat = ref && REF_RE.test(ref) ? await deps.resolvePat(db, projectId).catch(() => null) : null
  if (!ref || !REF_RE.test(ref) || !pat) {
    return emptySummary('not_connected', runId, 'Connect your Supabase project (Connect › Supabase) to run the security check. Mushi Mushi tests only projects you connect with your own access token.')
  }
  const { data: settingsRow } = await db.from('security_check_settings').select('overrides, live_tests, public_key, test_a_email_ref, test_a_password_ref, test_b_email_ref, test_b_password_ref').eq('project_id', projectId).maybeSingle()
  const settings = (settingsRow ?? {}) as Record<string, unknown>
  const overrides = parseOverrides(settings.overrides)
  const liveTests = settings.live_tests !== false

  // ── 3. Catalog, read-only ─────────────────────────────────────────────────
  const mcp = deps.mcpFor(ref, pat)
  const [relations, policies, buckets, storagePolicies, advisorsRes] = await Promise.all([
    mcp.sql<RelationRow>(SQL_SECURITY_RELATIONS),
    mcp.sql<PolicyRow>(SQL_SECURITY_POLICIES),
    mcp.sql<BucketRow>(SQL_SECURITY_BUCKETS),
    mcp.sql<StoragePolicyRow>(SQL_SECURITY_STORAGE_POLICIES),
    mcp.tool('get_advisors', { type: 'security' }),
  ])
  const snapshot: SecuritySnapshot = { relations, policies, buckets, storagePolicies, advisors: advisorsRes.error ? null : parseAdvisors(advisorsRes.text) }
  const readOk: Record<SecCheckId, boolean> = {
    tables: relations !== null,
    policies: relations !== null && policies !== null,
    storage: buckets !== null && storagePolicies !== null,
    advisors: snapshot.advisors !== null,
    served_keys: false,
    drift: false,
    tenancy: false,
    anon_read: false,
    cross_user_read: false,
    anon_list: false,
  }
  for (const c of ['tables', 'policies', 'storage', 'advisors'] as const) {
    if (readOk[c]) checked.push(c)
    else notChecked.push({ check: c, reason: c === 'advisors' ? "Your access token could not read Supabase's advisor. Give it Advisors (Read)." : 'Mushi Mushi could not read this from your database. Check that your access token has Database (Read).' })
  }
  if (!readOk.tables) {
    return { ...emptySummary('error', runId, 'Mushi Mushi could not read your database, so nothing was checked.'), notChecked, warnings: ['The read-only database query failed.'] }
  }
  let findings: SecFinding[] = evaluateSnapshot(snapshot)
  const policyRefs = readOk.policies && relations && policies ? policyRefsOf(policies, relations) : undefined

  // ── 3b. Made outside your migrations: live policies and definers no repo SQL file creates ──
  const drift = await checkDrift(db, projectId, ref, mcp, deps)
  const driftMoves = drift.ok ? drift.moves : null
  if (drift.ok) {
    checked.push('drift')
    readOk.drift = true
    findings.push(...drift.findings)
  } else notChecked.push({ check: 'drift', reason: drift.reason })

  // ── 3c. Tenancy: does each tenant's data stay with that tenant (tenancy.ts) ──
  const advisorLints = snapshot.advisors ? new Set(snapshot.advisors.map((a) => a.name)) : null
  const tenancy = await checkTenancy(db, projectId, ref, mcp, (settings.overrides as { tenancy?: unknown } | null)?.tenancy, drift.ok ? drift.ownTables : null, new Set(findings.map((f) => f.key)), advisorLints)
    .catch((e) => ({ findings: [] as SecFinding[], run: { status: 'not_checked' as const, files: false, reason: `The tenancy check stopped: ${String((e as Error)?.message ?? e).slice(0, 160)}`, candidates: [], summary: null } }))
  if (tenancy.run.status === 'not_checked') notChecked.push({ check: 'tenancy', reason: tenancy.run.reason ?? 'Not checked.' })
  else checked.push('tenancy')
  // Filed and closed only on a model a person confirmed: a detected one is shown as proposed.
  readOk.tenancy = tenancy.run.files
  const tenancyModel = tenancy.run.summary ? { column: tenancy.run.summary.model.column, root: tenancy.run.summary.model.root } : null
  findings.push(...tenancy.findings)
  // A re-test judges and probes only its report's own finding.
  if (retest) findings = findings.filter((f) => f.key === retest.row.pattern_key)

  // ── 4. Live tests ─────────────────────────────────────────────────────────
  let target: ProbeTarget | null = null
  const live: NonNullable<SecurityRunSummary['liveTests']> = { on: liveTests, publicKey: null, problem: null }
  if (!liveTests) {
    for (const c of ['anon_read', 'anon_list', 'cross_user_read', 'served_keys'] as const) notChecked.push({ check: c, reason: 'Live tests are turned off for this app.' })
  } else {
    let key: string | null = null
    const keysRes = await mcp.tool('get_publishable_keys', {})
    key = keysRes.error ? null : pickPublicKey(keysRes.text)
    if (key) live.publicKey = 'supabase'
    // Say why, not just "no key": a token without access to API keys was reported as a missing key.
    else live.problem = publicKeyProblem(keysRes.error, Boolean(!keysRes.error && keysRes.text && /api_key/.test(keysRes.text)))
    if (!key && typeof settings.public_key === 'string') {
      try {
        assertPublicKey(settings.public_key)
        key = settings.public_key
        live.publicKey = 'saved'
        live.problem = null
      } catch {
        warnings.push('The saved public key is a secret key, so it was not used. Replace it with the publishable (anon) key.')
      }
    }
    if (key) target = { ref, publicKey: key }
    else for (const c of ['anon_read', 'anon_list', 'cross_user_read'] as const) notChecked.push({ check: c, reason: `${live.problem} ${ADD_KEY}` })
  }

  // Anonymous sign-ins make "any signed-in user" mean anyone (read only when it matters).
  if (target && findings.some((f) => f.ruleId === 'policy_signed_in_read_all')) {
    const auth = await readAuthSettings(target, deps.probeFetch)
    if (auth) findings = applyAuthSettings(findings, auth)
    else warnings.push('Mushi Mushi could not read whether this app allows anonymous sign-ins, so signed-in findings are scored as signed-in only.')
  }

  // What each relation's anon read test selects (column grants respected).
  const selectOf = new Map((relations ?? []).map((r) => [r.name, probeSelectOf(r)]))

  // Findings each probe kind can prove, worst first, at most MAX_PROBES.
  const byPriority = [...findings].sort((a, b) => (b.baseSeverity === 'high' ? 1 : 0) - (a.baseSeverity === 'high' ? 1 : 0))
  if (target) {
    let n = 0
    for (const f of byPriority) {
      if (n >= MAX_PROBES) break
      if (f.probe === 'anon_read' && (f.target.kind === 'table' || f.target.kind === 'view')) {
        // Nothing filters a definer view, a materialized view or a table with RLS off: empty means empty.
        const unfiltered = f.ruleId === 'view_bypasses_rls' || f.ruleId === 'rls_off_exposed'
        f.evidence = await anonReadProbe(target, f.target.name, deps.probeFetch, deps.now, selectOf.get(f.target.name) ?? '*', { unfiltered })
        n++
      } else if (f.probe === 'anon_list' && f.target.kind === 'bucket') {
        f.evidence = await anonListProbe(target, f.target.name, deps.probeFetch, deps.now)
        n++
      }
    }
    checked.push('anon_read')
    if (findings.some((f) => f.probe === 'anon_list')) checked.push('anon_list')

    // Opt-in two-account test.
    const refs = [settings.test_a_email_ref, settings.test_a_password_ref, settings.test_b_email_ref, settings.test_b_password_ref].map((r) => (typeof r === 'string' ? r : null))
    if (refs.every(Boolean)) {
      const [ae, ap, be, bp] = await Promise.all(refs.map((r) => deps.readSecret(db, r)))
      if (ae && ap && be && bp) {
        const candidates = findings.filter((f) => f.probe === 'cross_user_read' && f.ownerColumn).map((f) => ({ table: f.target.name, ownerColumn: f.ownerColumn! }))
        const logins: { a: TestLogin; b: TestLogin } = { a: { email: ae, password: ap }, b: { email: be, password: bp } }
        const results = candidates.length ? await crossUserProbe(target, logins, candidates, deps.probeFetch, deps.now) : new Map()
        for (const f of findings) {
          if (f.probe === 'cross_user_read' && results.has(f.target.name)) f.evidence = results.get(f.target.name)!
        }
        checked.push('cross_user_read')
      } else {
        notChecked.push({ check: 'cross_user_read', reason: 'The saved test logins could not be read. Save them again.' })
      }
    } else {
      notChecked.push({
        check: 'cross_user_read',
        reason: refs[0] && refs[1]
          ? 'Add a second test login, account B (Settings › Security, Live tests), to test whether one user can read another user’s rows.'
          : 'Add two test logins (Settings › Security, Live tests) to test whether one user can read another user’s rows.',
      })
    }
  }

  // The live site's own scripts, for secret keys (in a re-test, only when its finding is one of those).
  if (liveTests && (!retest || RULE_CHECK[retest.ruleId] === 'served_keys')) {
    // The app's own live site: the recipe's deploy targets, else the site the
    // app already set up for Site watch or the crawler (2026-12-02: no app of
    // ours had deploy.targets, so the scan never ran on a real app).
    const [{ data: snap }, { data: watch }, { data: crawl }] = await Promise.all([
      db.from('app_recipe_snapshots').select('manifest').eq('project_id', projectId).eq('is_current', true).maybeSingle(),
      db.from('site_watches').select('base_url').eq('project_id', projectId).limit(3),
      db.from('project_settings').select('crawler_base_url').eq('project_id', projectId).maybeSingle(),
    ])
    const sites = siteUrlsOf(
      (snap as { manifest?: unknown } | null)?.manifest ?? null,
      [...((watch ?? []) as Array<{ base_url?: unknown }>).map((w) => w.base_url), (crawl as { crawler_base_url?: unknown } | null)?.crawler_base_url],
    )
    if (sites.length === 0) {
      notChecked.push({ check: 'served_keys', reason: 'No live site URL for this app (Site watch, or deploy.targets[].url in mushi.recipe.json), so the site was not scanned.' })
    } else {
      let scanned = false
      for (const site of sites.slice(0, 3)) {
        const r = await scanServedKeys(site, deps.fetchText)
        if (!r) {
          warnings.push(`${site} could not be read.`)
          continue
        }
        scanned = true
        findings.push(...evaluateServedKeys(r.hits, site, nowIso))
      }
      if (scanned) {
        checked.push('served_keys')
        readOk.served_keys = true
      } else notChecked.push({ check: 'served_keys', reason: 'Your live site could not be read.' })
    }
  }

  findings = finalizeFindings(findings, overrides)

  // A re-test leaves here, before the filing below: its writer can only update its own report.
  if (retest) {
    const ctx: GoneCtx = { readOk, tenancyModel, driftMoves, target, deps, selectOf, runId, nowIso }
    const one = await retestOne(reportUpdatesOnly(db, retest.row.id), retest.row, findings.filter((f) => f.key === retest.row.pattern_key), ctx)
    return { status: 'done', runId, checked, notChecked, findings: one.findings, filed: 0, reopened: 0, closed: one.closed, ...(one.moved.length ? { moved: one.moved } : {}), mergedStillOpen: one.mergedStillOpen, capped: 0, sentence: one.sentence, warnings: [...warnings, ...one.warnings], liveTests: live, tenancy: tenancy.run }
  }

  // ── 6/7. Reports ──────────────────────────────────────────────────────────
  const { data: existingData, error: exErr } = await db
    .from('reports')
    .select('id, status, pattern_key, severity, environment, custom_metadata, closed_reason')
    .eq('project_id', projectId)
    .eq('source', SECURITY_CHECK_SOURCE)
    .is('parent_report_id', null)
    .order('created_at', { ascending: false })
    .limit(1000)
  if (exErr) throw new Error(`could not read security_check reports: ${exErr.message}`)
  const existing = (existingData ?? []) as ExistingRow[]
  const newest = new Map<string, ExistingRow>()
  for (const r of existing) if (r.pattern_key && !newest.has(r.pattern_key)) newest.set(r.pattern_key, r)

  const summaryFindings: SummaryFinding[] = []
  let filed = 0
  let reopened = 0
  let mergedStillOpen = 0
  let capped = 0
  for (const found of findings) {
    const prev = newest.get(found.key) ?? null
    // "Made outside your migrations": the objects a person chose to remove stay removed in the
    // fresh draft, so a scan never puts back what they chose (and a running fix is not undone).
    // On a shared database the draft holds only this app's own objects (drift-owner.ts), so a
    // saved choice for any other object has no block to apply to.
    // A plan saved before a person confirmed it on the Security page (drift-confirm.ts) is not applied:
    // the draft keeps those objects until they are ticked and confirmed there.
    const removed = found.ruleId === 'live_only' && found.migration && !driftRemovalAwaitingConfirm(prev ? { environment: { securityCheck: { ruleId: 'live_only' } }, custom_metadata: prev.custom_metadata } : null) ? driftRemoveOf(prev?.custom_metadata) : []
    const f: SecFinding = removed.length ? { ...found, migration: setDriftChoices(found.migration!, new Set(removed)) } : found
    const base: SummaryFinding = { key: f.key, ruleId: f.ruleId, severity: f.severity, title: f.title, message: f.message, target: f.target, evidence: f.evidence, probe: f.probe, advisors: f.advisors, migration: f.migration, accepted: f.accepted ?? null, ...((f.target.kind === 'advisor' || f.target.kind === 'drift' || f.target.kind === 'tenancy') && Array.isArray(f.facts.targets) ? { targets: f.facts.targets as string[] } : {}), reportId: null, state: 'open' }
    // A tenancy finding on a model nobody confirmed yet: shown, never filed.
    if (isTenancyRule(f.ruleId) && !tenancy.run.files) {
      summaryFindings.push({ ...base, reportId: prev?.id ?? null, state: 'proposed' })
      continue
    }
    if (f.accepted) {
      // An acceptance saved through the API or MCP (not the console's button) left its report open,
      // and the page counted it as an open finding. Close it the way the console's accept does.
      // A rule turned off is not an acceptance of this finding: its report stays as it is.
      // Never while a fix is running: that report closes when the fix ends, on a later scan.
      if (prev && overrides.rules?.[f.ruleId]?.enabled !== false && (SEC_OPEN_STATUSES as readonly string[]).includes(prev.status) && !FIX_RUNNING.includes(prev.status)) {
        const { data: closed } = await db.from('reports').update({
          status: 'dismissed',
          closed_reason: 'working_as_intended',
          updated_at: nowIso,
          custom_metadata: { ...(prev.custom_metadata ?? {}), security_check: { ...keptChoices(prev.custom_metadata), accepted: { reason: f.accepted.reason, at: f.accepted.at ?? null, runId } } },
        }).eq('id', prev.id).eq('status', prev.status).select('id')
        if (closed && (closed as unknown[]).length) await completeLinearIssue(db, prev.id, projectId)
      }
      summaryFindings.push({ ...base, reportId: prev?.id ?? null, state: 'accepted' })
      continue
    }
    const r = reportForSecFinding(f)
    if (prev && ((SEC_OPEN_STATUSES as readonly string[]).includes(prev.status) || prev.status === MERGED_STATUS)) {
      const state = await markStillFound(db, prev, f, runId, nowIso)
      if (state === 'merged_still_open') mergedStillOpen++
      summaryFindings.push({ ...base, reportId: prev.id, state })
      continue
    }
    // An advisor lint accepted for named targets that now names more: its report was dismissed by
    // the acceptance, and staying dismissed would hide the new targets. Reopen it.
    const newSince = Array.isArray(f.facts.newSinceAccepted) ? (f.facts.newSinceAccepted as string[]) : []
    // Also a report accepted as works-as-intended whose acceptance is gone (a person reopened it, or
    // it was dismissed by an acceptance that no longer covers it): staying dismissed would hide it for good.
    // A report a person dismissed on its own page (no acceptance marker) stays as they left it.
    const acceptanceGone = prev?.status === 'dismissed' && prev.closed_reason === 'working_as_intended' && Boolean(((prev.custom_metadata ?? {}) as { security_check?: { accepted?: unknown } }).security_check?.accepted)
    if (prev && prev.status === 'dismissed' && (f.facts.acceptanceLapsed === true || acceptanceGone) && !riskAcceptedFor(prev, f, nowIso.slice(0, 10))) {
      const { data: moved } = await db
        .from('reports')
        .update({ status: 'reopened', closed_reason: null, reopened_at: nowIso, severity: r.severity, description: r.description, environment: r.environment, updated_at: nowIso, custom_metadata: { ...withoutLater(prev.custom_metadata), regressed: { at: nowIso, from_status: 'dismissed', runId, ...(f.facts.acceptanceLapsed === true ? { newSinceAccepted: newSince.slice(0, 20) } : { acceptanceRemoved: true }) } } })
        .eq('id', prev.id)
        .eq('status', 'dismissed')
        .select('id')
      if (moved && (moved as unknown[]).length) reopened++
      summaryFindings.push({ ...base, reportId: prev.id, state: 'reopened' })
      continue
    }
    if (prev && prev.status === 'dismissed') {
      summaryFindings.push({ ...base, reportId: prev.id, state: 'dismissed' })
      continue
    }
    if (prev && PROVEN_STATUSES.includes(prev.status)) {
      const { data: moved } = await db
        .from('reports')
        .update({ status: 'reopened', reopened_at: nowIso, severity: r.severity, description: r.description, environment: r.environment, updated_at: nowIso, custom_metadata: { ...withoutLater(prev.custom_metadata), regressed: { at: nowIso, from_status: prev.status, runId } } })
        .eq('id', prev.id)
        .eq('status', prev.status)
        .select('id')
      if (moved && (moved as unknown[]).length) reopened++
      summaryFindings.push({ ...base, reportId: prev.id, state: 'reopened' })
      continue
    }
    if (filed >= MAX_NEW_REPORTS) {
      capped++
      summaryFindings.push({ ...base, state: 'capped' })
      continue
    }
    const { data: report, error } = await db.from('reports').insert({
      project_id: projectId,
      source: SECURITY_CHECK_SOURCE,
      category: 'bug',
      description: r.description,
      summary: r.summary,
      component: r.component,
      severity: r.severity,
      status: 'classified',
      confidence: 1,
      bug_ontology_tags: ['security', f.ruleId],
      pattern_key: r.pattern_key,
      reporter_token_hash: 'cron:security-check',
      environment: r.environment,
      // Which live-only objects to keep or remove is the person's call: nothing fixes these on its own.
      ...(f.ruleId === 'live_only' ? { custom_metadata: { security_check: { person_only: true } } } : {}),
      // Who can reach each tenant's data is a person's change; a plain index is not.
      ...(isTenancyRule(f.ruleId) && !TENANCY_AUTO_FIX.has(f.ruleId) ? { custom_metadata: { security_check: { person_only: true, person_why: 'tenancy' } } } : {}),
    }).select('id').maybeSingle()
    if (error?.code === '23505') {
      summaryFindings.push({ ...base, state: 'open' })
      continue
    }
    if (error || !report) {
      warnings.push(`Report for ${f.title} not filed: ${(error?.message ?? 'no row').slice(0, 160)}`)
      summaryFindings.push({ ...base, state: 'capped' })
      continue
    }
    filed++
    // ADR 0131 (ebt_v1): nobody's flow broke, so the breakdown is `none` by fixed rule. Best effort.
    await stampCheckFindingBreakdown(db, projectId, (report as { id: string }).id, { source: SECURITY_CHECK_SOURCE }, (m, meta) => slog.warn(m, meta))
    summaryFindings.push({ ...base, reportId: (report as { id: string }).id, state: 'filed' })
  }

  // Close what this run proves gone.
  const present = new Set(findings.map((f) => f.key))
  const closed: SecurityRunSummary['closed'] = []
  const movedReports: NonNullable<SecurityRunSummary['moved']> = []
  const goneCtx: GoneCtx = { readOk, tenancyModel, driftMoves, target, deps, selectOf, runId, nowIso }
  for (const r of existing) {
    if (!r.pattern_key || present.has(r.pattern_key) || newest.get(r.pattern_key)?.id !== r.id) continue
    const out = await closeGone(db, r, goneCtx)
    if (out.kind === 'closed') closed.push({ reportId: r.id, key: r.pattern_key, proof: out.proof })
    else if (out.kind === 'moved') movedReports.push({ reportId: r.id, key: r.pattern_key, proof: out.proof })
    else if (out.kind === 'warning') warnings.push(out.text)
  }

  // A finding a person set for later is real but not counted as open; the sentence names it apart.
  const laterIds = new Set(existing.filter((r) => putOffUntil(r.custom_metadata, new Date(nowIso))).map((r) => r.id))
  const isLater = (f: SummaryFinding) => f.state === 'open' && f.reportId !== null && laterIds.has(f.reportId)
  const open = summaryFindings.filter((f) => f.state !== 'accepted' && f.state !== 'dismissed' && f.state !== 'proposed' && !isLater(f))
  const laterCount = summaryFindings.filter(isLater).length
  const proposedCount = summaryFindings.filter((f) => f.state === 'proposed').length
  const laterPart = (laterCount ? ` ${laterCount} set for later.` : '') + (proposedCount ? ` ${proposedCount} tenancy finding${proposedCount === 1 ? '' : 's'} wait${proposedCount === 1 ? 's' : ''} for you to confirm the tenant column.` : '')
  const noLiveTest = !live.on ? 'Live tests are turned off for this app.' : !target ? live.problem : null
  const sentence = open.length
    ? `${open.length} finding${open.length === 1 ? '' : 's'}${open.some((f) => f.severity === 'critical') ? `, ${open.filter((f) => f.severity === 'critical').length} proven by a live test` : ''}.${laterPart}${noLiveTest ? ` None was tested live: ${noLiveTest}` : ''}`
    : laterCount || proposedCount
      ? `Nothing open now.${laterPart}`
      : emptyResultSentence(notChecked)
  if (capped) warnings.push(`${capped} more finding${capped === 1 ? ' is' : 's are'} listed here and filed on the next run (limit ${MAX_NEW_REPORTS} a run).`)
  slog.info('security check', { projectId, findings: findings.length, filed, reopened, closed: closed.length, notChecked: notChecked.length })
  return { status: 'done', runId, checked, notChecked, findings: summaryFindings, filed, reopened, closed, ...(movedReports.length ? { moved: movedReports } : {}), mergedStillOpen, capped, sentence, warnings, liveTests: live, tenancy: tenancy.run, ...(policyRefs ? { policyRefs } : {}) }
}

/**
 * The app's https site URLs: the recipe manifest's deploy targets (untrusted
 * repo text) first, then the sites the app set up in the console. Fetched
 * through publicFetch, which refuses private addresses.
 */
export function siteUrlsOf(manifest: unknown, configured: readonly unknown[] = []): string[] {
  const m = (manifest && typeof manifest === 'object' ? manifest : {}) as { deploy?: { targets?: unknown } }
  const out: string[] = []
  const fromRecipe = Array.isArray(m.deploy?.targets) ? (m.deploy!.targets as unknown[]).slice(0, 20).map((t) => (t as { url?: unknown })?.url) : []
  for (const u of [...fromRecipe, ...configured.slice(0, 10)]) {
    if (typeof u !== 'string' || u.length > 2000) continue
    try {
      const url = new URL(u)
      if (url.protocol === 'https:' && !out.includes(url.toString())) out.push(url.toString())
    } catch {
      // not a URL
    }
  }
  return out
}

export const dbSecurityLease: NonNullable<SecurityCheckDeps['lease']> = {
  claim: async (db, projectId) => {
    const { data, error } = await db.rpc('security_check_claim', { p_project_id: projectId, p_ttl_seconds: RUN_LEASE_SEC })
    if (error) throw new Error(`could not take the run lease: ${error.message}`)
    return typeof data === 'string' ? data : null
  },
  release: async (db, projectId, runId) => {
    const { error } = await db.rpc('security_check_release', { p_project_id: projectId, p_run_id: runId })
    if (error) slog.warn('lease not released; it expires on its own', { projectId, err: errorForLog(error) })
  },
}
