/**
 * Pure helpers + static catalog data for McpPage (snippets, validation, use-cases).
 */
import { MCP_PIN_SPEC } from '@mushi-mushi/mcp/clients'
import {
  buildHttpConfig,
  buildStdioConfig,
  projectServerName,
} from './cursorDeeplink'
import { RESOLVED_EXTERNAL_API_URL, RESOLVED_MCP_HTTP_URL } from './env'
import { describeActionError } from './actionError'
import type { CatalogTabId, McpTabId } from '../components/mcp/types'

export const MCP_PAGE_TABS: Array<{ id: McpTabId; label: string; description: string }> = [
  {
    id: 'overview',
    label: 'Overview',
    description: 'Whether your editor is connected, which keys it has, and what to do next.',
  },
  {
    id: 'setup',
    label: 'Setup',
    description: 'Make a key, copy the snippet, and check that your editor sees the Mushi Mushi tools.',
  },
  {
    id: 'catalog',
    label: 'Catalog',
    description: 'Every tool, resource and prompt your editor can use, and which are on by default.',
  },
  {
    id: 'examples',
    label: 'Examples',
    description: 'Real agent asks you can paste into Cursor or Claude Desktop today.',
  },
]

const MCP_CATALOG_TABS: Array<{ id: CatalogTabId; label: string }> = [
  { id: 'tools', label: 'Tools' },
  { id: 'resources', label: 'Resources' },
  { id: 'prompts', label: 'Prompts' },
]

const MUSHI_MCP_API = RESOLVED_EXTERNAL_API_URL

export interface McpUseCase {
  title: string
  ask: string
  calls: string[]
}

export const MCP_USE_CASES: McpUseCase[] = [
  {
    title: 'Start my day',
    ask: 'What should I focus on right now?',
    calls: ['triage_next_steps', 'project://dashboard', 'get_recent_reports'],
  },
  {
    title: 'Fix a specific bug',
    ask: 'Fix rep_abc123.',
    calls: ['summarize_report_for_fix', 'get_fix_context', 'get_blast_radius', 'submit_fix_result'],
  },
  {
    title: 'Debug a failed fix',
    ask: 'Why did fix_xyz fail?',
    calls: ['get_fix_timeline', 'explain_judge_result'],
  },
  {
    title: 'Spot duplicates fast',
    ask: 'Have we seen a bug like this before in Checkout?',
    calls: ['get_similar_bugs'],
  },
  {
    title: 'Ask production data in English',
    ask: 'Which components had the most critical bugs this week?',
    calls: ['run_nl_query'],
  },
  {
    title: 'Triage across all my apps',
    ask: 'What are my most urgent bugs across all my projects?',
    calls: ['get_account_overview', 'get_recent_reports (projectId=X)', 'get_recent_reports (projectId=Y)'],
  },
  {
    title: 'New project check-in',
    ask: 'Is the SDK sending data? Any critical issues?',
    calls: ['list_projects', 'get_project_context', 'diagnose_setup'],
  },
]

export const MCP_USE_CASE_GROUPS: Array<{ label: string; tools: string[]; description: string }> = [
  {
    label: 'Start my day / triage',
    tools: ['triage_next_steps', 'get_recent_reports', 'get_account_overview', 'project://dashboard'],
    description: 'See your bugs, what needs you, and how the app is doing.',
  },
  {
    label: 'Fix a bug end-to-end',
    tools: ['summarize_report_for_fix', 'get_fix_context', 'get_blast_radius', 'submit_fix_result', 'get_fix_timeline', 'explain_judge_result'],
    description: 'Get everything about one bug, start a fix, follow its checks, and merge.',
  },
  {
    label: 'Query production data',
    tools: ['run_nl_query', 'get_similar_bugs', 'list_projects', 'get_project_context', 'diagnose_setup'],
    description: 'Query report data from your editor.',
  },
]

export function resolveMcpTab(value: string | null): McpTabId {
  if (value === 'setup' || value === 'catalog' || value === 'examples') return value
  return 'overview'
}

export function isCatalogTabId(v: string | null): v is CatalogTabId {
  return MCP_CATALOG_TABS.some((t) => t.id === v)
}

export function buildSdkInstallSnippet(pkgManager: 'npm' | 'yarn' | 'pnpm'): string {
  const cmds: Record<'npm' | 'yarn' | 'pnpm', string> = {
    npm: 'npm install mushi-mushi',
    yarn: 'yarn add mushi-mushi',
    pnpm: 'pnpm add mushi-mushi',
  }
  return cmds[pkgManager]
}

