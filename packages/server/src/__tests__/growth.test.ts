/** The helper that tells a slow pattern from a slow machine (__stubs__/growth.ts). */
import { expect, it } from 'vitest'
import { expectSteadyGrowth } from './__stubs__/growth.ts'

const search = (pattern: RegExp, length: number) => expectSteadyGrowth((times) => {
  const text = 'a'.repeat(length * times)
  return () => pattern.test(text)
})

it('fails a pattern that starts again at every character', async () => {
  await expect(search(/a+b/, 5_000)).rejects.toThrow(/four times the text/)
})

it('passes a pattern that reads the text once, short or long', async () => {
  await search(/[bc]/, 20_000)
  await search(/[bc]/, 20_000_000)
})
