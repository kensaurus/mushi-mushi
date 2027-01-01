import { afterEach, describe, expect, it, vi } from 'vitest'
import { MushiCliError, unreachable } from './errors.js'
import { runWizardBin } from './wizard-bin.js'

const failure = vi.hoisted(() => ({ with: null as Error | null }))
vi.mock('./init.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  runInit: async () => { throw failure.with },
}))

afterEach(() => { vi.restoreAllMocks() })

/** What `npx mushi-mushi` prints when the wizard stops, and its exit code. */
async function stopped(err: Error): Promise<{ text: string; exit: unknown }> {
  failure.with = err
  let text = ''
  vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => { text += String(chunk); return true })
  const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never)
  await runWizardBin(['--yes'], { bin: 'mushi-mushi', version: '0.0.0', usage: '' })
  return { text, exit: exit.mock.calls[0]?.[0] }
}

describe('a wizard that stops', () => {
  it('says what to do about a failure it knows, not to report a bug', async () => {
    const { text, exit } = await stopped(new MushiCliError('E_AUTH_INVALID', 'The key was not accepted.', 'sign in with the browser'))
    expect(text).toContain('mushi-mushi: The key was not accepted.\n  → fix: sign in with the browser')
    expect(text).not.toContain('report it')
    expect(exit).toBe(1)
  })

  it('without a connection says that, and not that it may be a bug', async () => {
    const { text, exit } = await stopped(unreachable(new TypeError('fetch failed')))
    expect(text).toBe('\nmushi-mushi: Could not reach Mushi Mushi. Check your connection and run the same command again.\n')
    expect(exit).toBe(1)
  })

  it('asks for a report of one it does not know', async () => {
    expect((await stopped(new Error('boom'))).text).toContain('If this is a bug, please report it')
  })
})
