import { describe, expect, it } from 'vitest'
import { meterTone, moveAccount, payingSentence, resetLabel, routingDraft, usageText, workerAccounts, type WorkerAccount } from './whoPays'

const NOW = Date.parse('2026-12-04T09:00:00Z')
const acct = (o: Partial<WorkerAccount>): WorkerAccount => ({ id: 'main', email: null, state: 'ready', first: 10, other: 10, total: null, resetAt: null, onDemand: null, plan: null, readAgeSec: 60, readError: null, running: 0, ...o })

describe('who pays (ADR 0108)', () => {
  it('reads only well-formed accounts from the status', () => {
    expect(workerAccounts({ accounts: [{ id: 'main', state: 'ready', first: 5 }, { id: 'x', state: 'rich' }, 'junk'] }).map((a) => a.id)).toEqual(['main'])
    expect(workerAccounts({})).toEqual([])
  })

  it('keeps the saved order and adds accounts the owner never set, numbered 1..n', () => {
    const accounts = [acct({ id: 'main' }), acct({ id: 'spare' }), acct({ id: 'new' })]
    const draft = routingDraft(accounts, { paused: false, allowUnmetered: true, accounts: [{ id: 'spare', priority: 3, enabled: false, capFirst: 90, capOther: 90 }, { id: 'gone', priority: 1, enabled: true, capFirst: 98, capOther: 98 }] })
    expect(draft.accounts.map((e) => [e.id, e.priority, e.enabled])).toEqual([['spare', 1, false], ['main', 2, true], ['new', 3, true]])
    expect(draft.allowUnmetered).toBe(true)
    expect(moveAccount(draft, 'new', -1).accounts.map((e) => e.id)).toEqual(['spare', 'new', 'main'])
    expect(moveAccount(draft, 'spare', -1)).toBe(draft)
  })

  it('one sentence: who pays, who is next, and why nothing runs', () => {
    const r = routingDraft([acct({ id: 'main' }), acct({ id: 'spare' })], null)
    expect(payingSentence([acct({ id: 'main', running: 2 }), acct({ id: 'spare' })], r, null)).toBe('Paying now: main (2 runs). Next run goes to main, then spare.')
    const why = 'No Cursor account can take a run: main is at its cap; spare is spent.'
    expect(payingSentence([acct({ id: 'main', first: 99 , state: 'ready' }), acct({ id: 'spare', state: 'spent' })], { ...r, accounts: r.accounts.map((e) => ({ ...e, enabled: e.id !== 'main' })) }, why)).toBe(`${why} Spent: spare.`)
    expect(payingSentence([acct({})], { ...r, paused: true }, null)).toMatch(/Every Cursor account on this machine is stopped/)
  })

  it('meters, resets and colours in plain words', () => {
    expect(usageText(acct({ first: 71.4, other: 9 }))).toBe("Cursor's models 71% used · Other models 9% used")
    expect(usageText(acct({ first: null, other: null, total: 40 }))).toBe('40% of the plan used')
    expect(usageText(acct({ first: null, other: null, readError: 'refused' }))).toBe('usage not read: Cursor refused the key')
    expect(resetLabel('2026-12-31T07:38:00Z', NOW)).toBe('resets in 27 days (Dec 31)')
    expect(resetLabel('2026-12-04T14:00:00Z', NOW)).toBe('resets in 5 h')
    expect(resetLabel(null, NOW)).toBe('reset date not read')
    expect([meterTone(99, 98), meterTone(90, 98), meterTone(20, 98), meterTone(null, 98)]).toEqual(['danger', 'warn', 'ok', 'neutral'])
  })
})