export function buildSdkInitSnippet(projectId: string): string {
  return `import { Mushi } from 'mushi-mushi';

// Call once at app startup (e.g. in _app.tsx / main.tsx).
// Use a report:write key — NOT your MCP key.
const mushi = Mushi.init({
  apiKey: 'mushi_<your-report-write-key>',
  projectId: '${projectId}',
});

// Identify users so reports are tied to real people:
mushi.identify(user.id, { email: user.email });`
}

/**
 * "12 on by default, 135 more if you ask": what an editor gets. The `core`
 * tool set is on unless the editor asks for more (find_tools,
 * enable_toolset). Null while the counts have not loaded. It said
 * "147 tools available" (live walk 2026-12-01).
 */
export function mcpToolCountLine(counts: { toolCount: number; coreToolCount: number }): string | null {
  const { toolCount, coreToolCount } = counts
  if (!(coreToolCount > 0) || !(toolCount >= coreToolCount)) return null
  const more = toolCount - coreToolCount
  return more > 0 ? `${coreToolCount} on by default, ${more} more if you ask` : `${coreToolCount} on by default`
}

/** Snippet options: the app's id goes in only when the editor cannot find the app from its repo. */
export interface McpSnippetOptions {
  /**
   * The app has a connected repo, so the editor's Mushi server picks it from
   * the folder's git remote (ADR 0075 §8): no MUSHI_PROJECT_ID needed.
   */
  repoConnected?: boolean
}

/**
 * The line under a snippet that leaves the id out: how to pin the app by
 * hand when the folder's remote does not match. Null when the id is in the snippet.
 */
export function mcpProjectIdFallbackNote(projectId: string, opts: McpSnippetOptions = {}): string | null {
  if (!opts.repoConnected) return null
  return `Mushi Mushi finds this app from your repo's git remote. If it picks the wrong app, add "MUSHI_PROJECT_ID": "${projectId}" to env.`
}

export function buildCursorJson(projectId: string, projectName: string, opts: McpSnippetOptions = {}): string {
  const serverName = projectServerName(projectId, projectName)
  return JSON.stringify(
    {
      mcpServers: {
        [serverName]: buildStdioConfig(opts.repoConnected ? null : projectId, 'paste-your-mushi-api-key-here', MUSHI_MCP_API),
      },
    },
    null,
    2,
  )
}

export function buildHttpCursorJson(projectId: string, projectName: string): string {
  const serverName = projectServerName(projectId, projectName)
  return JSON.stringify(
    {
      mcpServers: {
        [serverName]: buildHttpConfig(projectId, 'paste-your-mushi-api-key-here', RESOLVED_MCP_HTTP_URL),
      },
    },
    null,
    2,
  )
}

export function buildEnvBlock(projectId: string, opts: McpSnippetOptions = {}): string {
  return [
    '# Mushi Mushi MCP — paste into .env.local (gitignored).',
    `MUSHI_API_ENDPOINT=${MUSHI_MCP_API}`,
    'MUSHI_API_KEY=paste-your-mushi-api-key-here',
    ...(opts.repoConnected
      ? ["# Optional: Mushi Mushi finds this app from your repo's git remote. Set this only if it picks the wrong app.", `# MUSHI_PROJECT_ID=${projectId}`]
      : [`MUSHI_PROJECT_ID=${projectId}`]),
    '# Optional: core is the default tool set; find_tools and enable_toolset reach the rest. Set to "all" for every tool.',
    'MUSHI_FEATURES=core',
    '',
  ].join('\n')
}

export interface McpJsonCheck {
  ok: boolean
  title: string
  details: string[]
}

