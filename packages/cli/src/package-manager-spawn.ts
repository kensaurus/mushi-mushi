/**
 * FILE: packages/cli/src/package-manager-spawn.ts
 * PURPOSE: How to start npm, pnpm, yarn or bun without a shell. Shared by the
 *          setup wizard (init.ts) and the local worker (commands/work.ts).
 */

import { win32 } from 'node:path'

/**
 * Where each package manager's own program sits beside node.exe or in a PATH
 * folder (npm's bundle, a global install, corepack). pnpm 12 ships only
 * pnpm.mjs; older versions ship pnpm.cjs.
 */
const WINDOWS_PM_SCRIPTS: Record<string, readonly string[]> = {
  npm: ['node_modules/npm/bin/npm-cli.js'],
  pnpm: ['node_modules/pnpm/bin/pnpm.mjs', 'node_modules/pnpm/bin/pnpm.cjs', 'node_modules/corepack/dist/pnpm.js'],
  yarn: ['node_modules/yarn/bin/yarn.js', 'node_modules/corepack/dist/yarn.js'],
  bun: ['node_modules/bun/bin/bun.exe'],
}

/**
 * On Windows pnpm, npm and yarn are `.cmd` shims, which spawn() cannot start
 * without a shell: every install failed with `spawn pnpm ENOENT` (2026-11-11)
 * or `spawn EINVAL`. Run the package manager's own script with this Node
 * instead, never through cmd.exe: a shell anywhere in runProc made CodeQL
 * treat every git argument as shell input (alerts 417-420). Null when no
 * script is found; the caller decides what a missing package manager means.
 *
 * Beside node.exe first, then each PATH folder: `npm i -g pnpm` puts pnpm in
 * %APPDATA%\npm (on PATH, not beside node.exe), so the worker found no pnpm
 * and pnpm repos ran with no dependencies (2026-11-20). A standalone
 * `pnpm.exe` on PATH starts directly.
 */
export function windowsInstaller(cmd: [string, string[]], platform: NodeJS.Platform, nodeExe: string, hasFile: (path: string) => boolean, pathDirs: readonly string[] = []): [string, string[]] | null {
  if (platform !== 'win32') return cmd
  // Windows path rules whatever the host: the tests run this on Linux too.
  const dirs = [win32.dirname(nodeExe), ...pathDirs.map((d) => d.trim().replace(/^"|"$/g, '')).filter(Boolean)]
  for (const dir of dirs) {
    const script = (WINDOWS_PM_SCRIPTS[cmd[0]] ?? []).map((rel) => win32.join(dir, rel)).find((p) => hasFile(p))
    if (script) return script.endsWith('.exe') ? [script, cmd[1]] : [nodeExe, [script, ...cmd[1]]]
    const exe = win32.join(dir, `${cmd[0]}.exe`)
    if (hasFile(exe)) return [exe, cmd[1]]
  }
  return null
}
