/**
 * Plain-language MCP setup guide for the admin console.
 */

export interface McpScopeDefinition {
  id: 'read' | 'write'
  /** What the owner reads ("Read only"). */
  label: string
  /** The key's scope name, shown only under Developer details. */
  scopeName: 'mcp:read' | 'mcp:write'
  plain: string
  canDo: string[]
  cannotDo: string[]
}

export const MCP_SCOPE_DEFINITIONS: McpScopeDefinition[] = [
  {
    id: 'read',
    label: 'Read only',
    scopeName: 'mcp:read',
    plain: 'Your editor can look at bugs, fixes, test runs and code notes.',
    canDo: [
      'List and open bugs and their fixes',
      'Search the code and get the fix prompt for a bug',
      'Changes nothing, so it is safe every day',
    ],
    cannotDo: ['Start fixes, merge pull requests or run skills'],
  },
  {
    id: 'write',
    label: 'Read and change',
    scopeName: 'mcp:write',
    plain: 'Everything above, plus things that change your bugs and fixes.',
    canDo: [
      'Start a fix and re-run the checks on its pull request',
      'Run skills and report their steps',
      'Send test notifications',
    ],
    cannotDo: ['Change billing or account settings, or delete apps'],
  },
]

export const MCP_EXPLAINER_SUMMARY =
  "The coding agent in your editor (Cursor, Claude Code and others) can read your bugs and their fix prompts straight from Mushi Mushi, so you never copy and paste. It needs an editor key and a short snippet in your editor's settings."

export const MCP_SETUP_STEPS = [
  'Open Connect, pick your editor and press Connect. It makes the key and adds it to your editor. Choose "Read and change" if the agent should start fixes.',
  'Or copy the snippet from the Setup tab into .cursor/mcp.json in your repo.',
  'Restart your editor, then ask it: "list mushi tools".',
  'A green Connected label means your editor called Mushi Mushi in the last day.',
]

export function isMcpGuideExpanded(topPriority: string | undefined): boolean {
  return (
    topPriority === 'no_mcp_key' ||
    topPriority === 'never_connected' ||
    topPriority === 'quiet' ||
    topPriority === 'endpoint_mismatch' ||
    topPriority === 'report_only_keys' ||
    topPriority === 'no_project'
  )
}
