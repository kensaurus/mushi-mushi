/**
 * FILE: scripts/check-chart-axis.test.mjs
 * PURPOSE: The chart-axis command runs vitest under Node with the browser check on.
 *
 * OVERVIEW:
 * - The launch uses Node and vitest's JavaScript bin
 * - MUSHI_ADMIN_BROWSER_TESTS is set, so a missing browser fails instead of skipping
 * - The command does not call pnpm or pnpm.cmd
 *
 * USAGE:
 * - node --test scripts/check-chart-axis.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sep } from 'node:path'
import { chartAxisTestLaunch, vitestBinFromPackage } from './check-chart-axis.mjs'

test('the chart axis command runs vitest under node with the browser check requested', () => {
  const launch = chartAxisTestLaunch({
    env: { PATH: '/usr/bin', MUSHI_ADMIN_BROWSER_CHANNEL: 'chrome' },
    vitestBin: '/repo/node_modules/vitest/vitest.mjs',
    cwd: '/repo/apps/admin',
  })
  assert.equal(launch.command, process.execPath)
  assert.deepEqual(launch.args, [
    '/repo/node_modules/vitest/vitest.mjs',
    'run',
    'src/components/charts/chartPlotAxisAlignment.test.tsx',
  ])
  assert.equal(launch.env.MUSHI_ADMIN_BROWSER_TESTS, '1')
  assert.equal(launch.env.MUSHI_ADMIN_BROWSER_CHANNEL, 'chrome')
  assert.equal(launch.env.PATH, '/usr/bin')
  assert.equal(launch.cwd, '/repo/apps/admin')
  assert.equal(/pnpm/i.test(launch.command), false)
  assert.equal(launch.args.some((arg) => /pnpm/i.test(arg)), false)
})

test('the vitest bin comes from the package bin field', () => {
  assert.equal(
    vitestBinFromPackage({ bin: { vitest: 'vitest.mjs' } }, '/pkg'),
    `/pkg${sep}vitest.mjs`,
  )
  assert.equal(
    vitestBinFromPackage({ bin: './vitest.mjs' }, '/pkg'),
    `/pkg${sep}vitest.mjs`,
  )
  assert.throws(() => vitestBinFromPackage({}, '/pkg'), /no bin entry/)
  assert.throws(() => vitestBinFromPackage({ bin: { vitest: '' } }, '/pkg'), /no bin entry/)
})
