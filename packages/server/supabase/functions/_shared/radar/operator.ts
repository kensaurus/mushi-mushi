/**
 * FILE: packages/server/supabase/functions/_shared/radar/operator.ts
 * PURPOSE: Read what the operator detectors need for one project and run
 *          them (Plan 020 Phase 2): heartbeats, reports and page views; the
 *          keys Mushi stores and their last tests (byok_keys); connector
 *          probes and current snapshots; the newest integration health check
 *          per integration; the recipe manifest's `spend` block; Cursor
 *          spend-down keys this app can use (ADR 0028). Called by
 *          runRadar (radar-scan, daily, and "Run now").
 *
 * Every read is checked: a read that fails turns the rules that need it into
 * `error` with the reason — never a quiet `ok` or `unknown`.
 * `key_in_client_bundle` is not here: only the host's CI sees built bundles
 * (`mushi radar scan --push`).
 */

import type { getServiceClient } from '../db.ts'
import { getConnector } from '../connectors/index.ts'
import type { ConnectorSnapshot } from '../connectors/types.ts'
import {
  byokObservation,
  BYOK_USE_TRACKED_SINCE,
  evaluateDeadApp,
  evaluateKillSwitches,
  evaluateProviderKeys,
  evaluateProviderLimits,
  evaluateSpendDownIdle,
  evaluateStoreScopes,
  evaluateUnusedKeys,
  INTEGRATION_CREDENTIAL_KINDS,
  integrationObservation,
  isAppHeartbeat,
  isUsableByokKey,
  paidFeaturesFromManifest,
  providerLimitsFromManifest,
  SDK_KEY_USE_TRACKED_SINCE,
  STORE_CONNECTOR_KINDS,
  type ByokCredentialRow,
  type CredentialObservation,
  type IntegrationHealthRow,
  type ProviderSpend,
  type ProviderUse,
  type ScopeCatalog,
  type SpendDownRadarKey,
  type StoreCredentialState,
  type StoredKey,
} from './operator-detectors.ts'
import type { DetectorResult, RadarRuleId } from './types.ts'
import { keyOwnerFilter, projectKeyOwner } from '../byok-scope.ts'
import { keyDispatchesToday, keyProjects } from '../spend-down-db.ts'
import {
  SPEND_DOWN_DEFAULT_DAILY_LIMIT,
  SPEND_DOWN_DEFAULT_WINDOW_DAYS,
  spendDownWindow,
  type SpendDownKey,
  type SpendDownTick,
} from '../spend-down.ts'

type Db = ReturnType<typeof getServiceClient>
type Failure = CredentialObservation['failure']

export const OPERATOR_RULES = [
  'dead_app_live_spend',
  'provider_key_invalid',
  'store_credential_scope_missing',
  'key_unused_90d',
  'paid_feature_no_kill_switch',
  'provider_limit_unset',
  'spend_down_idle',
] as const satisfies readonly RadarRuleId[]
type OperatorRule = (typeof OPERATOR_RULES)[number]

type Read = 'keys' | 'byok' | 'activity' | 'connectors' | 'health'

/** Which reads each rule needs; a failed read errors exactly these rules. */
const NEEDS: Record<OperatorRule, ReadonlyArray<Read>> = {
  dead_app_live_spend: ['keys', 'byok', 'activity', 'connectors'],
  provider_key_invalid: ['connectors', 'byok', 'health'],
  store_credential_scope_missing: ['connectors'],
  key_unused_90d: ['keys', 'byok'],
  paid_feature_no_kill_switch: ['connectors'],
  provider_limit_unset: ['connectors', 'byok'],
  spend_down_idle: ['byok'],
}

/** Keys whose every use goes through apiKeyAuth, which stamps last_seen_at. */
const SDK_ONLY_SCOPES = new Set(['report:write'])
const LEGACY_CREDENTIAL_KINDS: Record<string, string> = { github: 'GitHub', supabase: 'Supabase', sentry: 'Sentry' }
const NO_CREDENTIAL_KINDS = new Set(['public_probe', 'http'])
const PROVIDER_VENDOR: Record<string, string> = { openai: 'OpenAI', anthropic: 'Anthropic' }

