/**
 * FILE: apps/admin/src/lib/fixAgentName.ts
 * PURPOSE: One name for the coding agent behind a fix attempt (ADR 0131 N3/N4, live walk
 *          2026-12-08 finding 5). One yen-yen attempt read "grok-4.7-xhigh" in the Branch & PR
 *          timeline, "latest agent mcp" under the agent trace and "…-local-cursor" in its branch:
 *          three places, three answers. Every place now says the agent's kind and its model, from
 *          the attempt's `agent` and `llm_model`: "Cursor (local) · grok-4.7-xhigh".
 *
 * `agent = 'mcp'` is a fix written outside Mushi Mushi and recorded through its API: the local
 * worker (`mushi work`) or the user's own editor (the submit_fix MCP tool). No column says which
 * engine the local worker ran, so it is read from the branch the CLI names
 * `<prefix>/MUSHI-<report>-local-<tag>` (packages/cli/src/commands/work-agents.ts branchTag).
 * The branch itself stays a branch: it is never shown as the agent.
 */

const KIND_NAME: Readonly<Record<string, string>> = {
  cursor_cloud: 'Cursor Cloud',
  // GitHub's product name (the retry picker and Fix together already said it; walk r9 NEW 10).
  github_cloud_agent: 'GitHub Copilot coding agent',
  anthropic_managed: 'Claude (managed)',
  // `claude_code` is Mushi Mushi's own fix worker calling Claude (FIX_WORKER_AGENTS on the
  // server), not the Claude Code CLI; `claude_code_agent` is the Claude Code GitHub workflow.
  claude_code: 'Mushi Mushi (Claude)',
  claude_code_agent: 'Claude Code',
  rest_fix_worker: 'Mushi Mushi',
  llm: 'Mushi Mushi',
  mcp: 'Your coding agent',
}

/** The CLI's `-local-<branchTag>` engines (work-agents.ts). */
const LOCAL_ENGINE: Readonly<Record<string, string>> = {
  cursor: 'Cursor',
  claude: 'Claude Code',
}

/** `-local-<tag>`, with the CLI's `-<n>` suffix when the same branch was pushed before (`…-local-claude-3`). */
const LOCAL_BRANCH_RE = /\/MUSHI-[^/]*-local-([a-z]+)(?:-\d+)?$/i

interface FixAgentFields {
  agent?: string | null
  llm_model?: string | null
  branch?: string | null
}

/**
 * "Cursor (local)", "Cursor Cloud", "Your coding agent"… without the model; null when nothing is recorded.
 *
 * @internal Exported for tests only.
 */
export function fixAgentKind(a: FixAgentFields): string | null {
  const kind = (a.agent ?? '').trim()
  if (kind === 'mcp') {
    const tag = LOCAL_BRANCH_RE.exec(a.branch ?? '')?.[1]?.toLowerCase()
    if (tag) return `${LOCAL_ENGINE[tag] ?? tag} (local)`
  }
  if (!kind) return null
  return KIND_NAME[kind] ?? kind
}

/** "Cursor (local) · grok-4.7-xhigh": the agent's kind and its model; "Not recorded" when neither is. */
export function fixAgentName(a: FixAgentFields): string {
  const kind = fixAgentKind(a)
  const model = (a.llm_model ?? '').trim() || null
  if (kind && model && model !== kind) return `${kind} · ${model}`
  return kind ?? model ?? 'Not recorded'
}

/** fixAgentKind inside a sentence: "via your coding agent", never "via Your coding agent". */
export function fixAgentInSentence(a: FixAgentFields): string | null {
  const kind = fixAgentKind(a)
  return kind?.startsWith('Your ') ? `your ${kind.slice(5)}` : kind
}

/**
 * Stored event text with the agent's id in it, in the agent's name: the fix-worker writes
 * "Dispatched to cursor_cloud" (_shared/agent-adapters.ts recordCloudAgentDispatched), and the
 * report page printed it as stored (walk r9 NEW 10: the branch graph; the r9 re-walk: the
 * report timeline). Mapped where it is shown, so rows already stored read right too. Text with
 * no known id is returned as it is.
 */
export function withAgentNames(text: string): string {
  return text.replace(/^(Dispatched to )([a-z_]+)$/, (whole, lead: string, id: string) => (KIND_NAME[id] ? `${lead}${KIND_NAME[id]}` : whole))
}
