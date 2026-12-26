/**
 * FILE: examples/e2e-dogfood/tests/prod-guard.ts
 * PURPOSE: The e2e suite refuses to run against production unless a person allowed it AND the
 *          live backend says it is safe (determinism T1).
 *
 *   1. Every target host local (localhost, 127.0.0.1, ::1, compared by exact hostname): run.
 *   2. Otherwise refuse unless BOTH hold:
 *        - E2E_ALLOW_PROD=1 (in CI a repository variable only the operator sets);
 *        - the live edge GET /health answers dbMemory 'ok' and loadFreeze false.
 *      loadFreeze is the operator's platform load freeze (Health > Safety stops, with a
 *      reason), so an agent cannot lift it by setting an environment variable.
 *   3. /health unreachable, slow, not JSON, or a signal missing or null: refuse (fail closed).
 *
 *   playwright.config.ts awaits it at config load, so no test starts when it refuses.
 *   No imports: scripts/e2e-prod-guard.test.mjs runs it under plain Node.
 */

const TARGET_ENV_NAMES = ['SUPABASE_URL', 'VITE_SUPABASE_URL', 'MUSHI_API_URL', 'MUSHI_API_ENDPOINT', 'MUSHI_ADMIN_URL'] as const

const LOCAL_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]', '::1'])

type GuardEnv = Record<string, string | undefined>

interface GuardVerdict {
  run: boolean
  reason: string
}

/** True only for a URL whose hostname is exactly a loopback name. */
export function isLocalUrl(url: string): boolean {
  let host: string
  try {
    host = new URL(url).hostname.toLowerCase()
  } catch {
    return false
  }
  return LOCAL_HOSTNAMES.has(host)
}

function pick(name: string, env: GuardEnv, fallback: GuardEnv): string | undefined {
  const v = env[name] || fallback[name]
  return v && v.trim() ? v.trim() : undefined
}

/** The target variables that point somewhere other than this machine (an unparsable URL counts). */
export function remoteTargets(env: GuardEnv, fallback: GuardEnv = {}): string[] {
  return TARGET_ENV_NAMES.filter((name) => {
    const v = pick(name, env, fallback)
    return v !== undefined && !isLocalUrl(v)
  })
}

/** Where the live edge answers /health for this run's targets; null when nothing names it. */
export function healthUrl(env: GuardEnv, fallback: GuardEnv = {}): string | null {
  const api = pick('MUSHI_API_URL', env, fallback) ?? pick('MUSHI_API_ENDPOINT', env, fallback)
  if (api) return `${api.replace(/\/+$/, '')}/health`
  const supabase = pick('SUPABASE_URL', env, fallback) ?? pick('VITE_SUPABASE_URL', env, fallback)
  if (supabase) return `${supabase.replace(/\/+$/, '')}/functions/v1/api/health`
  return null
}

/** The verdict. Never throws: any failure to learn the backend's state is a refusal. */
export async function prodGuard(opts: {
  env: GuardEnv
  fallback?: GuardEnv
  fetchImpl?: typeof fetch
  timeoutMs?: number
}): Promise<GuardVerdict> {
  const fallback = opts.fallback ?? {}
  const remote = remoteTargets(opts.env, fallback)
  if (remote.length === 0) return { run: true, reason: 'every target is on this machine' }
  const where = remote.join(', ')
  if (opts.env.E2E_ALLOW_PROD !== '1') {
    return { run: false, reason: `not local: ${where}. A production run needs E2E_ALLOW_PROD=1 and a healthy, unfrozen backend.` }
  }
  const url = healthUrl(opts.env, fallback)
  if (!url) return { run: false, reason: `not local: ${where}, and no API URL to read /health from.` }
  let body: { dbMemory?: unknown; loadFreeze?: unknown }
  try {
    const res = await (opts.fetchImpl ?? fetch)(url, { signal: AbortSignal.timeout(opts.timeoutMs ?? 10_000) })
    if (!res.ok) return { run: false, reason: `/health answered HTTP ${res.status}: refusing a production run.` }
    body = (await res.json()) as { dbMemory?: unknown; loadFreeze?: unknown }
  } catch {
    return { run: false, reason: '/health could not be read: refusing a production run.' }
  }
  if (body.loadFreeze !== false) {
    return {
      run: false,
      reason: body.loadFreeze === true
        ? 'The load freeze is on (Mushi Mushi health > Safety stops): no test suites against production.'
        : '/health does not say the load freeze is off: refusing a production run.',
    }
  }
  if (body.dbMemory !== 'ok') {
    return { run: false, reason: `Database memory is ${String(body.dbMemory ?? 'unknown')}, not ok: refusing a production run.` }
  }
  return { run: true, reason: `production run allowed (${where}): load freeze off, database memory ok` }
}

/** For playwright.config.ts: throws with the reason when the run is refused. */
export async function assertProdGuard(opts: Parameters<typeof prodGuard>[0]): Promise<void> {
  const verdict = await prodGuard(opts)
  if (!verdict.run) throw new Error(`[prod-guard] ${verdict.reason}`)
}
