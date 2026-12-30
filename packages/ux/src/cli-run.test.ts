// SPDX-License-Identifier: MIT
/** The whole command, as typed: an app that is not running is named at once, with exit code 1 and no stack. */
import { createServer } from 'node:net'
import { afterEach, expect, it, vi } from 'vitest'
// Loaded with the file, so the test's own time is only the command's.
import './clips.js'
import './dashboard.js'
import './explore.js'
import './fresh-eyes.js'
import './loop.js'
import './scorecard.js'
import './upload.js'

const argv = process.argv
afterEach(() => {
  process.argv = argv
  vi.unstubAllEnvs()
  vi.resetModules()
  vi.restoreAllMocks()
})

it('mushi-ux audit on an app that is not running', async () => {
  const server = createServer()
  const port = await new Promise<number>((r) => server.listen(0, '127.0.0.1', () => r((server.address() as { port: number }).port)))
  await new Promise((r) => server.close(r))
  const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never)
  const said = vi.spyOn(console, 'error').mockImplementation(() => undefined)
  process.argv = ['node', 'mushi-ux', 'audit', '--url', `127.0.0.1:${port}`]
  await import('./cli.js')
  await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(1))
  const text = said.mock.calls.flat().join('\n')
  expect(text).toContain(`Nothing is running at http://127.0.0.1:${port}. Start your app first`)
  expect(text).not.toMatch(/\n\s+at /)
})

it.each([['--score'], ['--no-score']])('mushi-ux upload takes %s (the generated iOS workflow passes --score)', async (flag) => {
  for (const k of ['MUSHI_API_KEY', 'MUSHI_PROJECT_ID']) vi.stubEnv(k, '')
  const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never)
  const said = vi.spyOn(console, 'error').mockImplementation(() => undefined)
  const wrote = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
  process.argv = ['node', 'mushi-ux', 'upload', './captures', '--platform', 'ios', flag]
  await import('./cli.js')
  await vi.waitFor(() => expect(exit).toHaveBeenCalled())
  // Past the options: it stops at the missing key, not at the flag.
  expect(wrote.mock.calls.flat().join('')).not.toContain('unknown option')
  expect(exit.mock.calls).toEqual([[1]])
  expect(said.mock.calls.flat().join('\n')).toContain('no key for it was given')
})
