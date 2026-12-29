// ============================================================
// security-check — the security check for Supabase apps (ADR 0095).
//
// Trigger: POST {"projectId": "<uuid>", "trigger": "manual|mcp|fix_merged|verify_fix"}
//          or {"projectId", "trigger": "fix_live", "reportId": "<uuid>"} from fix-verifier when a
//          security fix is first seen live: a re-test of that one report that only updates it
//          (still open, or closed as proven) and never files one (run.ts SecurityRetestScope),
//          from an internal caller (the console's "Scan now", MCP
//          run_security_check / verify_fix, a merged security fix), and
//          pg_cron daily at 05:40 UTC (migration 20261202250000) with no
//          projectId: the apps whose merged security fixes wait for proof.
// Auth:    requireServiceRoleAuth (internal only).
//
// Each run reads the connected Supabase project's catalog through the hosted
// MCP (read_only=true, the app's own token) and runs read-only live tests on
// https://<ref>.supabase.co. Nothing is written to the customer's project.
// Outbound hosts: mcp.supabase.com, <ref>.supabase.co, the app's own
// deploy-target site (publicFetch, SSRF-guarded), and api.github.com for the
// SQL migrations of the app's connected repo (its own GitHub App token, read only).
//
// Also (ADR 0107) kind "ai_probe_verify" (who owns the endpoint's host: DNS
// over HTTPS, the /.well-known file) and kind "ai_probe" (the endpoint
// probes, sent only to a host the app proved and a person agreed to).
// ============================================================

import { getServiceClient } from '../_shared/db.ts'
import { log } from '../_shared/logger.ts'
import { withSentry } from '../_shared/sentry.ts'
import { requireServiceRoleAuth } from '../_shared/auth.ts'
import { resolveSupabasePat } from '../_shared/supabase-mcp-client.ts'
import { dereferenceMaybeVault } from '../_shared/settings-secrets.ts'
import { publicFetch } from '../_shared/safe-fetch.ts'
import { readRepoMigrations } from '../_shared/security-check/drift-repo.ts'
import { dbSecurityLease, liveSecurityMcp, pickPublicKey, runSecurityCheck, SECURITY_CHECK_SOURCE, type SecurityCheckDeps, type SecurityCheckTriggerAll } from '../_shared/security-check/run.ts'
import { getDefaultHead, listTree, readBlobsGraphql, readBlobText, resolveRecipeRepo, resolveRecipeRepos } from '../_shared/recipe-github.ts'
import { runGithubAiScan, type GithubScanDeps } from '../_shared/ai-scan/github.ts'
import { fileListedFinding, recordPush } from '../_shared/ai-scan/record.ts'
import type { AiPushBody } from '../_shared/ai-scan/settings.ts'
import { dueProbeResumes, qaShowCode, runProbes, verifyProbeTarget, PROBE_TIMEOUT_MS, type ProbeRunDeps, type ProbeTrigger } from '../_shared/ai-scan/probe-run.ts'
import { invokeProbes } from '../_shared/ai-scan/invoke.ts'
import { lookupTxt } from '../_shared/sso-domains.ts'
import { signIn } from '../_shared/security-check/probe.ts'
import { newestSignInMail, qaMailDomain } from '../_shared/ai-scan/qa-mail.ts'

declare const Deno: {
  serve(handler: (req: Request) => Response | Promise<Response>): void
  env: { get(name: string): string | undefined }
}

const slog = log.child('security-check')
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const TRIGGERS: readonly SecurityCheckTriggerAll[] = ['manual', 'mcp', 'fix_merged', 'verify_fix']
const MAX_CRON_PROJECTS = 20
const START_BUDGET_MS = 120_000

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

const deps: SecurityCheckDeps = {
  now: () => new Date(),
  lease: dbSecurityLease,
  resolvePat: (db, projectId) => resolveSupabasePat(db as never, projectId),
  mcpFor: liveSecurityMcp((u, init) => fetch(u, init)),
  readSecret: (db, ref) => dereferenceMaybeVault(db as never, ref),
  probeFetch: (u, init) => fetch(u, init),
  fetchText: async (url) => {
    const r = await publicFetch(url, { maxBytes: 5 * 1024 * 1024, accept: 'text/html,application/javascript,*/*' })
    return { status: r.status, text: r.text }
  },
  repoMigrations: (db, projectId) =>
    readRepoMigrations(db, projectId, { resolveRepos: resolveRecipeRepos, getDefaultHead, listTree, readBlobs: readBlobsGraphql, readBlobText }),
}