export function validateMcpJsonSyntax(raw: string): McpJsonCheck {
  if (!raw.trim()) {
    return {
      ok: false,
      title: 'Paste an mcp.json block to check it.',
      details: ['Tip: click "Load generated snippet" below to start from the active project config.'],
    }
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (err) {
    return {
      ok: false,
      title: 'Invalid JSON syntax.',
      details: [err instanceof Error ? err.message : 'The config is not valid JSON.'],
    }
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, title: 'Root must be an object.', details: ['Expected { "mcpServers": { ... } }.'] }
  }

  const root = parsed as { mcpServers?: unknown }
  if (!root.mcpServers || typeof root.mcpServers !== 'object' || Array.isArray(root.mcpServers)) {
    return {
      ok: false,
      title: 'Missing mcpServers object.',
      details: ['Cursor expects { "mcpServers": { "mushi-...": { ... } } }.'],
    }
  }

  const entries = Object.entries(root.mcpServers as Record<string, unknown>)
  const mushiEntries = entries.filter(([name, value]) => {
    if (!value || typeof value !== 'object') return false
    const server = value as { command?: unknown; args?: unknown; url?: unknown; env?: unknown }
    const args = Array.isArray(server.args) ? server.args.join(' ') : ''
    const env = server.env && typeof server.env === 'object' ? server.env as Record<string, unknown> : {}
    return name.includes('mushi') ||
      String(server.command ?? '').includes('mushi') ||
      args.includes('mushi') ||
      Boolean(env.MUSHI_API_KEY || env.MUSHI_API_ENDPOINT)
  })

  if (mushiEntries.length === 0) {
    return {
      ok: false,
      title: 'No Mushi Mushi server entry found.',
      details: ['Add a server named like "mushi-my-app" or paste the generated snippet.'],
    }
  }

  const details: string[] = []
  let ok = true

  for (const [name, value] of mushiEntries) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      ok = false
      details.push(`${name}: server config must be an object.`)
      continue
    }

    const server = value as {
      type?: unknown
      command?: unknown
      args?: unknown
      env?: unknown
      url?: unknown
      headers?: unknown
    }
    const isHttp = server.type === 'http' || typeof server.url === 'string'

    if (isHttp) {
      if (typeof server.url !== 'string' || !server.url.startsWith('http')) {
        ok = false
        details.push(`${name}: hosted HTTP config needs a valid url.`)
      }
      const headers = server.headers && typeof server.headers === 'object'
        ? server.headers as Record<string, unknown>
        : {}
      if (!headers.Authorization && !headers['X-Mushi-Api-Key']) {
        ok = false
        details.push(`${name}: hosted HTTP config needs Authorization or X-Mushi-Api-Key headers.`)
      }
      continue
    }

    if (typeof server.command !== 'string') {
      ok = false
      details.push(`${name}: stdio config needs a command, usually "npx" or "node".`)
    }
    if (!Array.isArray(server.args) || server.args.some((arg) => typeof arg !== 'string')) {
      ok = false
      details.push(`${name}: stdio config needs args as a string array.`)
    }

    const env = server.env && typeof server.env === 'object'
      ? server.env as Record<string, unknown>
      : null
    if (!env) {
      ok = false
      details.push(`${name}: stdio config needs an env object with MUSHI_* values.`)
      continue
    }
    if (typeof env.MUSHI_API_ENDPOINT !== 'string' || !env.MUSHI_API_ENDPOINT.includes('/functions/v1/api')) {
      ok = false
      details.push(`${name}: MUSHI_API_ENDPOINT should end with /functions/v1/api.`)
    }
    if (typeof env.MUSHI_API_KEY !== 'string' || !env.MUSHI_API_KEY.startsWith('mushi_')) {
      ok = false
      details.push(`${name}: MUSHI_API_KEY should start with mushi_.`)
    }
    if (!env.MUSHI_PROJECT_ID) {
      details.push(`${name}: no MUSHI_PROJECT_ID, so Mushi Mushi picks the app from this folder's git remote (or the key's own app). Add it only if it picks the wrong app.`)
    }
    if (Array.isArray(server.args) && server.args.includes('@mushi-mushi/mcp@latest')) {
      details.push(`${name}: uses npm @latest — re-pin it (run "npx mushi-mushi setup" or replace with ${MCP_PIN_SPEC}) to avoid supply-chain and cold-start surprises.`)
    }
  }

  return {
    ok,
    title: ok ? 'Syntax looks valid.' : 'Config needs changes.',
    details: details.length > 0 ? details : ['Restart Cursor MCP after saving the file, then run diagnose_setup.'],
  }
}

/** Plain-English reason for a failed /v1/admin/mcp/test-connection. */
export function mcpTestFailureMessage(error: { code?: string; message?: string } | null | undefined): string {
  switch (error?.code) {
    case 'NO_PROJECT':
      return 'Select a project first.'
    case 'MCP_PROBE_FAILED':
      return 'The hosted MCP server did not answer the test. If it was just deployed, wait 30 seconds and test again.'
    case 'MISCONFIGURED':
      return 'This Mushi Mushi backend is missing its SUPABASE_URL setting, so the test cannot reach the MCP server.'
    default:
      return describeActionError(error, 'The connection test failed. Try again in a moment.')
  }
}
