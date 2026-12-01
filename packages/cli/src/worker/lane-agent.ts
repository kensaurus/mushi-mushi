/**
 * FILE: packages/cli/src/worker/lane-agent.ts
 * PURPOSE: The coding agent each lane runs (ADR 0080). The console can set a
 *          lane's agent (`work_lanes.agent`: cursor, claude, or null for the
 *          machine's own default); the heartbeat and the claim carry it.
 *
 *            - laneAgentFor: the agent a lane's run really uses. A lane that
 *              asks for an agent this machine cannot run (not installed,
 *              signed out, out of usage for now) runs on the machine's default
 *              instead, and says why, so no attempt is spent on an agent that
 *              cannot start.
 *            - createAgentWatch: the sign-in of the agents that are not the
 *              machine's default, checked in the background, and the Cursor
 *              account's model list (`cursor-agent models`), so the console
 *              offers the models the account really has.
 *
 *          Values only: nothing here comes from the server as a command or a
 *          path. The agent is one of LOCAL_AGENTS, parsed closed.
 */

import { stripVTControlCharacters } from 'node:util'
import type { AgentSignIn, LocalAgent } from '../commands/work-agents.js'
import { MODEL_RE } from './protocol.js'

/** Why a lane runs on the machine's default instead of the agent it asked for. */
export type AgentFallback = 'missing' | 'signed_out' | 'unavailable'

/**
 * @internal Exported for tests. The agent a lane's run uses: the one it asked
 * for when this machine can run it now, else the machine's default with why.
 * An unclear sign-in check (a timeout) does not count against the agent.
 */
export function laneAgentFor(
  want: LocalAgent | null | undefined,
  machine: LocalAgent,
  ready: (agent: LocalAgent) => AgentSignIn,
  downUntil: (agent: LocalAgent) => number,
  now: number,
): { agent: LocalAgent; fallback: AgentFallback | null } {
  if (!want || want === machine) return { agent: machine, fallback: null }
  const r = ready(want)
  if (r === 'missing') return { agent: machine, fallback: 'missing' }
  if (r === 'signed_out') return { agent: machine, fallback: 'signed_out' }
  if (downUntil(want) > now) return { agent: machine, fallback: 'unavailable' }
  return { agent: want, fallback: null }
}

/** The log line for a fallback, said once per lane and reason. */
export function fallbackLine(want: LocalAgent, machine: LocalAgent, why: AgentFallback): string {
  const label = (a: LocalAgent) => (a === 'cursor' ? 'Cursor' : 'Claude Code')
  const reason =
    why === 'missing'
      ? `${label(want)} is not installed on this machine`
      : why === 'signed_out'
        ? `${label(want)} is signed out on this machine`
        : `${label(want)} could not run just now (out of usage or signed out)`
  return `asked for ${label(want)}, but ${reason}: running ${label(machine)} instead`
}

const MODELS_MAX = 80
const MODEL_LINE_SKIP = /^(?:available|models?|tip|usage|note|loading|current|default)\b/i

/**
 * @internal Exported for tests. `cursor-agent models` as model ids: lines like
 * `grok-4.7-xhigh-fast - Grok 4.7 Extra High Fast` or a bare id, each id
 * checked with MODEL_RE. Headers and tips are skipped; at most 80 kept.
 */
export function parseModelList(out: string): string[] {
  const ids: string[] = []
  for (const raw of stripVTControlCharacters(out).split(/\r?\n/)) {
    const line = raw.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, '').trim()
    if (!line || MODEL_LINE_SKIP.test(line)) continue
    const m = /^([A-Za-z0-9][A-Za-z0-9._:-]{0,79})(?:\s*$|\s+[-–—:(]|\s{2,})/.exec(line)
    if (!m || !MODEL_RE.test(m[1]!) || !/[a-z]/i.test(m[1]!)) continue
    if (!ids.includes(m[1]!)) ids.push(m[1]!)
    if (ids.length >= MODELS_MAX) break
  }
  return ids
}

/** How often the agents that are not the machine's default are checked, and the model list read. */
const WATCH_CHECK_MS = 20 * 60_000
const MODELS_MS = 6 * 3600_000

type Check = { state: AgentSignIn; detail: string; output: string }

/**
 * The sign-in of `checked` agents (the ones that are not the machine's
 * default), run in the background so a slow check never holds the heartbeat,
 * and the model list of `listed` agents once they are signed in. The machine's
 * own agent keeps its check in createHostReadings.
 */
export function createAgentWatch(o: {
  checked: readonly LocalAgent[]
  listed?: readonly LocalAgent[]
  check: (agent: LocalAgent) => Promise<Check>
  listModels?: (agent: LocalAgent) => Promise<string[] | null>
  now: () => number
}) {
  const st = new Map<LocalAgent, { state: AgentSignIn; at: number; running: boolean }>()
  const models = new Map<LocalAgent, { ids: string[]; at: number; running: boolean }>()
  for (const a of o.checked) st.set(a, { state: 'unknown', at: -Infinity, running: false })
  for (const a of o.listed ?? []) models.set(a, { ids: [], at: -Infinity, running: false })
  return {
    /** Start the checks that are due. `readyOf` is every agent's sign-in, the machine's own included. */
    poll(readyOf: (agent: LocalAgent) => AgentSignIn): void {
      const now = o.now()
      for (const [a, s] of st) {
        if (s.running || now - s.at < WATCH_CHECK_MS) continue
        s.running = true
        s.at = now
        void o
          .check(a)
          .then((r) => {
            s.state = r.state
          })
          .catch(() => {
            s.state = 'unknown'
          })
          .finally(() => {
            s.at = o.now()
            s.running = false
          })
      }
      if (!o.listModels) return
      for (const [a, m] of models) {
        if (m.running || now - m.at < MODELS_MS || readyOf(a) !== 'signed_in') continue
        m.running = true
        m.at = now
        void o
          .listModels(a)
          .then((ids) => {
            if (ids && ids.length) m.ids = ids
          })
          .catch(() => undefined)
          .finally(() => {
            m.running = false
          })
      }
    },
    /** The last clear answer for an agent this watch checks; 'unknown' for one it does not. */
    ready(agent: LocalAgent): AgentSignIn {
      return st.get(agent)?.state ?? 'unknown'
    },
    /** Check again at the next poll (the console's "Re-check", a sign-in that just finished). */
    recheck(): void {
      for (const s of st.values()) s.at = -Infinity
    },
    /** Telemetry: each checked agent's answer and age, and each listed agent's models. */
    report(now: number): { agentChecks: Partial<Record<LocalAgent, { result: AgentSignIn; ageSec: number }>>; models: Partial<Record<LocalAgent, string[]>> } {
      const agentChecks: Partial<Record<LocalAgent, { result: AgentSignIn; ageSec: number }>> = {}
      for (const [a, s] of st) if (Number.isFinite(s.at)) agentChecks[a] = { result: s.state, ageSec: Math.max(0, Math.round((now - s.at) / 1000)) }
      const out: Partial<Record<LocalAgent, string[]>> = {}
      for (const [a, m] of models) if (m.ids.length) out[a] = m.ids
      return { agentChecks, models: out }
    },
  }
}

export type AgentWatch = ReturnType<typeof createAgentWatch>
