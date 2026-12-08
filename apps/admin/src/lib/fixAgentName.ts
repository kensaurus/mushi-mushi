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
  github_cloud_agent: 'GitHub cloud agent',
  anthropic_managed: 'Claude (managed)',
  claude_code: 'Mushi Mushi (Claude)',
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
