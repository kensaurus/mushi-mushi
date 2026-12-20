/**
 * FILE: project-bootstrap.ts
 * PURPOSE: Shared local file writes after browser project bootstrap (env + MCP).
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { chmod, readFile, writeFile } from 'node:fs/promises'
import nodePath from 'node:path'
import { isEnvFileCoveredByGitignore } from './init.js'
import { buildMcpServerBlock, buildMcpServerName, writeMcpServerEntry } from './mcp-config.js'

export interface ProjectBootstrapFilesResult {
  envUpdated: boolean
  mcpUpdated: boolean
  /** False when the folder is in a git repo that would commit `.env.local`. */
  envIgnored: boolean
}

/** Whether git leaves `file` out: asked of git (it knows parent folders' rules), else read from the folder's own .gitignore. */
function ignoredByGit(cwd: string, file: string): boolean {
  const r = spawnSync('git', ['check-ignore', '-q', '--', file], { cwd, timeout: 10_000, stdio: 'ignore' })
  if (r.status === 0) return true
  if (r.status === 1) return false
  const own = nodePath.join(cwd, '.gitignore')
  return existsSync(own) && isEnvFileCoveredByGitignore(readFileSync(own, 'utf8'), file)
}

/**
 * Write `.env.local` and `.cursor/mcp.json` for a project. `sdkKey` is the
 * app's send-only key (report:write): the only key that may go into the app's
 * folder. The MCP server reads its own key from the CLI config.
 */
export async function writeProjectBootstrapFiles(opts: {
  cwd?: string
  endpoint: string
  projectId: string
  sdkKey: string
}): Promise<ProjectBootstrapFilesResult> {
  const cwd = opts.cwd ?? process.cwd()
  const envPath = nodePath.join(cwd, '.env.local')
  const mushiBlock = [
    '# Mushi Mushi — for your app. This key can only send reports; keep the file out of git.',
    `MUSHI_API_ENDPOINT=${opts.endpoint}`,
    `MUSHI_PROJECT_ID=${opts.projectId}`,
    `MUSHI_API_KEY=${opts.sdkKey}`,
  ].join('\n')

  // Merge — never clobber. A vibe-coder running `mushi project create` inside an
  // existing app must keep every other var (DATABASE_URL, NEXT_PUBLIC_*, Stripe
  // keys, …). Read the existing file in a single attempt and treat ENOENT as
  // "no file yet" — deliberately no `existsSync` precheck, which would open a
  // TOCTOU race between the check and the read/write. Any other read error
  // (EACCES, EISDIR, EIO, EMFILE) is rethrown: writing after a failed read would
  // replace the user's file with only the Mushi block. Then strip only prior
  // MUSHI_* lines (bare and framework-prefixed) plus our own comment and append
  // a fresh Mushi block. Mirrors the strip logic in init.ts so re-runs are
  // idempotent.
  let existing = ''
  let envUpdated = false
  try {
    existing = await readFile(envPath, 'utf8')
    envUpdated = true
  } catch (err) {
    // No existing .env.local (ENOENT) — this is a fresh create.
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
  }
  const MUSHI_LINE_RE = /^(NEXT_PUBLIC_|NUXT_PUBLIC_|VITE_|EXPO_PUBLIC_)?MUSHI_[A-Z_]+=.*/gm
  const MUSHI_COMMENT_RE = /^# Mushi (?:MCP|Mushi) — .*/gm
  const stripped = existing
    .replace(MUSHI_LINE_RE, '')
    .replace(MUSHI_COMMENT_RE, '')
    .replace(/\n{3,}/g, '\n\n')
    .trimEnd()
  const prefix = stripped.length > 0 ? `${stripped}\n\n` : ''
  await writeFile(envPath, `${prefix}${mushiBlock}\n`, { encoding: 'utf8', mode: 0o600 })
  // An existing file keeps its mode on write. (Windows has no such modes; the folder's access list applies.)
  if (process.platform !== 'win32') await chmod(envPath, 0o600)

  const mcpPath = nodePath.join(cwd, '.cursor', 'mcp.json')
  const serverName = buildMcpServerName({ legacy: true })
  const serverBlock = buildMcpServerBlock({
    endpoint: opts.endpoint,
    projectId: opts.projectId,
    apiKey: opts.sdkKey, // never written: the entry carries a placeholder
    client: 'cursor',
  })
  const { created: mcpCreated } = await writeMcpServerEntry({
    configPath: mcpPath,
    serverName,
    serverBlock,
  })

  return { envUpdated, mcpUpdated: !mcpCreated, envIgnored: ignoredByGit(cwd, '.env.local') }
}
