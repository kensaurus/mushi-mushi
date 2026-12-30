// SPDX-License-Identifier: MIT
/**
 * `--sync`: mirror a run to the Mushi console while it runs (Plan 021
 * Phase 2). After each state change (debounced) the run snapshot is PUT to
 * the api: phase, the screen and attempt the agent is on, every screen and
 * attempt. Screenshots go up through signed upload URLs as soon as they
 * exist (baseline, then each attempt, mobile and desktop), each one once:
 * `sync.json` in the run dir remembers them, so a resume or an opened PR
 * neither uploads them again nor takes them off the console.
 * A failed sync never stops the loop; the next state change retries, and
 * the final sync is awaited and tried again. A picture that cannot be
 * uploaded never holds back the run's state or the other pictures.
 *
 * Agent output stays on this machine: the console gets the files each
 * attempt read and edited (syncableStep), never the agent's words, the
 * commands it ran, or console text.
 *
 * Credentials come from MUSHI_API_KEY / MUSHI_PROJECT_ID / MUSHI_API_ENDPOINT
 * (`mushi ux` passes the CLI's saved login). The coding agent never sees
 * them: its environment drops every MUSHI_* variable (proc.ts).
 */

import type { EventEmitter } from 'node:events'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { cropTop } from './image.js'
import { trimTrailingSlashes } from './routes.js'
import type { LoopEvent } from './loop.js'
import { loadState, withoutAgentWords, type RunState, type ShotRef, type SurfaceState } from './state.js'
import type { ProbeResult } from './types.js'

/**
 * Headers for a screenshot PUT to a signed upload URL. Storage keeps the
 * Cache-Control it is sent (else `no-cache`), and a screenshot never changes
 * under its URL, so a browser that opens it again reads it from its cache.
 */
export const SCREENSHOT_PUT_HEADERS = { 'Content-Type': 'image/png', 'Cache-Control': 'max-age=31536000' } as const

const CLOUD_API_ENDPOINT = 'https://dxptnwrhwsqckaftyymj.supabase.co/functions/v1/api'
const HOSTED_CONSOLE_URL = 'https://mushi.kensaur.us'

/** The Mushi console a mirrored run is reviewed and merged in: MUSHI_CONSOLE_URL, else the hosted console. */
export function consoleBaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  return trimTrailingSlashes(env.MUSHI_CONSOLE_URL?.trim() || HOSTED_CONSOLE_URL)
}
const VIEWPORT_NAMES = ['desktop', 'mobile'] as const
/** Screenshots per upload request (the api caps one request at 60 names). */
const UPLOAD_BATCH = 40
/** Pictures on their way at once. */
const UPLOADS_AT_ONCE = 4
/** This many failed pictures in one go: storage is away, so leave the rest for the next sync. */
const MAX_FAILED_UPLOADS = 5
/** While many pictures go up, the run's state is sent at least this often, so it does not look dead. */
const STATE_EVERY_MS = 20_000
/** Waits before the last sync is tried again. */
const FINISH_RETRY_MS = [1_000, 4_000]
/** What the api takes in one snapshot; more would refuse the whole run. */
const MAX_SCREENS = 300
const MAX_ATTEMPTS = 20

export interface SyncConfig {
  apiKey: string
  projectId: string
  endpoint: string
  /** 'cloud' when the run executes on the host's CI rather than a laptop. */
  mode: 'local' | 'cloud'
}

export function syncConfigFromEnv(env: NodeJS.ProcessEnv = process.env): SyncConfig | null {
  const apiKey = env.MUSHI_API_KEY?.trim()
  const projectId = env.MUSHI_PROJECT_ID?.trim()
  if (!apiKey || !projectId) return null
  return {
    apiKey,
    projectId,
    endpoint: trimTrailingSlashes(env.MUSHI_API_ENDPOINT?.trim() || CLOUD_API_ENDPOINT),
    mode: env.GITHUB_ACTIONS === 'true' ? 'cloud' : 'local',
  }
}