// The AI and agents scan of the app's GitHub repo (ADR 0101): same function, same internal caller.
const aiDeps: GithubScanDeps = {
  now: () => new Date(),
  resolveRepo: (db, projectId) => resolveRecipeRepo(db as never, projectId),
  getDefaultHead,
  listTree,
  readBlobs: readBlobsGraphql,
}
const AI_TRIGGERS = ['manual', 'mcp', 'fix_merged'] as const

// Endpoint probes (ADR 0107): every request through publicFetch (SSRF-checked, no redirect on a POST).
const probeDeps: ProbeRunDeps = {
  now: () => new Date(),
  post: async (url, body, authorization, headers) => {
    try {
      const r = await publicFetch(url, { jsonPost: { body, headers, ...(authorization ? { authorization } : {}) }, timeoutMs: PROBE_TIMEOUT_MS, maxBytes: 256 * 1024, accept: 'application/json, text/plain;q=0.9, */*;q=0.5' })
      return { status: r.status, text: r.text }
    } catch (e) {
      return { error: e instanceof Error ? e.message.slice(0, 160) : 'no answer' }
    }
  },
  fetchText: async (url) => {
    try {
      const r = await publicFetch(url, { maxBytes: 4096, accept: 'text/plain' })
      return { status: r.status, text: r.text, finalUrl: r.finalUrl }
    } catch {
      return null
    }
  },
  lookupTxt: (name) => lookupTxt(name),
  resolvePat: (db, projectId) => resolveSupabasePat(db as never, projectId),
  tokenReadsProject: async (ref, token) => {
    // The same read-only query that checks a Supabase token when it is saved (byok-validation.ts).
    const r = await fetch(`https://api.supabase.com/v1/projects/${encodeURIComponent(ref)}/database/query/read-only`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: 'select 1' }),
      signal: AbortSignal.timeout(8_000),
    })
    await r.body?.cancel()
    return r.ok
  },
  readSecret: (db, ref) => dereferenceMaybeVault(db as never, ref),
  // The same read-only Supabase MCP call the Supabase check uses to find the publishable key.
  readPublicKey: async (ref, token) => {
    const r = await liveSecurityMcp((u, init) => fetch(u, init))(ref, token).tool('get_publishable_keys', {})
    return r.error ? null : pickPublicKey(r.text)
  },
  // supabase-js signInAnonymously: POST /auth/v1/signup with no email. Works only when the app turned anonymous sign-ins on.
  signInAnonymously: async (ref, publicKey) => {
    try {
      const r = await fetch(`https://${encodeURIComponent(ref)}.supabase.co/auth/v1/signup`, {
        method: 'POST',
        headers: { apikey: publicKey, 'Content-Type': 'application/json' },
        body: JSON.stringify({ data: {} }),
        signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
      })
      const j = (await r.json().catch(() => null)) as { access_token?: unknown; msg?: unknown; message?: unknown; error_description?: unknown } | null
      if (r.ok && typeof j?.access_token === 'string') return { token: j.access_token }
      const why = [j?.msg, j?.message, j?.error_description].find((m) => typeof m === 'string') as string | undefined
      return { error: `sign-up answered HTTP ${r.status}${why ? ` (${why.slice(0, 120)})` : ''}` }
    } catch (e) {
      return { error: `the guest sign-in request failed (${e instanceof Error ? e.message.slice(0, 80) : 'no answer'})` }
    }
  },
  signIn: async (ref, publicKey, email, password) => {
    const s = await signIn({ ref, publicKey }, { email, password }, (u, init) => fetch(u, init))
    return typeof s === 'string' ? { error: s } : { token: s.token }
  },
  // ADR 0114: Mushi's QA mailbox, read through Resend's receiving API with Mushi's own key.
  qaMail: {
    domain: qaMailKey() ? qaMailDomain(Deno.env.get('MUSHI_QA_MAIL_DOMAIN')) : null,
    requestCode: (ref, publicKey, email) => gotrue(ref, publicKey, 'otp', { email, create_user: true }).then((r) => ('error' in r ? r : { ok: true as const })),
    newest: (address, sinceIso) => newestSignInMail((u, init) => fetch(u, init), qaMailKey(), address, sinceIso),
    verify: async (ref, publicKey, email, secret) => {
      const r = await gotrue(ref, publicKey, 'verify', 'code' in secret ? { type: 'email', email, token: secret.code } : { type: 'magiclink', token_hash: secret.tokenHash })
      if ('error' in r) return r
      const token = (r.body as { access_token?: unknown } | null)?.access_token
      return typeof token === 'string' ? { token } : { error: 'the answer held no session' }
    },
  },
}

