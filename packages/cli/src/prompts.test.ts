import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const clack = vi.hoisted(() => {
  const spin = { start: vi.fn(), stop: vi.fn(), message: vi.fn() }
  return { select: vi.fn(async () => 'picked\u0007'), text: vi.fn(), confirm: vi.fn(), password: vi.fn(), note: vi.fn(), intro: vi.fn(), outro: vi.fn(), cancel: vi.fn(), isCancel: vi.fn(), log: { message: vi.fn(), info: vi.fn(), success: vi.fn(), step: vi.fn(), warn: vi.fn(), error: vi.fn() }, spinner: () => spin, spin }
})
vi.mock('@clack/prompts', () => clack)
const p = await import('./prompts.js')

describe('prompts', () => {
  const tty = process.stdout.isTTY
  beforeEach(() => {
    vi.clearAllMocks()
    process.stdout.isTTY = true
  })
  afterEach(() => {
    process.stdout.isTTY = tty
  })

  it('cleans the shown text and gives back the value unchanged', async () => {
    const answer = await p.select({ message: 'Which\u001b[2K app?', options: [{ value: 'id\u0007', label: 'My\u202e app', hint: 'a\u009bKb' }] })
    expect(clack.select).toHaveBeenCalledWith({ message: 'Which app?', options: [{ value: 'id\u0007', label: 'My app', hint: 'ab' }] })
    expect(answer).toBe('picked\u0007')
  })

  it('cleans log lines, notes and the spinner', () => {
    p.log.warn('a\u001b[1Ab')
    p.note('n\u0007', 't\u0007')
    p.spinner().stop('Key works for My\u001b[2K app')
    expect(clack.log.warn).toHaveBeenCalledWith('ab')
    expect(clack.note).toHaveBeenCalledWith('n', 't')
    expect(clack.spin.stop).toHaveBeenCalledWith('Key works for My app')
  })

  it('without a terminal a step is one plain line and nothing is drawn', () => {
    process.stdout.isTTY = false
    const written: string[] = []
    const out = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => (written.push(String(chunk)), true))
    const log = vi.spyOn(console, 'log').mockImplementation((line) => void written.push(`${line}\n`))
    const install = p.spinner()
    install.start('Installing…')
    install.stop('Installed My\u001b[2K app')
    const scan = p.spinner()
    scan.start('Scanning…')
    scan.stop()
    out.mockRestore()
    log.mockRestore()
    expect(written.join('')).toBe('Installed My app\nScanning…\n')
    expect(clack.spin.start).not.toHaveBeenCalled()
  })
})
