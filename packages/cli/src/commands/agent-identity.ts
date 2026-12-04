/**
 * FILE: packages/cli/src/commands/agent-identity.ts
 * PURPOSE: Commits made by a local agent carry their own identity (ADR 0093).
 *
 *   - Author: "Mushi local agent (<agent>)" <local-agent@mushi-mushi.invalid>.
 *     The committer stays the person who runs the worker, so their signing
 *     key and accountability are unchanged; `git log` tells agent work from
 *     human work at a glance. `.invalid` is a reserved name (RFC 2606): the
 *     address can never belong to anyone.
 *   - Trailers: Mushi-Report (the report id), Mushi-Agent, and for the local
 *     worker Mushi-Host (the hashed machine id the worker registers with,
 *     never the host name), Mushi-Lane (the lane's server id) and Mushi-Model
 *     (the model the lane ran, so every change names the model that wrote it;
 *     ADR 0102).
 *
 * MUSHI_AGENT_AUTHOR=operator keeps the person as author (for repositories
 * whose CLA check or author rules reject an unknown address). The trailers
 * stay either way.
 */

/** @internal Exported for tests. */
export const AGENT_AUTHOR_EMAIL = 'local-agent@mushi-mushi.invalid'

export interface AgentRunIdentity {
  /** Hashed machine id (workerHostId), from the local worker. */
  hostId?: string | null
  /** The lane's server id, from the local worker. */
  laneId?: string | null
  /** The model the agent ran with (the lane's model), from the local worker (ADR 0102). */
  model?: string | null
}

/** `--author` for `git commit`, or null when the operator keeps authorship. */
export function agentAuthorArg(agentLabel: string, env: Record<string, string | undefined> = process.env): string | null {
  if ((env.MUSHI_AGENT_AUTHOR ?? '').trim().toLowerCase() === 'operator') return null
  const label = agentLabel.replace(/[<>\n\r]/g, '').trim().slice(0, 40) || 'agent'
  return `--author=Mushi local agent (${label}) <${AGENT_AUTHOR_EMAIL}>`
}

function trailerValue(v: string): string {
  return v.replace(/[\r\n]/g, ' ').trim().slice(0, 120)
}

/** @internal Exported for tests. The trailer block, one `Key: value` per line, for the last `-m` paragraph. */
export function agentTrailers(input: { reportId?: string | null; agentLabel: string; identity?: AgentRunIdentity; extraTrailers?: readonly string[] }): string {
  const lines: string[] = []
  if (input.reportId) lines.push(`Mushi-Report: ${trailerValue(input.reportId)}`)
  lines.push(`Mushi-Agent: ${trailerValue(input.agentLabel)}`)
  if (input.identity?.hostId) lines.push(`Mushi-Host: ${trailerValue(input.identity.hostId)}`)
  if (input.identity?.laneId) lines.push(`Mushi-Lane: ${trailerValue(input.identity.laneId)}`)
  if (input.identity?.model) lines.push(`Mushi-Model: ${trailerValue(input.identity.model)}`)
  // Other `Key: value` lines that belong in the same block (the AI-generated mark, EU AI Act Art. 50).
  for (const t of input.extraTrailers ?? []) lines.push(trailerValue(t))
  return lines.join('\n')
}

/** The extra `git commit` arguments: author (unless kept) and the trailer paragraph. */
export function agentCommitArgs(input: { reportId?: string | null; agentLabel: string; identity?: AgentRunIdentity; extraTrailers?: readonly string[] }, env: Record<string, string | undefined> = process.env): string[] {
  const author = agentAuthorArg(input.agentLabel, env)
  return [...(author ? [author] : []), '-m', agentTrailers(input)]
}
