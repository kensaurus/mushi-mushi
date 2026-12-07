/**
 * Who may close their own account before release flag self_close_account reaches everyone
 * (_shared/account-close-flag.ts): operators and their synthetic test accounts in ring 0, nobody
 * when it is off, everyone after. Any failed read answers no, and only the cached flag row is read
 * from the database.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { accountCloseOpen, ACCOUNT_CLOSE_FLAG } from '../../supabase/functions/_shared/account-close-flag.ts'
import { resetRolloutCache } from '../../supabase/functions/_shared/rollout.ts'
import { RELEASE_FLAGS } from '../../supabase/functions/_shared/rollout-flags.ts'

const OPERATOR = 'a000000a-0000-4000-8000-000000000000'
const TEST_ACCOUNT = 'a000000b-0000-4000-8000-000000000000'
const PERSON = 'a000000c-0000-4000-8000-000000000000'

function db(opts: { stage?: string; flagsError?: boolean; userError?: boolean }) {
  return {
    from(table: string) {
      if (table !== 'release_flags') throw new Error(`no read of ${table}: entitlements runs on every console load`)
      return {
        select: async () =>
          opts.flagsError
            ? { data: null, error: { message: 'down' } }
            : { data: opts.stage ? [{ name: ACCOUNT_CLOSE_FLAG, stage: opts.stage }] : [], error: null },
      }
    },
    auth: {
      admin: {
        getUserById: async (id: string) =>
          opts.userError
            ? { data: { user: null }, error: { message: 'down' } }
            : { data: { user: { id, app_metadata: id === TEST_ACCOUNT ? { synthetic: true } : { provider: 'email' } } }, error: null },
      },
    },
  } as never
}

beforeEach(() => {
  resetRolloutCache()
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: (k: string) => (k === 'MUSHI_OPERATOR_USER_IDS' ? OPERATOR : undefined) } }
})

describe('accountCloseOpen', () => {
  it('ships in ring 0', () => {
    expect(RELEASE_FLAGS.find((f) => f.name === ACCOUNT_CLOSE_FLAG)?.stage).toBe('ring0')
  })

  it('ring 0: operators and their test accounts, nobody else', async () => {
    expect(await accountCloseOpen(db({}), OPERATOR)).toBe(true)
    expect(await accountCloseOpen(db({}), TEST_ACCOUNT)).toBe(true)
    expect(await accountCloseOpen(db({}), PERSON)).toBe(false)
  })

  it('uses the app_metadata the caller already read', async () => {
    expect(await accountCloseOpen(db({ userError: true }), PERSON, { synthetic: true })).toBe(true)
    expect(await accountCloseOpen(db({}), TEST_ACCOUNT, { provider: 'email' })).toBe(false)
    expect(await accountCloseOpen(db({}), TEST_ACCOUNT, null)).toBe(false)
  })

  it('everyone once the operator moves the flag, nobody when it is off', async () => {
    expect(await accountCloseOpen(db({ stage: 'everyone' }), PERSON)).toBe(true)
    resetRolloutCache()
    expect(await accountCloseOpen(db({ stage: 'off' }), OPERATOR)).toBe(false)
  })

  it('a failed read answers no', async () => {
    expect(await accountCloseOpen(db({ flagsError: true }), OPERATOR)).toBe(false)
    resetRolloutCache()
    expect(await accountCloseOpen(db({ userError: true }), TEST_ACCOUNT)).toBe(false)
  })
})