const PROJECT_LINE_RE = /^\s*(?:NEXT_PUBLIC_|VITE_|EXPO_PUBLIC_|PUBLIC_)?MUSHI_PROJECT_ID\s*=\s*["']?([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})["']?\s*$/im

/**
 * The Mushi project this repo's app reports to, from the public SDK variable
 * in its env files (NEXT_PUBLIC_MUSHI_PROJECT_ID and friends). Only that one
 * line is read; nothing else in the file is kept.
 * @internal Exported for tests only.
 */
export function repoProjectId(repoRoot: string): string | null {
  for (const name of ['.env.local', '.env.development.local', '.env.development', '.env']) {
    const file = join(repoRoot, name)
    if (!existsSync(file)) continue
    const m = readFileSync(file, 'utf8').match(PROJECT_LINE_RE)
    if (m) return m[1]
  }
  return null
}

/** Null when syncing to `cfg.projectId` is right for this repo, else why not. */
export function syncProjectMismatch(cfg: SyncConfig, repoRoot: string): string | null {
  const repoProject = repoProjectId(repoRoot)
  if (!repoProject || repoProject === cfg.projectId) return null
  return `This repo's app reports to Mushi project ${repoProject}, but your login is for ${cfg.projectId}. Run \`mushi login\` and pick this app's project (or set MUSHI_PROJECT_ID), so the run lands on the right project.`
}

/**
 * One screen's problems, phone and desktop together: the score is the worse of
 * the two, so a problem only the phone has must be in the list as well.
 */
function probeSummary(shots: Partial<Record<string, ShotRef>> | undefined) {
  const all: ProbeResult[] = Object.values(shots ?? {}).flatMap((r) => (r?.probes ? [r.probes] : []))
  if (all.length === 0) return null
  const axe = new Map<string, { id: string; impact: string | null; help: string; count: number }>()
  for (const v of all.flatMap((p) => p.axe)) {
    const seen = axe.get(v.id)
    if (!seen || v.count > seen.count) axe.set(v.id, { id: v.id.slice(0, 80), impact: v.impact, help: v.help.slice(0, 300), count: v.count })
  }
  const most = (of: (p: ProbeResult) => number) => Math.max(...all.map(of))
  const layout = most((p) => p.layout?.length ?? 0)
  return {
    axe: [...axe.values()].slice(0, 60),
    overflowX: all.some((p) => p.overflowX),
    smallTargets: most((p) => p.smallTargets),
    consoleErrors: most((p) => p.consoleErrors.length),
    cls: most((p) => p.cls),
    ...(layout > 0 ? { layout } : {}),
  }
}

/**
 * Pure: the part of an agent step that may leave the machine. Agent output
 * stays local (it can quote file contents, commands and their output), so
 * the console gets only which files were read or edited; a command or a
 * search is counted, never shown. Anything else, raw lines included, is
 * dropped.
 * @internal Exported for tests only.
 */
export function syncableStep(line: string): string | null {
  if (/^\[(read|edit)\] \S/.test(line)) return line.slice(0, 300)
  if (line.startsWith('[run] ')) return '[run] a command'
  if (line.startsWith('[find] ')) return '[find] a search'
  if (line === '[done] Finished') return line
  return null
}

function syncableSteps(log: string | undefined): string | null {
  const kept = (log ?? '').split('\n').map(syncableStep).filter((l): l is string => l !== null)
  return kept.length ? kept.join('\n').slice(-2000) : null
}

/** The worse of the phone and desktop scores: a change is judged on both, so one number must not hide the other. */
function worstPenalty(shots: Partial<Record<string, { penalty: number }>>): number | null {
  const scores = Object.values(shots).flatMap((r) => (r && typeof r.penalty === 'number' ? [r.penalty] : []))
  return scores.length ? Math.max(...scores) : null
}

/** The run's state in the console's words. A run that was killed midway ended without a last word: stopped, not done. */
function runStatus(state: RunState, finished: boolean): 'running' | 'done' | 'failed' | 'stopped' {
  if (state.stopped) return 'stopped'
  if (state.phase === 'failed' || state.phase === 'done') return state.phase
  if (!finished) return 'running'
  return state.phase ? 'stopped' : 'done'
}

/** Text the database can store: no NUL, and no half of an emoji where a text was cut. */
function storable(_key: string, value: unknown): unknown {
  return typeof value === 'string' ? value.replaceAll('\u0000', '').replace(/\p{Cs}/gu, '') : value
}

function lastKept(s: SurfaceState) {
  return [...s.iterations].reverse().find((i) => i.outcome === 'accepted') ?? null
}

/** The attempts the console can hold. */
const attemptsOf = (s: SurfaceState) => s.iterations.filter((it) => it.n <= MAX_ATTEMPTS)

/** One screenshot to mirror: its upload name and its file in the run dir. */
interface WantedShot {
  /** `<surface>/<slot>.png`, e.g. `home-1a2b3c/iter2-after-mobile.png`. */
  name: string
  /** PNG path relative to the run dir. */
  rel: string
}

/** Pure: every screenshot the console should have for this state. */
function wantedShots(state: RunState): WantedShot[] {
  const out: WantedShot[] = []
  for (const s of state.surfaces.slice(0, MAX_SCREENS)) {
    const key = s.surface.key
    for (const vp of VIEWPORT_NAMES) {
      const before = s.baseline[vp]?.png
      if (before) out.push({ name: `${key}/before-${vp}.png`, rel: before })
      for (const it of attemptsOf(s)) {
        if (it.after[vp]?.png) out.push({ name: `${key}/iter${it.n}-after-${vp}.png`, rel: it.after[vp].png })
        if (it.diffPng[vp]) out.push({ name: `${key}/iter${it.n}-diff-${vp}.png`, rel: it.diffPng[vp] })
      }
    }
  }
  return out
}

/** Pure, for tests: the PUT body for one run state. `uploaded` maps upload name → the file it came from. */
export function toSnapshot(state: RunState, finished: boolean, uploaded: ReadonlyMap<string, string>, mode: SyncConfig['mode'] = 'local') {
  const have = (name: string) => (uploaded.has(name) ? name : null)
  const status = runStatus(state, finished)
  return {
    mode,
    status,
    agent: state.agent,
    model: state.model,
    judge_model: state.judgeModel ?? null,
    ...(state.judgeUsage ? { judge_usage: state.judgeUsage } : {}),
    skill: state.skill?.name?.slice(0, 120) ?? null,
    base_ref: state.baseRef?.slice(0, 200) ?? null,
    phase: state.phase ?? null,
    phase_detail: state.phaseDetail ? withoutAgentWords(state.phaseDetail).slice(0, 300) : null,
    current_surface: state.current?.surface ?? null,
    current_attempt: state.current?.attempt ?? null,
    current_progress: state.current
      ? {
          steps: state.current.steps ?? 0,
          last_step: state.current.lastStep ? syncableStep(state.current.lastStep) : null,
          files: (state.current.files ?? []).slice(0, 20).map((f) => f.slice(0, 300)),
          started_at: state.current.startedAt,
          timeout_ms: state.current.timeoutMs ?? null,
        }
      : null,
    error: state.error ? withoutAgentWords(state.error).slice(0, 1000) : null,
    branch: state.branch,
    base_sha: state.baseSha,
    cli_version: null,
    ...(state.pr ? { pr: { url: state.pr.url, number: state.pr.number } } : {}),
    started_at: state.createdAt,
    finished_at: status === 'running' ? null : state.finishedAt || state.updatedAt || new Date().toISOString(),
    surfaces: state.surfaces.slice(0, MAX_SCREENS).map((s) => {
      const kept = lastKept(s)
      const key = s.surface.key
      const shots: Record<string, string> = {}
      for (const vp of VIEWPORT_NAMES) {
        const before = have(`${key}/before-${vp}.png`)
        if (before) shots[`before-${vp}`] = before
        // The kept version is the kept attempt's own picture: uploaded once, and never changed under its name.
        for (const kind of kept ? ['after', 'diff'] : []) {
          const name = have(`${key}/iter${kept!.n}-${kind}-${vp}.png`)
          if (name) shots[`${kind}-${vp}`] = name
        }
      }
      return {
        surface_key: key,
        kind: s.surface.kind,
        path: s.surface.path.slice(0, 500),
        label: s.surface.label.slice(0, 300),
        status: s.status,
        note: s.note ? withoutAgentWords(s.note).slice(0, 1000) : null,
        // Small-steps mode: the plan as a checklist (the step texts are the agent's own plan, file names included).
        plan: s.plan?.steps.length
          ? s.plan.steps.slice(0, 8).map((p) => ({ text: p.text.slice(0, 300), status: p.status, attempt: p.attempt ?? null }))
          : null,
        penalty_before: worstPenalty(s.baseline),
        penalty_after: kept ? worstPenalty(kept.after) : null,
        probe_before: probeSummary(s.baseline),
        probe_after: probeSummary(kept?.after),
        judge: s.judge?.length
          ? s.judge.map((j) => ({
              viewport: j.viewport,
              model: j.model,
              preferred: j.preferred,
              confidence: j.confidence,
              summary: j.summary.slice(0, 2000),
              better: j.better.slice(0, 20).map((c) => ({ what: c.what.slice(0, 500), why: c.why.slice(0, 500) })),
              worse: j.worse.slice(0, 20).map((c) => ({ what: c.what.slice(0, 500), why: c.why.slice(0, 500) })),
              ...(j.error ? { error: withoutAgentWords(j.error).slice(0, 500) } : {}),
            }))
          : null,
        thumbs: { before: shots['before-desktop'] ?? null, after: shots['after-desktop'] ?? null, diff: shots['diff-desktop'] ?? null },
        shots,
        iterations: attemptsOf(s).map((it) => {
          const itShots: Record<string, string> = {}
          for (const vp of VIEWPORT_NAMES) {
            for (const kind of ['after', 'diff']) {
              const name = have(`${key}/iter${it.n}-${kind}-${vp}.png`)
              if (name) itShots[`${kind}-${vp}`] = name
            }
          }
          return {
            n: it.n,
            agent: it.agent,
            model: it.model,
            duration_ms: it.durationMs,
            outcome: it.outcome,
            reason: withoutAgentWords(it.reason).slice(0, 1000),
            commit_sha: it.commitSha,
            pixel_diff: it.pixelDiff,
            penalty_after: worstPenalty(it.after),
            steps: syncableSteps(it.logTail),
            step: it.step?.slice(0, 300) ?? null,
            shots: itShots,
          }
        }),
      }
    }),
  }
}

export interface SyncHandle {
  /** Final sync; resolves with an error message when it did not land. */
  finish(): Promise<string | null>
}

/** Trying again cannot change it: not the network, but the key or a file that is gone. */
class FinalError extends Error {}
/** The console does not take this key, so the rest of the run is not sent either. */
class KeyRefusedError extends FinalError {}

/** What the console already has of this run, kept in the run dir for the next process. */
interface SyncLedger {
  endpoint: string
  projectId: string
  /** The console's own id of the run: another one means its pictures are gone. */
  row: string | null
  /** Upload name → the run-dir file uploaded under it. */
  uploaded: Record<string, string>
}

function readLedger(dir: string, cfg: SyncConfig): SyncLedger {
  const fresh: SyncLedger = { endpoint: cfg.endpoint, projectId: cfg.projectId, row: null, uploaded: {} }
  try {
    const kept = JSON.parse(readFileSync(join(dir, 'sync.json'), 'utf8')) as Partial<SyncLedger>
    if (kept.endpoint !== cfg.endpoint || kept.projectId !== cfg.projectId || !kept.uploaded || typeof kept.uploaded !== 'object') return fresh
    return { ...fresh, row: kept.row ?? null, uploaded: kept.uploaded }
  } catch {
    return fresh // Not synced before, or not readable: upload again.
  }
}

export function startSync(
  dir: string,
  cfg: SyncConfig,
  events: EventEmitter,
  log: (m: string) => void,
  { retryDelaysMs = FINISH_RETRY_MS }: { retryDelaysMs?: readonly number[] } = {},
): SyncHandle {
  const ledger = readLedger(dir, cfg)
  /** Upload name → the run-dir file last uploaded under it. */
  const uploaded = new Map<string, string>(Object.entries(ledger.uploaded))
  /** Pictures that are not on this computer any more: asking for them again changes nothing. */
  const gone = new Set<string>()
  let timer: NodeJS.Timeout | null = null
  let running: Promise<void> = Promise.resolve()
  let lastError: Error | null = null
  let lastPut = 0
  let warned = false

  const headers = {
    Authorization: `Bearer ${cfg.apiKey}`,
    'X-Mushi-Api-Key': cfg.apiKey,
    'X-Mushi-Project': cfg.projectId,
    'Content-Type': 'application/json',
  }

  function saveLedger(): void {
    try {
      const tmp = join(dir, `sync.json.${process.pid}.tmp`)
      writeFileSync(tmp, JSON.stringify({ ...ledger, uploaded: Object.fromEntries(uploaded) }))
      renameSync(tmp, join(dir, 'sync.json'))
    } catch {
      // Without it the next process uploads the pictures again.
    }
  }

  async function api(method: string, path: string, body: unknown): Promise<unknown> {
    const res = await fetch(`${cfg.endpoint}/v1/admin/projects/${cfg.projectId}/ux-runs/${path}`, {
      method,
      headers,
      body: JSON.stringify(body, storable),
      signal: AbortSignal.timeout(30_000),
    })
    const json = (await res.json().catch(() => null)) as { ok?: boolean; data?: unknown; error?: { code?: string; message?: string } } | null
    if (json?.error?.code === 'INSUFFICIENT_SCOPE') {
      // An SDK ingest key (report:write only) cannot sync; a browser login mints mcp:write.
      throw new KeyRefusedError('this Mushi key cannot write to the console. Run `mushi login` (browser sign-in) for a key that can, then retry')
    }
    if (json?.error?.code === 'INVALID_API_KEY') {
      throw new KeyRefusedError('your Mushi key has expired or was revoked. Run `mushi login` for a new one, then retry')
    }
    if (!res.ok || !json?.ok) {
      const message = json?.error?.message ?? `HTTP ${res.status}`
      throw res.status === 401 || res.status === 403 ? new KeyRefusedError(message) : new Error(message)
    }
    return json.data
  }

  async function putState(state: RunState, finished: boolean): Promise<void> {
    const data = (await api('PUT', state.runId, toSnapshot(state, finished, uploaded, cfg.mode))) as { id?: string } | null
    lastPut = Date.now()
    if (!data?.id || data.id === ledger.row) return
    // The console made a new row for this run: the pictures of the old one went with it.
    if (ledger.row) uploaded.clear()
    ledger.row = data.id
    saveLedger()
  }

  /** Upload what the console does not have yet: whether something arrived, and why something is still missing. */
  async function uploadShots(state: RunState, finished: boolean): Promise<{ arrived: boolean; problem: Error | null }> {
    const missing = () => wantedShots(state).filter((w) => uploaded.get(w.name) !== w.rel)
    const todo = missing().filter((w) => !gone.has(w.name))
    let arrived = false
    let failed = 0
    let reason = ''
    const upload = async (want: WantedShot, signedUrl: string) => {
      let png: Buffer
      try {
        png = cropTop(readFileSync(join(dir, want.rel)), 2400)
      } catch {
        gone.add(want.name)
        return
      }
      try {
        const put = await fetch(signedUrl, {
          method: 'PUT',
          headers: { ...SCREENSHOT_PUT_HEADERS, 'x-upsert': 'true' },
          body: new Uint8Array(png),
          signal: AbortSignal.timeout(60_000),
        })
        if (!put.ok) throw new Error(`HTTP ${put.status}`)
        uploaded.set(want.name, want.rel)
        arrived = true
      } catch (err) {
        failed++
        reason = (err as Error).message
      }
    }
    try {
      for (let i = 0; i < todo.length && failed < MAX_FAILED_UPLOADS; i += UPLOAD_BATCH) {
        const batch = todo.slice(i, i + UPLOAD_BATCH)
        const data = (await api('POST', `${state.runId}/uploads`, { names: batch.map((w) => w.name) })) as {
          uploads: Array<{ name: string; signedUrl: string }>
        }
        const queue = data.uploads.flatMap((u) => {
          const want = batch.find((w) => w.name === u.name)
          return want ? [{ want, signedUrl: u.signedUrl }] : []
        })
        await Promise.all(
          Array.from({ length: UPLOADS_AT_ONCE }, async () => {
            for (let next = queue.shift(); next && failed < MAX_FAILED_UPLOADS; next = queue.shift()) await upload(next.want, next.signedUrl)
          }),
        )
        // Many pictures take minutes: keep the run's own state fresh meanwhile.
        if (i + UPLOAD_BATCH < todo.length && Date.now() - lastPut > STATE_EVERY_MS) await putState(loadState(dir) ?? state, finished)
      }
    } catch (err) {
      if (err instanceof KeyRefusedError) throw err
      failed ||= 1
      reason = (err as Error).message
    } finally {
      if (arrived) saveLedger()
    }
    const n = missing().length
    if (n === 0) return { arrived, problem: null }
    const lead = `the run is in the console, but ${n} ${n === 1 ? 'picture is' : 'pictures are'} not`
    return { arrived, problem: failed ? new Error(`${lead} (${reason})`) : new FinalError(`${lead}: the files are not on this computer any more`) }
  }

  /** For the studio's page: the terminal's lines are not on it. Never 'state' or 'phase', which would sync again. */
  const tell = (problem: string | null) => events.emit('event', { type: 'sync', problem } satisfies LoopEvent)

  async function syncOnce(finished: boolean): Promise<void> {
    try {
      const state = loadState(dir)
      if (!state) return
      await putState(state, finished)
      const { arrived, problem } = await uploadShots(state, finished)
      if (arrived) await putState(loadState(dir) ?? state, finished)
      if (problem) throw problem
      lastError = null
      if (warned) {
        log('Console sync works again.')
        tell(null)
      }
      warned = false
    } catch (err) {
      if (lastError?.message !== (err as Error).message) tell((err as Error).message)
      lastError = err as Error
      if (!warned) {
        if (err instanceof KeyRefusedError) log(`Console sync stopped: ${lastError.message}. The run itself goes on.`)
        else log(`Console sync ${err instanceof FinalError ? 'is not complete' : 'failed (will retry)'}: ${lastError.message}`)
        warned = true
      }
    }
  }

  const schedule = () => {
    if (timer || lastError instanceof KeyRefusedError) return
    timer = setTimeout(() => {
      timer = null
      running = running.then(() => syncOnce(false))
    }, 1500)
  }
  events.on('event', (e: LoopEvent) => {
    if (e.type === 'state' || e.type === 'phase') schedule()
  })

  return {
    async finish() {
      if (timer) clearTimeout(timer)
      timer = null
      await running
      await syncOnce(true)
      for (const ms of retryDelaysMs) {
        if (!lastError || lastError instanceof FinalError) break
        await new Promise((r) => setTimeout(r, ms))
        await syncOnce(true)
      }
      return lastError?.message ?? null
    },
  }
}
