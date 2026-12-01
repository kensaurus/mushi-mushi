import { describe, expect, it } from 'vitest'
import { withDeadline } from './withDeadline'

describe('withDeadline', () => {
  it('passes the value through when the step finishes in time', async () => {
    await expect(withDeadline(Promise.resolve('token'), AbortSignal.timeout(1000))).resolves.toBe('token')
  })

  it('gives up with a TimeoutError when a step never settles (a stalled session lock)', async () => {
    const never = new Promise<string>(() => {})
    await expect(withDeadline(never, AbortSignal.timeout(20))).rejects.toMatchObject({ name: 'TimeoutError' })
  })

  it('rejects at once on a signal that already fired, and is the promise itself without one', async () => {
    const c = new AbortController()
    c.abort(new DOMException('gone', 'TimeoutError'))
    await expect(withDeadline(Promise.resolve(1), c.signal)).rejects.toMatchObject({ name: 'TimeoutError' })
    const p = Promise.resolve(2)
    expect(withDeadline(p, undefined)).toBe(p)
  })
})
