/**
 * FILE: apps/admin/src/components/pipeline/LaneAgentPicker.tsx
 * PURPOSE: The coding agent and model for one app on one worker (ADR 0080).
 *          "Spend my Cursor credits on this app" is one pick: choosing Cursor
 *          saves the agent and a Cursor model together (Grok 4.7 where the
 *          machine's Cursor account has it). The model list is the one the
 *          machine's own Cursor account reports (`cursor-agent models`), or
 *          Claude Code's aliases.
 *
 *          When the machine cannot run the chosen agent yet, it says exactly
 *          what to do, in order: update the Mushi Mushi CLI, install the
 *          agent, sign it in (the sign-in opens here). Until then the app runs
 *          on the machine's default; the worker never spends an attempt on an
 *          agent that cannot start. A local worker edits its own clone and
 *          pushes with its own gh, so the Cursor account's GitHub access does
 *          not matter here.
 */

import { useState } from 'react'
import { Btn, Input, SelectField } from '../ui'
import { MODEL_RE, workerAgentLabel, type LaneAgent, type LaneSettings, type WorkerHost, type WorkerLane } from '../../lib/workers'
import { SwitchCursorAccountDialog } from './SwitchCursorAccount'
import { workerUpdate } from '../../lib/workerUpdate'
import { WorkerUpdateHint } from './WorkerUpdateHint'
import { HelpNote } from '../ui/HelpNote'

const LABEL: Record<LaneAgent, string> = { claude: 'Claude Code', cursor: 'Cursor' }
/** Claude Code takes these aliases (worker/work-agents.ts isClaudeModel); a full claude-… id goes in "Other". */
const CLAUDE_MODELS = ['opus', 'sonnet', 'haiku', 'fable'] as const
const OTHER = '__other__'
export const CURSOR_CLI_URL = 'https://cursor.com/cli'
const CLAUDE_CODE_URL = 'https://code.claude.com/docs/en/setup'

type SignIn = 'signed_in' | 'signed_out' | 'unknown' | 'missing'

interface HostAgentStatus {
  agent?: string
  can?: unknown
  agentChecks?: Partial<Record<LaneAgent, { result?: SignIn; ageSec?: number }>>
  models?: Partial<Record<LaneAgent, string[]>>
}

/** One step the owner takes before the chosen agent runs here. */
export interface AgentStep {
  kind: 'update_cli' | 'install' | 'sign_in' | 'waiting' | 'resting'
  text: string
  /** update_cli: the command for this machine (lib/workerUpdate.ts), shown as a code block under the text. */
  command?: string
  link?: { href: string; label: string }
}

/** Pure: the machine's default agent, from its heartbeat. */
function machineAgent(host: Pick<WorkerHost, 'status'> | undefined): LaneAgent {
  return workerAgentLabel(host?.status) === 'Claude Code' ? 'claude' : 'cursor'
}

/**
 * Pure: what this app runs on this machine, and the steps left when the chosen agent cannot run
 * there yet. Empty steps: it runs the chosen agent. @internal Exported for tests.
 */
export function laneAgentView(
  lane: Pick<WorkerLane, 'agent' | 'status'>,
  host: Pick<WorkerHost, 'hostname' | 'status' | 'canLaneAgent' | 'online' | 'platform'> | undefined,
): { machine: LaneAgent; chosen: LaneAgent | null; runsOn: LaneAgent; steps: AgentStep[] } {
  const machine = machineAgent(host)
  const chosen = lane.agent ?? null
  const name = host?.hostname ?? 'this machine'
  if (!chosen || chosen === machine) return { machine, chosen, runsOn: machine, steps: [] }
  const until = `Until then this app runs on ${LABEL[machine]}.`
  const st = (host?.status ?? {}) as HostAgentStatus
  if (!host?.canLaneAgent) {
    const u = workerUpdate(host?.platform)
    const steps: AgentStep[] = [{
      kind: 'update_cli',
      text: `The Mushi Mushi CLI on ${name} runs ${LABEL[machine]} for every app. ${until} Update it there.`,
      command: u.command,
    }]
    if (chosen === 'cursor') steps.push({ kind: 'install', text: `If Cursor's command-line tool is not on ${name} yet, install it too.`, link: { href: CURSOR_CLI_URL, label: 'Install the Cursor CLI' } })
    return { machine, chosen, runsOn: machine, steps }
  }
  const check = st.agentChecks?.[chosen]?.result
  const fallback = (lane.status as { agentFallback?: string }).agentFallback
  if (check === 'missing' || fallback === 'missing') {
    return {
      machine,
      chosen,
      runsOn: machine,
      steps: [{ kind: 'install', text: `${LABEL[chosen]} is not installed on ${name}. Install it there, then restart the worker. ${until}`, link: chosen === 'cursor' ? { href: CURSOR_CLI_URL, label: 'Install the Cursor CLI' } : { href: CLAUDE_CODE_URL, label: 'Install Claude Code' } }],
    }
  }
  if (check === 'signed_out' || fallback === 'signed_out') {
    const how = chosen === 'cursor' ? 'Sign it in to the Cursor account whose credits you want to spend.' : `Run claude auth login on ${name}.`
    return { machine, chosen, runsOn: machine, steps: [{ kind: 'sign_in', text: `${LABEL[chosen]} is signed out on ${name}. ${how} ${until}` }] }
  }
  if (fallback === 'unavailable') {
    return { machine, chosen, runsOn: machine, steps: [{ kind: 'resting', text: `${LABEL[chosen]} could not run just now (out of usage, or its sign-in was refused). This app runs on ${LABEL[machine]} for up to 30 minutes, then tries ${LABEL[chosen]} again.` }] }
  }
  if (!check) return { machine, chosen, runsOn: machine, steps: [{ kind: 'waiting', text: `${name} checks ${LABEL[chosen]} at its next heartbeat, within a minute.` }] }
  return { machine, chosen, runsOn: chosen, steps: [] }
}

