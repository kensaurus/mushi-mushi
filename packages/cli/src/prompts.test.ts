import { beforeEach, describe, expect, it, vi } from 'vitest'

const clack = vi.hoisted(() => {
  const spin = { start: vi.fn(), stop: vi.fn(), message: vi.fn() }
  return { select: vi.fn(async () => 'picked\u0007'), text: vi.fn(), confirm: vi.fn(), password: vi.fn(), note: vi.fn(), intro: vi.fn(), outro: vi.fn(), cancel: vi.fn(), isCancel: vi.fn(), log: { message: vi.fn(), info: vi.fn(), success: vi.fn(), step: vi.fn(), warn: vi.fn(), error: vi.fn() }, spinner: () => spin, spin }
})
vi.mock('@clack/prompts', () => clack)
const p = await import('./prompts.js')

describe('prompts', () => {
  beforeEach(() => vi.clearAllMocks())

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
})
