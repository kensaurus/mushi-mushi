#!/usr/bin/env node
/**
 * FILE: scripts/check-chart-axis.mjs
 * PURPOSE: Run the chart-axis browser regression as its own command.
 *
 * OVERVIEW:
 * - Runs the admin vitest file that measures marks against axis ticks
 * - Sets MUSHI_ADMIN_BROWSER_TESTS so a missing browser fails with a setup message
 * - Starts vitest through Node, so the command does not spawn pnpm.cmd
 *
 * DEPENDENCIES:
 * - Node, and vitest installed for @mushi-mushi/admin
 *
 * USAGE:
 * - pnpm check:chart-axis
 * - MUSHI_ADMIN_BROWSER_CHANNEL=chrome pnpm check:chart-axis
 *
 * NOTES:
 * - pnpm check:page-layout does not run this. A route filter or --json on that
 *   command does not change this check.
 */

import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const ADMIN = join(ROOT, 'apps/admin')
const TEST_FILE = 'src/components/charts/chartPlotAxisAlignment.test.tsx'

/** Path of the vitest CLI inside its package directory. */
export function vitestBinFromPackage(pkg, pkgDir) {
  const bin = pkg && pkg.bin
  const rel = typeof bin === 'string' ? bin : bin && bin.vitest
  if (typeof rel !== 'string' || rel.length === 0) {
    throw new Error('vitest package has no bin entry')
  }
  return join(pkgDir, rel)
}

/**
 * The process that runs the browser regression.
 * command is Node. args point at vitest's JavaScript bin and this test file.
 */
export function chartAxisTestLaunch({ env, vitestBin, cwd }) {
  return {
    command: process.execPath,
    args: [vitestBin, 'run', TEST_FILE],
    cwd,
    env: { ...env, MUSHI_ADMIN_BROWSER_TESTS: '1' },
  }
}

export function resolveVitestBin() {
  // A package name here is an unlisted root dependency. The admin install
  // links vitest next to the app, and that path is the one this command runs.
  const pkgPath = join(ADMIN, 'node_modules/vitest/package.json')
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'))
  return vitestBinFromPackage(pkg, dirname(pkgPath))
}

function main() {
  const launch = chartAxisTestLaunch({
    env: process.env,
    vitestBin: resolveVitestBin(),
    cwd: ADMIN,
  })
  const child = spawn(launch.command, launch.args, {
    cwd: launch.cwd,
    env: launch.env,
    stdio: 'inherit',
  })
  child.on('exit', (code, signal) => {
    if (signal) process.exit(1)
    process.exit(code ?? 1)
  })
  child.on('error', (err) => {
    console.error(err instanceof Error ? err.message : String(err))
    process.exit(1)
  })
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main()
}