/** Pure: the models to offer for an agent: what the machine's account reports for Cursor, Claude Code's aliases. @internal Exported for tests. */
export function agentModelOptions(agent: LaneAgent, host: Pick<WorkerHost, 'status'> | undefined): string[] {
  if (agent === 'claude') return [...CLAUDE_MODELS]
  return ((host?.status as HostAgentStatus | undefined)?.models?.cursor ?? []).filter((m) => MODEL_RE.test(m))
}

/**
 * Pure: the model saved with a one-click switch to `agent`. Cursor: Grok 4.7 when the account has
 * it (the owner's leftover credits are on it), else the current model if Cursor offers it, else
 * Cursor's default. Claude Code: the current model if it is one of its aliases, else its default.
 * @internal Exported for tests.
 */
export function suggestedModel(agent: LaneAgent, current: string | null, options: readonly string[]): string | null {
  if (agent === 'claude') return current && (CLAUDE_MODELS as readonly string[]).includes(current) ? current : null
  const grok = options.find((m) => m === 'grok-4.7-xhigh-fast') ?? options.find((m) => /^grok-4\.7/.test(m))
  if (grok) return grok
  return current && options.includes(current) ? current : null
}

interface Props {
  lane: WorkerLane
  host: WorkerHost | undefined
  testId: string
  busy: string | null
  save: (key: string, patch: LaneSettings) => Promise<void>
  onChanged?: () => void
}

export function LaneAgentPicker({ lane, host, testId, busy, save, onChanged }: Props) {
  const view = laneAgentView(lane, host)
  const agentNow = view.chosen ?? view.machine
  const options = agentModelOptions(agentNow, host)
  const current = lane.config.model ?? ''
  const listed = current === '' || options.includes(current)
  const [other, setOther] = useState(listed ? '' : current)
  const [typing, setTyping] = useState(!listed)
  const [signIn, setSignIn] = useState(false)
  const otherError = other && !MODEL_RE.test(other) ? 'Letters, digits, ".", "_", ":" and "-" only.' : undefined

  return (
    <div className="space-y-2 sm:col-span-2" data-testid={`${testId}-agent-block`}>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <SelectField
          id={`${testId}-agent-input`}
          label="Coding agent"
          value={view.chosen ?? ''}
          disabled={busy === 'agent'}
          onChange={(e) => {
            const next = (e.target.value || null) as LaneAgent | null
            const runs = next ?? view.machine
            const model = suggestedModel(runs, lane.config.model ?? null, agentModelOptions(runs, host))
            setTyping(false)
            void save('agent', { agent: next, model })
          }}
          data-testid={`${testId}-agent`}
        >
          <option value="">This machine's default ({LABEL[view.machine]})</option>
          <option value="claude">Claude Code</option>
          <option value="cursor">Cursor</option>
        </SelectField>
        {options.length > 0 && !typing ? (
          <SelectField
            id={`${testId}-model-input`}
            label="Model"
            value={current}
            disabled={busy === 'model'}
            onChange={(e) => {
              if (e.target.value === OTHER) {
                setTyping(true)
                return
              }
              void save('model', { model: e.target.value || null })
            }}
            data-testid={`${testId}-model`}
          >
            <option value="">{LABEL[agentNow]}'s default</option>
            {options.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
            {current && !options.includes(current) && <option value={current}>{current}</option>}
            <option value={OTHER}>Other model id…</option>
          </SelectField>
        ) : (
          <div className="flex items-end gap-1.5">
            <div className="min-w-0 flex-1">
              <Input
                id={`${testId}-model-input`}
                label="Model"
                placeholder={`${LABEL[agentNow]}'s default`}
                value={other}
                error={otherError}
                onChange={(e) => setOther(e.target.value.trim())}
                data-testid={`${testId}-model`}
              />
            </div>
            <Btn kind="save" size="sm" variant="ghost" disabled={!!otherError || other === current} loading={busy === 'model'} onClick={() => void save('model', { model: other || null })} data-testid={`${testId}-model-save`}>
              Save
            </Btn>
          </div>
        )}
      </div>
      {agentNow === 'cursor' && options.length === 0 && view.steps.length === 0 && (
        <HelpNote>The machine lists its Cursor account's models once Cursor is signed in there. Until then, type a model id or keep Cursor's default.</HelpNote>
      )}
      {view.steps.length > 0 && (
        <ol className="list-decimal space-y-1 pl-5 text-2xs text-warn-foreground" data-testid={`${testId}-agent-steps`}>
          {view.steps.map((s) => (
            <li key={s.kind} data-step={s.kind}>
              {s.text}{' '}
              {s.command && <WorkerUpdateHint platform={host?.platform} testId={`${testId}-update-cli`} />}
              {s.link && (
                <a href={s.link.href} target="_blank" rel="noreferrer" className="font-medium underline max-sm:inline-flex max-sm:min-h-10 max-sm:items-center">
                  {s.link.label}
                </a>
              )}
              {s.kind === 'sign_in' && view.chosen === 'cursor' && host?.mine && (
                <Btn kind="save" size="sm" variant="ghost" onClick={() => setSignIn(true)} data-testid={`${testId}-agent-sign-in`}>
                  Sign in to Cursor on {host.hostname}
                </Btn>
              )}
            </li>
          ))}
        </ol>
      )}
      {signIn && host && <SwitchCursorAccountDialog hostId={host.id} hostname={host.hostname} platform={host.platform} onClose={() => setSignIn(false)} onChanged={() => onChanged?.()} />}
    </div>
  )
}
