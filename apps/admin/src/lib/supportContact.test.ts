/** A self-hosted console never sends its people to the inbox of Mushi Mushi Cloud. */
import { afterEach, describe, expect, it, vi } from 'vitest'

const env = vi.hoisted(() => ({ cloud: true }))
vi.mock('./env', () => ({ isCloudMode: () => env.cloud }))

const OURS = 'kensaurus@gmail.com'

/** The addresses are read once when the console loads. */
async function load(cloud: boolean) {
  env.cloud = cloud
  vi.resetModules()
  return {
    ...(await import('./supportContact')),
    ...(await import('./salesContact')),
    ...(await import('./billingErrors')),
  }
}

afterEach(() => { env.cloud = true })

describe('who a person in need of help writes to', () => {
  it('on Mushi Mushi Cloud: the product inbox', async () => {
    const m = await load(true)
    expect(m.supportEmail()).toBe(OURS)
    expect(m.supportHref(OURS, 'a b')).toBe(`mailto:${OURS}?subject=a%20b`)
    expect(m.ENTERPRISE_CONTACT).toContain(`mailto:${OURS}`)
    expect(m.describeBillingError({ code: 'PLAN_SALES_LED' })).toContain(`Email ${OURS}`)
  })

  it('on a self-hosted server: its own address', async () => {
    const m = await load(false)
    expect(m.supportEmail({ email: ' help@example.test ' })).toBe('help@example.test')
  })

  it('on a self-hosted server without one: the public discussions, also when the server answers with our default', async () => {
    const m = await load(false)
    for (const info of [undefined, null, {}, { email: '' }, { email: OURS }]) expect(m.supportEmail(info)).toBeNull()
    expect(m.supportHref(null, 'x')).toBe(m.COMMUNITY_URL)
    expect(m.ENTERPRISE_CONTACT).toBe(m.COMMUNITY_URL)
    expect(m.describeBillingError({ code: 'PLAN_SALES_LED' })).not.toContain(OURS)
  })
})