interface InstanceRow {
  id: string
  kind: string
  display_name: string
  config: Record<string, unknown> | null
  status: string
  enabled_capabilities: string[] | null
  missing_scopes: string[] | null
  last_probe_at: string | null
  last_probe_failure: Failure
}

interface SnapshotRow {
  kind: string
  connector_instance_id: string | null
  ok: boolean
  error_kind: Failure
  observed_at: string
  snapshot: ConnectorSnapshot | null
}

const INSTANCE_COLS = 'id, kind, display_name, config, status, enabled_capabilities, missing_scopes, last_probe_at, last_probe_failure'

function providerOf(config: Record<string, unknown> | null): string | null {
  const p = config?.provider
  return p === 'openai' || p === 'anthropic' ? p : null
}

/** Spend tied to this project in an llm_usage snapshot, or null when the snapshot has none for it. */
function llmSpend(snap: SnapshotRow, projectId: string): { provider: string | null; usd: number | null } {
  const facts = (snap.snapshot?.facts ?? {}) as { provider?: unknown; perProject?: Record<string, unknown> }
  const provider = facts.provider === 'openai' || facts.provider === 'anthropic' ? facts.provider : null
  const raw = facts.perProject?.[projectId]
  return { provider, usd: typeof raw === 'number' && Number.isFinite(raw) ? raw : snap.ok ? 0 : null }
}

interface ByokSpendRow extends ByokCredentialRow {
  created_at: string
  last_used_at: string | null
  project_id: string | null
  organization_id: string | null
  spend_down_enabled: boolean | null
  spend_down_model: string | null
  spend_down_daily_limit: number | null
  spend_down_window_days: number | null
  credits_expire_at: string | null
  spend_down_last_summary: unknown
}

const BYOK_COLS =
  'id, provider_slug, label, key_hint, status, test_status, last_tested_at, created_at, last_used_at, project_id, organization_id, credits_expire_at, spend_down_enabled, spend_down_model, spend_down_daily_limit, spend_down_window_days, spend_down_last_summary'

/** A stored tick counts only when it carries today's dispatch count. */
function spendDownTick(raw: unknown): SpendDownTick | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const o = raw as { dispatched?: unknown; projects?: unknown; at?: unknown }
  if (typeof o.dispatched !== 'number') return null
  const projects = Array.isArray(o.projects)
    ? o.projects.flatMap((p) => {
        if (!p || typeof p !== 'object') return []
        const r = p as { projectId?: unknown; dispatched?: unknown; stopped?: unknown }
        if (typeof r.projectId !== 'string') return []
        return [{
          projectId: r.projectId,
          dispatched: typeof r.dispatched === 'number' ? r.dispatched : 0,
          ...(typeof r.stopped === 'string' ? { stopped: r.stopped } : {}),
        }]
      })
    : []
  return { dispatched: o.dispatched, projects, ...(typeof o.at === 'string' ? { at: o.at } : {}) }
}

function asSpendDownKey(row: ByokSpendRow): SpendDownKey {
  return {
    id: row.id,
    provider_slug: 'cursor',
    project_id: row.project_id,
    organization_id: row.organization_id,
    status: row.status,
    credits_expire_at: row.credits_expire_at,
    spend_down_enabled: true,
    spend_down_model: row.spend_down_model,
    spend_down_daily_limit: row.spend_down_daily_limit ?? SPEND_DOWN_DEFAULT_DAILY_LIMIT,
    spend_down_window_days: row.spend_down_window_days ?? SPEND_DOWN_DEFAULT_WINDOW_DAYS,
  }
}

/**
 * Cursor keys with spend-down on, plus the apps they pay for and today's count.
 * A shared key that pays for other apps but not this one is left out, so its
 * finding lands on the apps it serves. A shared key that serves no app stays on
 * every app that can see it: any of them can turn auto-fix on to use it.
 */
