/**
 * React Native asks nobody about rewards: the app does and passes the answer.
 * Nothing is recorded before a yes that names its text; a no is kept.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const store = vi.hoisted(() => new Map<string, string>())
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: async (k: string) => store.get(k) ?? null,
    setItem: async (k: string, v: string) => void store.set(k, v),
  },
}))

import { createRNRewards } from '../rewards'

const submitActivity = vi.fn()
const sendRewardsConsent = vi.fn()
let who: { id: string } | null
let hostJwt: string | null
const settled = () => new Promise((r) => setTimeout(r, 5))
/** One app start. */
const start = () =>
  createRNRewards({ projectId: 'p', person: () => who, client: () => ({ submitActivity, sendRewardsConsent }) as never, hostToken: () => (hostJwt ? Promise.resolve(hostJwt) : undefined) })
async function recorded(r: ReturnType<typeof start>, action = 'lesson') {
  submitActivity.mockClear()
  r.record(action)
  await settled()
  await r.flush(true)
  return submitActivity.mock.calls.map((c) => [c[0], c[1].map((e: { action: string }) => e.action), c[2].consent])
}
const YES = [['ann', ['lesson'], { textVersion: 'v1', how: 'app' }]]

beforeEach(() => {
  store.clear()
  who = { id: 'ann' }
  hostJwt = null
  submitActivity.mockReset().mockResolvedValue({ ok: true, data: { accepted: 1, total: 1 } })
  sendRewardsConsent.mockReset().mockResolvedValue({ ok: true, data: { opted_in: true } })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

describe('the answer about rewards', () => {
  it('nothing is recorded before a yes, or after a yes without its text', async () => {
    const r = start()
    expect(await recorded(r)).toEqual([])
    r.answer(true)
    expect(await recorded(r)).toEqual([])
    r.answer(true, 'v1')
    expect(await recorded(r)).toEqual(YES)
  })

  it('counts after a restart, for that person only', async () => {
    start().answer(true, 'v1')
    await settled()
    expect(JSON.stringify([...store])).not.toContain('ann')
    who = { id: 'bob' }
    expect(await recorded(start())).toEqual([])
    who = { id: 'ann' }
    expect(await recorded(start())).toEqual(YES)
  })

  it('an answer before the sign-in is that of whoever signs in next, once', async () => {
    who = null
    const r = start()
    r.answer(true, 'v1')
    who = { id: 'ann' }
    expect(await recorded(r)).toEqual(YES)
    who = { id: 'bob' }
    expect(await recorded(r)).toEqual([])
  })

  it('a no goes with their reports, also after a restart, and with nobody else\'s', async () => {
    const r = start()
    expect(await r.saidNo()).toBe(false)
    r.answer(false)
    expect(await r.saidNo()).toBe(true)
    await settled()
    expect(await start().saidNo()).toBe(true)
    who = { id: 'bob' }
    expect(await start().saidNo()).toBe(false)
    who = null
    expect(await start().saidNo()).toBe(false)
    who = { id: 'ann' }
    r.answer(true, 'v1')
    expect(await r.saidNo()).toBe(false)
  })

  it('a no given before the sign-in already counts for reports', async () => {
    who = null
    const r = start()
    r.answer(false)
    expect(await r.saidNo()).toBe(true)
  })

  it('a no drops what waits', async () => {
    const r = start()
    r.answer(true, 'v1')
    r.record('waiting')
    await settled()
    r.answer(false)
    await r.flush(true)
    expect(submitActivity).not.toHaveBeenCalled()
    expect(sendRewardsConsent).toHaveBeenLastCalledWith('ann', false, { consent: undefined, hostJwt: undefined })
  })

  it('after a sign-out a yes is gone and a no is not', async () => {
    const r = start()
    r.answer(true, 'v1')
    r.forget()
    await vi.waitFor(() => expect(store.get('@mushi:rewards:p')).toBe(''))
    r.answer(false)
    await settled()
    const no = store.get('@mushi:rewards:p')
    r.forget()
    await settled()
    expect(store.get('@mushi:rewards:p')).toBe(no)
  })

  it.each([['loaded', true], ['not read yet', false]])('the next person may answer right after a sign-out (last answer %s)', async (_, loaded) => {
    start().answer(true, 'v1')
    await settled()
    const r = start()
    if (loaded) expect(await recorded(r)).toEqual(YES)
    sendRewardsConsent.mockClear()
    who = { id: 'bob' }
    r.forget()
    r.answer(false)
    await settled()
    expect(sendRewardsConsent.mock.calls.map((c) => [c[0], c[1]])).toEqual([['bob', false]])
    expect(JSON.parse(store.get('@mushi:rewards:p')!)).not.toHaveProperty('v')
    r.answer(true, 'v2')
    expect(await recorded(r)).toEqual([['bob', ['lesson'], { textVersion: 'v2', how: 'app' }]])
  })

  it('a sign-out before the stored yes was read still drops it', async () => {
    start().answer(true, 'v1')
    await settled()
    const r = start()
    r.forget()
    expect(await recorded(r)).toEqual([])
    expect(store.get('@mushi:rewards:p')).toBe('')
  })

  it('activity carries the proof of the person, and waits when the network fails', async () => {
    hostJwt = 'signed-by-the-app'
    const r = start()
    r.answer(true, 'v1')
    submitActivity.mockResolvedValue({ ok: false, error: { code: 'NETWORK_ERROR', message: '' } })
    expect(await recorded(r, 'one')).toHaveLength(1)
    expect(submitActivity.mock.calls[0]![2].hostJwt).toBe(hostJwt)
    expect((await recorded(r, 'two'))[0]![1]).toEqual(['one', 'two'])
  })

  it('a no on another device stops this one', async () => {
    const r = start()
    r.answer(true, 'v1')
    submitActivity.mockResolvedValue({ ok: true, data: { accepted: 0, total: 1, reason: 'declined' } })
    expect(await recorded(r)).toHaveLength(1)
    expect(await recorded(r)).toEqual([])
  })

  it('is sent again until the server took it, also when activity is off', async () => {
    sendRewardsConsent.mockResolvedValueOnce({ ok: false, error: { code: 'NETWORK_ERROR', message: '' } })
    start().answer(false)
    await settled()
    const later = start()
    await later.flush(false)
    await later.flush(false)
    expect(sendRewardsConsent).toHaveBeenCalledTimes(2)
  })
})
