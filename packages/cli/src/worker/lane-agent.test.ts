import { describe, expect, it } from 'vitest'
import { createAgentWatch, fallbackLine, laneAgentFor, parseModelList } from './lane-agent.js'
import { parseClaim, parseHeartbeatAnswer } from './protocol.js'

const LANE = '7000000a-0000-4000-8000-000000000000'
const P1 = '67a6453c-375d-41d7-833a-b33471159442'
const CLAIM = '8000000a-0000-4000-8000-000000000000'
const R1 = '2000000a-0000-4000-8000-000000000000'
const CFG = { paused: false, concurrency: 1, model: null, mode: 'fix', stop_at: null, drain: false, prune_own: false }
const GUARDS = { max_agents: 6, min_free_mem_gb: 5, gh_floor: 800 }

describe('laneAgentFor', () => {
  const never = () => 0
  it('runs the agent the lane asks for when the machine can run it', () => {
    expect(laneAgentFor('cursor', 'claude', () => 'signed_in', never, 0)).toEqual({ agent: 'cursor', fallback: null })
    // An unclear check (a timeout) never counts against it.
    expect(laneAgentFor('cursor', 'claude', () => 'unknown', never, 0)).toEqual({ agent: 'cursor', fallback: null })
  })
  it('falls back to the machine default with why', () => {
    expect(laneAgentFor('cursor', 'claude', () => 'missing', never, 0)).toEqual({ agent: 'claude', fallback: 'missing' })
    expect(laneAgentFor('cursor', 'claude', () => 'signed_out', never, 0)).toEqual({ agent: 'claude', fallback: 'signed_out' })
    expect(laneAgentFor('cursor', 'claude', () => 'signed_in', () => 100, 50)).toEqual({ agent: 'claude', fallback: 'unavailable' })
    expect(laneAgentFor('cursor', 'claude', () => 'signed_in', () => 100, 150)).toEqual({ agent: 'cursor', fallback: null })
  })
  it('no lane agent, or the default itself, is the default with no fallback', () => {
    expect(laneAgentFor(null, 'claude', () => 'missing', never, 0)).toEqual({ agent: 'claude', fallback: null })
    expect(laneAgentFor('claude', 'claude', () => 'signed_out', never, 0)).toEqual({ agent: 'claude', fallback: null })
  })
  it('says the fallback in plain words', () => {
    expect(fallbackLine('cursor', 'claude', 'signed_out')).toBe('asked for Cursor, but Cursor is signed out on this machine: running Claude Code instead')
  })
})

describe('parseModelList', () => {
  it('reads ids from `cursor-agent models` and skips headers and tips', () => {
    const out = '\u001b[1mAvailable models\u001b[0m\n\nauto - Auto\ngrok-4.7-xhigh-fast - Grok 4.7 Extra High Fast (current)\n  gpt-5  GPT-5\n* sonnet-4.5-thinking - Sonnet 4.5 Thinking\n\nTip: use --model <id> to switch.\n'
    expect(parseModelList(out)).toEqual(['auto', 'grok-4.7-xhigh-fast', 'gpt-5', 'sonnet-4.5-thinking'])
  })
  it('refuses anything that is not a model id', () => {
    expect(parseModelList('--model rm -rf\n../etc/passwd - x\n$(whoami)\n')).toEqual([])
  })
})

describe('createAgentWatch', () => {
  it('checks the other agents in the background and lists Cursor models once signed in', async () => {
    let t = 0
    const asked: string[] = []
    const w = createAgentWatch({
      checked: ['cursor'],
      listed: ['cursor'],
      check: async (a) => {
        asked.push(a)
        return { state: 'signed_in', detail: 'Logged in', output: 'Logged in as x' }
      },
      listModels: async () => ['grok-4.7-xhigh-fast'],
      now: () => t,
    })
    expect(w.ready('cursor')).toBe('unknown')
    w.poll((a) => w.ready(a))
    await new Promise((r) => setTimeout(r, 0))
    expect(w.ready('cursor')).toBe('signed_in')
    w.poll((a) => w.ready(a))
    await new Promise((r) => setTimeout(r, 0))
    expect(w.report(t).models).toEqual({ cursor: ['grok-4.7-xhigh-fast'] })
    expect(asked).toEqual(['cursor'])
    t += 60_000
    w.recheck()
    w.poll((a) => w.ready(a))
    expect(asked).toEqual(['cursor', 'cursor'])
    expect(w.report(t).agentChecks.cursor).toMatchObject({ result: 'signed_in' })
  })
})

describe('the lane agent on the wire', () => {
  it('reads it beside a lane\'s settings, never inside them, and an older answer has none', () => {
    const p = parseHeartbeatAnswer({ hostId: 'h', guards: GUARDS, lanes: [{ id: LANE, name: 'glot', projectId: P1, config: CFG, agent: 'cursor' }, { id: P1, name: 'old', projectId: P1, config: CFG }] })
    if ('error' in p) throw new Error(p.error)
    expect(p.answer.lanes.map((l) => l.agent)).toEqual(['cursor', null])
    expect(p.bad).toEqual([])
  })
  it('reads it on a claim, and drops a word it does not know', () => {
    const a = parseClaim({ id: CLAIM, agent: 'cursor', model: 'grok-4.7-xhigh-fast', report: { id: R1 } })
    const b = parseClaim({ id: CLAIM, agent: 'sh -c x', report: { id: R1 } })
    expect(a.ok && a.value.agent).toBe('cursor')
    expect(b.ok && b.value.agent).toBeNull()
  })
})
