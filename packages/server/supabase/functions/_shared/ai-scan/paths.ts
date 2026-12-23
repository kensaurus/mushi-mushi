/**
 * FILE: ai-scan/paths.ts
 * PURPOSE: The paths section of ./core.ts on its own, for callers that need no
 *          rules: the whole scanner is 66 KB in every function that imports it.
 *          core.ts must stay free of imports (the CLI has the same file), so
 *          this is a copy. ai-scan-core.test.ts fails when the two differ.
 */

export type AiPathKind = 'agent_rules' | 'agent_settings' | 'mcp_config' | 'skill_code' | 'workflow' | 'source'

// ── paths ────────────────────────────────────────────────────────────────────

/** @public Used by the server copy and its tests. */
export function normalizeAiPath(path: string): string {
  return path.replace(/\\/g, '/').replace(/^\.\//, '')
}

const AGENT_INSTRUCTION_NAMES = /(^|\/)(CLAUDE|AGENTS|GEMINI|CLAUDE\.local)\.md$/
const AGENT_RULE_PATHS: RegExp[] = [
  /(^|\/)\.(claude|agents|codex|gemini|opencode|windsurf|kiro|roo|cline|cursor|github)\/(skills|agents|commands|rules|prompts|instructions|steering)\/.+\.(md|mdc|txt)$/i,
  /(^|\/)\.cursor\/rules\/.+\.(md|mdc)$/i,
  /(^|\/)\.(cursorrules|windsurfrules|clinerules)$/,
  /(^|\/)\.github\/copilot-instructions\.md$/,
  /(^|\/)skills\/[^/]+\/SKILL\.md$/,
]
/** Agent and editor settings that can run commands: Claude Code, Cursor and Copilot hooks, and VS Code tasks. (Gemini CLI keeps its hooks beside its MCP servers.) */
const AGENT_SETTINGS_PATHS = /(^|\/)(\.claude\/settings(\.local)?\.json|\.cursor\/hooks\.json|\.github\/hooks\/[^/]+\.json|\.vscode\/tasks\.json)$/
const MCP_CONFIG_PATHS: RegExp[] = [
  /(^|\/)\.mcp\.json$/,
  /(^|\/)mcp\.json$/,
  /(^|\/)\.(cursor|vscode|roo|windsurf|kiro|amazonq)\/mcp(_config)?\.json$/,
  /(^|\/)\.gemini\/settings\.json$/,
  /(^|\/)claude_desktop_config\.json$/,
  /(^|\/)mcp_config\.json$/,
]
const SOURCE_EXT = /\.(ts|tsx|js|jsx|mjs|cjs|mts|cts|py|vue|svelte|astro)$/i
const SKIP_SOURCE = /(^|\/)(node_modules|vendor|dist|build|out|coverage|\.next|\.turbo|\.git|__pycache__|\.venv|venv|worktrees|\.worktrees)\/|(^|\/)(android\/app\/src\/main\/assets|ios\/App\/App\/public|public\/assets)\/|\.(d\.ts|min\.js|test\.[jt]sx?|spec\.[jt]sx?)$|(^|\/)(__tests__|__mocks__|fixtures|e2e|tests?)\//i

/** A script an agent skill ships: anywhere under a tool's own skills folder, or in a skill's scripts folder. */
const SKILL_CODE = /(^|\/)(\.(claude|agents|codex|gemini|opencode|windsurf|kiro|roo|cline|cursor|github)\/skills\/.+|skills\/[^/]+\/scripts\/.+)\.([cm]?[jt]s|py|sh|bash|ps1|rb)$/i
const WORKFLOW = /^\.github\/workflows\/[^/]+\.ya?ml$/

/** Which scanner reads this repo path, or null. */
export function aiPathKind(rawPath: string): AiPathKind | null {
  const p = normalizeAiPath(rawPath)
  if (/(^|\/)(node_modules|\.trash)\//.test(p)) return null
  // A skill's licence, attribution, readme or changelog is about the skill, not an instruction to the agent.
  if (/(^|\/)skills\/.+\/(LICENSE|LICENCE|ATTRIBUTION|NOTICE|README|CHANGELOG)(\.[a-z]+)?$/i.test(p)) return null
  if (AGENT_SETTINGS_PATHS.test(p)) return 'agent_settings'
  if (MCP_CONFIG_PATHS.some((re) => re.test(p))) return 'mcp_config'
  if (AGENT_INSTRUCTION_NAMES.test(p) || AGENT_RULE_PATHS.some((re) => re.test(p))) return 'agent_rules'
  if (SKILL_CODE.test(p)) return 'skill_code'
  if (WORKFLOW.test(p)) return 'workflow'
  if (SOURCE_EXT.test(p) && !SKIP_SOURCE.test(p)) return 'source'
  return null
}