/** The Resend key that reads the QA mailbox: its own key when set, else the sending key (ADR 0114). */
function qaMailKey(): string {
  return Deno.env.get('RESEND_RECEIVING_API_KEY')?.trim() || Deno.env.get('RESEND_API_KEY')?.trim() || ''
}

/** One call to the app's own Supabase Auth with its publishable key (ADR 0114). */
async function gotrue(ref: string, publicKey: string, path: 'otp' | 'verify', body: Record<string, unknown>): Promise<{ body: unknown } | { error: string }> {
  try {
    const r = await fetch(`https://${encodeURIComponent(ref)}.supabase.co/auth/v1/${path}`, {
      method: 'POST',
      headers: { apikey: publicKey, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    })
    const j = (await r.json().catch(() => null)) as { msg?: unknown; message?: unknown; error_description?: unknown } | null
    if (r.ok) return { body: j }
    const why = [j?.msg, j?.message, j?.error_description].find((m) => typeof m === 'string') as string | undefined
    return { error: `HTTP ${r.status}${why ? ` (${why.slice(0, 120)})` : ''}` }
  } catch (e) {
    return { error: `the request failed (${e instanceof Error ? e.message.slice(0, 80) : 'no answer'})` }
  }
}

async function aiProbe(db: ReturnType<typeof getServiceClient>, body: { projectId?: unknown; trigger?: unknown; kind?: unknown }): Promise<Response> {
  if (typeof body.projectId !== 'string' || !UUID_RE.test(body.projectId)) return json({ ok: false, error: 'projectId must be a uuid' }, 400)
  try {
    if (body.kind === 'ai_probe_verify') return json({ ok: true, data: await verifyProbeTarget(db, body.projectId, probeDeps) })
    if (body.kind === 'ai_probe_qa_code') return json({ ok: true, data: await qaShowCode(db, body.projectId, probeDeps) })
    const trigger = (['manual', 'mcp', 'fix_merged', 'resume'] as const).find((t) => t === body.trigger) ?? 'manual'
    const out = await runProbes(db, body.projectId, trigger as ProbeTrigger, probeDeps)
    return json({ ok: true, data: out.status === 'done' ? { status: 'done', runId: out.summary.runId, sentence: out.summary.sentence } : out })
  } catch (err) {
    const message = String((err as Error)?.message ?? err).slice(0, 300)
    slog.error('ai probe failed', { projectId: body.projectId, err: message })
    return json({ ok: false, error: /does not exist|schema cache/i.test(message) ? 'NOT_SET_UP' : 'The probes could not run.' }, 500)
  }
}

async function aiScan(db: ReturnType<typeof getServiceClient>, body: { projectId?: unknown; trigger?: unknown; runId?: unknown }): Promise<Response> {
  if (typeof body.projectId !== 'string' || !UUID_RE.test(body.projectId)) return json({ ok: false, error: 'projectId must be a uuid' }, 400)
  const trigger = AI_TRIGGERS.find((t) => t === body.trigger) ?? 'manual'
  const runId = typeof body.runId === 'string' && UUID_RE.test(body.runId) ? body.runId : null
  try {
    const out = await runGithubAiScan(db, body.projectId, trigger, aiDeps, runId)
    if (out.status === 'not_connected') {
      if (runId) await db.from('ai_scan_runs').update({ status: 'not_connected', finished_at: new Date().toISOString(), error: out.reason.slice(0, 400) }).eq('id', runId)
      return json({ ok: true, data: { status: 'not_connected', reason: out.reason } })
    }
    return json({ ok: true, data: { status: 'done', runId: out.summary.runId, findings: out.summary.findings.length, filed: out.summary.filed, closed: out.summary.closed.length } })
  } catch (err) {
    const message = String((err as Error)?.message ?? err).slice(0, 400)
    slog.error('ai scan failed', { projectId: body.projectId, err: message })
    if (runId) await db.from('ai_scan_runs').update({ status: 'error', finished_at: new Date().toISOString(), error: message }).eq('id', runId)
    return json({ ok: false, error: 'The scan failed.' }, 500)
  }
}

async function handler(req: Request): Promise<Response> {
  const authResp = requireServiceRoleAuth(req)
  if (authResp) return authResp
  const db = getServiceClient()
  const body = req.method === 'POST' ? ((await req.json().catch(() => ({}))) as { projectId?: unknown; trigger?: unknown; kind?: unknown; runId?: unknown; push?: unknown; reportId?: unknown }) : {}
  if (body.kind === 'ai_scan') return aiScan(db, body)
  if (body.kind === 'ai_probe' || body.kind === 'ai_probe_verify' || body.kind === 'ai_probe_qa_code') return aiProbe(db, body)
  if (body.kind === 'ai_scan_file') {
    // A person filed a "Worth a look" item to fix it (ADR 0101); the api-more route checked access.
    const pid = (body as { projectId?: unknown }).projectId
    const key = (body as { key?: unknown }).key
    if (typeof pid !== 'string' || !UUID_RE.test(pid) || typeof key !== 'string' || key.length > 300) return json({ ok: false, error: 'projectId and key are required' }, 400)
    const out = await fileListedFinding(db, pid, key, new Date())
    return 'error' in out ? json({ ok: false, error: out.error }, 409) : json({ ok: true, data: out })
  }
  if (body.kind === 'ai_scan_push') {
    // A CLI push the api-loop route already authenticated and validated (ADR 0101).
    const pid = (body as { projectId?: unknown }).projectId
    if (typeof pid !== 'string' || !UUID_RE.test(pid)) return json({ ok: false, error: 'projectId must be a uuid' }, 400)
    try {
      const data = await recordPush(db, pid, (body as { push: AiPushBody }).push, { now: () => new Date() })
      return json({ ok: true, data })
    } catch (err) {
      const message = String((err as Error)?.message ?? err).slice(0, 300)
      slog.error('ai scan push failed', { projectId: pid, err: message })
      return json({ ok: false, error: /does not exist|schema cache/i.test(message) ? 'NOT_SET_UP' : 'The scan could not be stored.' }, 500)
    }
  }

  if (typeof body.projectId === 'string') {
    if (!UUID_RE.test(body.projectId)) return json({ ok: false, error: 'projectId must be a uuid' }, 400)
    if (body.trigger === 'fix_live') {
      if (typeof body.reportId !== 'string' || !UUID_RE.test(body.reportId)) return json({ ok: false, error: 'a fix_live re-test needs reportId (a uuid)' }, 400)
      const s = await runSecurityCheck(db, body.projectId, deps, 'fix_live', { reportId: body.reportId })
      return json({ ok: true, data: { status: s.status, runId: s.runId, closed: s.closed.length, mergedStillOpen: s.mergedStillOpen, sentence: s.sentence } })
    }
    const trigger = TRIGGERS.includes(body.trigger as SecurityCheckTriggerAll) ? (body.trigger as SecurityCheckTriggerAll) : 'manual'
    const summary = await runSecurityCheck(db, body.projectId, deps, trigger)
    return json({ ok: true, data: { status: summary.status, runId: summary.runId, findings: summary.findings.length, filed: summary.filed, closed: summary.closed.length } })
  }

  // Cron: apps with a merged security fix waiting for proof, oldest first.
  const { data, error } = await db
    .from('reports')
    .select('project_id, updated_at')
    .eq('source', SECURITY_CHECK_SOURCE)
    .eq('status', 'fixed')
    .order('updated_at', { ascending: true })
    .limit(500)
  if (error) return json({ ok: false, error: error.message }, 500)
  const ids = [...new Set(((data ?? []) as Array<{ project_id: string }>).map((r) => r.project_id))].slice(0, MAX_CRON_PROJECTS)
  const results: Array<Record<string, unknown>> = []
  const t0 = Date.now()
  for (const projectId of ids) {
    if (Date.now() - t0 > START_BUDGET_MS) break
    try {
      const s = await runSecurityCheck(db, projectId, deps, 'cron')
      results.push({ projectId, status: s.status, closed: s.closed.length, mergedStillOpen: s.mergedStillOpen })
    } catch (err) {
      slog.error('security check failed', { projectId, err: String((err as Error)?.message ?? err).slice(0, 300) })
      results.push({ projectId, status: 'error' })
    }
  }
  // Endpoint probes waiting for the endpoint's next day (ADR 0107): each goes as its own call,
  // so a round never eats the sweep's time.
  const resumed = await dueProbeResumes(db, new Date()).catch(() => [] as string[])
  for (const projectId of resumed) invokeProbes(projectId, 'resume')
  return json({ ok: true, data: { total: ids.length, checked: results.length, results, probesResumed: resumed.length } })
}

if (typeof Deno !== 'undefined') {
  Deno.serve(withSentry('security-check', handler))
}