async function loadSpendDownRadarKeys(db: Db, projectId: string, rows: readonly ByokSpendRow[], now: Date): Promise<SpendDownRadarKey[]> {
  const out: SpendDownRadarKey[] = []
  for (const row of rows) {
    if (row.provider_slug !== 'cursor' || row.spend_down_enabled !== true) continue
    const key = asSpendDownKey(row)
    const idleFacts = {
      servedProjectIds: [] as string[],
      dispatchedToday: 0,
      lastSummary: spendDownTick(row.spend_down_last_summary),
      idleNote: null as string | null,
      idleKind: null as 'outranked' | 'reach' | 'dial' | null,
    }
    if (spendDownWindow(key, now).state === 'active') {
      const [served, dispatchedToday] = await Promise.all([
        keyProjects(db as never, key),
        keyDispatchesToday(db as never, key.id, now),
      ])
      if (row.project_id == null && served.ids.length > 0 && !served.ids.includes(projectId)) continue
      idleFacts.servedProjectIds = served.ids
      idleFacts.dispatchedToday = dispatchedToday
      idleFacts.idleNote = served.idleNote
      idleFacts.idleKind = served.idleKind ?? null
    }
    out.push({ id: row.id, label: row.label, key, ...idleFacts })
  }
  return out
}

export async function operatorRadarResults(db: Db, projectId: string, manifest: unknown, now: Date): Promise<DetectorResult[]> {
  const errors: Partial<Record<Read, string>> = {}
  const note = (k: keyof typeof errors, what: string, err: { message: string } | null) => {
    if (err && !errors[k]) errors[k] = `Could not read ${what}: ${err.message.slice(0, 200)}`
  }

  // The project's own AI keys and its organization's shared ones (ADR 0023).
  const keyOwner = await projectKeyOwner(db as never, projectId)
  const [keysRes, byokRes, reportRes, eventRes, snapRes, bindRes, ownedRes] = await Promise.all([
    db.from('project_api_keys').select('id, label, scopes, is_active, created_at, last_seen_at, last_seen_origin, last_seen_user_agent').eq('project_id', projectId),
    db.from('byok_keys').select(BYOK_COLS).or(keyOwnerFilter(keyOwner)),
    db.from('reports').select('created_at').eq('project_id', projectId).order('created_at', { ascending: false }).limit(1).maybeSingle(),
    db.from('product_events').select('ts').eq('project_id', projectId).order('ts', { ascending: false }).limit(1).maybeSingle(),
    db.from('connector_snapshots').select('kind, connector_instance_id, ok, error_kind, observed_at, snapshot').eq('project_id', projectId).eq('is_current', true),
    db.from('connector_bindings').select('connector_instance_id').eq('project_id', projectId),
    db.from('connector_instances').select(INSTANCE_COLS).eq('project_id', projectId),
  ])
  note('keys', 'the Mushi Mushi keys', keysRes.error)
  note('byok', 'the stored provider keys', byokRes.error)
  note('activity', 'the latest report', reportRes.error)
  note('activity', 'the latest page view', eventRes.error)
  note('connectors', 'the connector snapshots', snapRes.error)
  note('connectors', 'the connector bindings', bindRes.error)
  note('connectors', 'the connectors', ownedRes.error)

  // The newest health check per integration (one indexed read each: the cron writes every 15 minutes).
  const healthRes = await Promise.all(INTEGRATION_CREDENTIAL_KINDS.map((kind) =>
    db.from('integration_health_history').select('kind, status, http_status, checked_at').eq('project_id', projectId).eq('kind', kind).order('checked_at', { ascending: false }).limit(1).maybeSingle()))
  for (const h of healthRes) note('health', 'the integration health checks', h.error)

  const instances = new Map<string, InstanceRow>(((ownedRes.data ?? []) as InstanceRow[]).map((r) => [r.id, r]))
  const boundIds = [...new Set(((bindRes.data ?? []) as Array<{ connector_instance_id: string }>).map((b) => b.connector_instance_id))].filter((id) => !instances.has(id))
  if (boundIds.length > 0) {
    const bound = await db.from('connector_instances').select(INSTANCE_COLS).in('id', boundIds)
    note('connectors', 'the bound connectors', bound.error)
    for (const r of (bound.data ?? []) as InstanceRow[]) instances.set(r.id, r)
  }

  const apiKeys = (keysRes.data ?? []) as Array<{ label: string | null; scopes: string[] | null; is_active: boolean | null; created_at: string; last_seen_at: string | null; last_seen_origin: string | null; last_seen_user_agent: string | null }>
  const byokRows = (byokRes.data ?? []) as ByokSpendRow[]
  const byok = byokRows.filter((k) => k.status !== 'disabled')
  const snaps = (snapRes.data ?? []) as SnapshotRow[]
  const llmSnaps = snaps.filter((s) => s.kind === 'llm_usage')

  // ── inputs ──
  // Only a heartbeat from the app itself counts as use; the host's CI pushes with an SDK key too.
  const lastSdkHeartbeat = apiKeys.filter((k) => isAppHeartbeat(k.last_seen_origin, k.last_seen_user_agent)).map((k) => k.last_seen_at).filter((x): x is string => Boolean(x)).sort().pop() ?? null
  let providerSpend: number | null = null
  let providerSpendVendor: string | null = null
  for (const s of llmSnaps.filter((x) => x.ok)) {
    const sp = llmSpend(s, projectId)
    if (sp.usd == null) continue
    providerSpend = (providerSpend ?? 0) + sp.usd
    providerSpendVendor = providerSpendVendor ? 'AI provider' : sp.provider ? PROVIDER_VENDOR[sp.provider] : 'AI provider'
  }
  const supa = snaps.find((s) => s.kind === 'supabase' && s.connector_instance_id == null && s.ok)
  const fnFacts = (supa?.snapshot?.facts as { functions?: unknown } | undefined)?.functions
  const liveFunctions = Array.isArray(fnFacts) ? fnFacts.length : null

  const observations: CredentialObservation[] = []
  for (const inst of instances.values()) {
    if (NO_CREDENTIAL_KINDS.has(inst.kind) || inst.status === 'not_connected') continue
    const base = { credentialId: inst.id, kind: inst.kind, name: inst.display_name, provider: providerOf(inst.config) }
    if (inst.last_probe_at) observations.push({ ...base, source: 'probe', at: inst.last_probe_at, ok: inst.status === 'connected', failure: inst.last_probe_failure ?? null })
    for (const s of snaps.filter((x) => x.connector_instance_id === inst.id)) {
      observations.push({ ...base, source: 'snapshot', at: s.observed_at, ok: s.ok, failure: s.ok ? null : s.error_kind ?? null })
    }
  }
  for (const s of snaps.filter((x) => x.connector_instance_id == null && LEGACY_CREDENTIAL_KINDS[x.kind])) {
    observations.push({ credentialId: `legacy:${s.kind}`, kind: s.kind, name: LEGACY_CREDENTIAL_KINDS[s.kind], provider: null, source: 'snapshot', at: s.observed_at, ok: s.ok, failure: s.ok ? null : s.error_kind ?? null })
  }
  // BYOK keys: tested on save, by "Test key", and daily by integration-health-probe (401 -> auth_failed).
  for (const k of byok) {
    const o = byokObservation(k)
    if (o) observations.push(o)
  }
  // Integration credentials (Linear, Cursor, Claude Code, Langfuse, routing): the newest health check.
  for (const h of healthRes) {
    const o = h.data ? integrationObservation(h.data as IntegrationHealthRow) : null
    if (o) observations.push(o)
  }

  const catalog: Record<string, ScopeCatalog[string]> = {}
  for (const k of STORE_CONNECTOR_KINDS) catalog[k] = getConnector(k).requiredScopes
  const storeStates: StoreCredentialState[] = [...instances.values()]
    .filter((i): i is InstanceRow & { kind: StoreCredentialState['kind'] } => (STORE_CONNECTOR_KINDS as readonly string[]).includes(i.kind))
    .map((i) => {
      const denied = snaps.find((s) => s.connector_instance_id === i.id && !s.ok && s.error_kind === 'permission_missing')
      const read = snaps.find((s) => s.connector_instance_id === i.id && s.ok)
      return {
        id: i.id, kind: i.kind, name: i.display_name, status: i.status,
        enabledCapabilities: i.enabled_capabilities ?? ['snapshot', 'drift'],
        missingScopes: i.missing_scopes, lastProbeAt: i.last_probe_at, snapshotDeniedAt: denied?.observed_at ?? null,
        snapshotOkAt: read?.observed_at ?? null,
      }
    })

  const storedKeys: StoredKey[] = []
  let untracked = 0
  for (const k of apiKeys) {
    if (!k.is_active) continue
    const scopes = k.scopes ?? []
    if (scopes.length > 0 && scopes.every((s) => SDK_ONLY_SCOPES.has(s))) {
      storedKeys.push({ kind: 'mushi_sdk', label: k.label ?? 'default', provider: null, createdAt: k.created_at, lastUsedAt: k.last_seen_at, trackedSince: SDK_KEY_USE_TRACKED_SINCE })
    } else {
      untracked++
    }
  }
  for (const k of byok) {
    storedKeys.push({ kind: 'byok', label: k.label || k.key_hint || k.provider_slug, provider: k.provider_slug, createdAt: k.created_at, lastUsedAt: k.last_used_at, trackedSince: BYOK_USE_TRACKED_SINCE })
  }

  const spendRows: ProviderSpend[] = []
  const uses: ProviderUse[] = []
  for (const inst of [...instances.values()].filter((i) => i.kind === 'llm_usage' && i.status !== 'not_connected')) {
    const provider = providerOf(inst.config)
    if (!provider) continue
    const snap = llmSnaps.find((s) => s.connector_instance_id === inst.id && s.ok)
    const usd = snap ? llmSpend(snap, projectId).usd : null
    uses.push({ provider, via: 'connector', spendUsd30d: usd })
    if (usd != null) spendRows.push({ vendor: PROVIDER_VENDOR[provider], usd })
  }
  for (const k of byok) {
    if (k.provider_slug === 'openai' || k.provider_slug === 'anthropic') uses.push({ provider: k.provider_slug, via: 'byok', spendUsd30d: null })
  }

  let spendDownKeys: SpendDownRadarKey[] = []
  let spendDownError: string | null = null
  if (!errors.byok) {
    try {
      spendDownKeys = await loadSpendDownRadarKeys(db, projectId, byokRows, now)
    } catch (err) {
      spendDownError = `Could not read spend-down: ${err instanceof Error ? err.message.slice(0, 200) : String(err).slice(0, 200)}`
    }
  }

  // ── evaluate ──
  const evaluated: Record<OperatorRule, () => DetectorResult> = {
    dead_app_live_spend: () => evaluateDeadApp({
      lastSdkHeartbeat,
      lastReport: (reportRes.data as { created_at?: string } | null)?.created_at ?? null,
      lastPageView: (eventRes.data as { ts?: string } | null)?.ts ?? null,
      providerSpendUsd30d: providerSpend,
      providerSpendVendor,
      liveFunctions,
      // A revoked (auth_failed) or quarantined key cannot spend. Only the
      // app's own keys: a shared key (ADR 0023) serves the other apps too,
      // and this rule's fix is to revoke the key.
      liveProviderKeys: byok.filter((k) => (k as { project_id?: string | null }).project_id && isUsableByokKey(k)).length,
    }, now),
    provider_key_invalid: () => evaluateProviderKeys(observations, now),
    store_credential_scope_missing: () => evaluateStoreScopes(storeStates, catalog, now),
    key_unused_90d: () => evaluateUnusedKeys(storedKeys, untracked, now),
    paid_feature_no_kill_switch: () => evaluateKillSwitches({ manifestPresent: manifest != null && typeof manifest === 'object', paidFeatures: paidFeaturesFromManifest(manifest), spend: spendRows }),
    provider_limit_unset: () => evaluateProviderLimits(uses, providerLimitsFromManifest(manifest)),
    spend_down_idle: () => spendDownError
      ? { ruleId: 'spend_down_idle', state: 'error', reason: spendDownError, findings: [] }
      : evaluateSpendDownIdle(spendDownKeys, now),
  }
  return OPERATOR_RULES.map((ruleId) => {
    const failed = NEEDS[ruleId].map((k) => errors[k]).find(Boolean)
    return failed ? { ruleId, state: 'error' as const, reason: failed, findings: [] } : evaluated[ruleId]()
  })
}
