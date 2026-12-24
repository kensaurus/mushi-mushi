/**
 * FILE: packages/server/src/__tests__/own-server-mail.test.ts
 * PURPOSE: What a mail says about who sent it. Mushi Mushi Cloud's mail has the
 *          email kit's sender block (name, address, contact). A self-hosted
 *          server's mail comes from somebody else, so it names no company, and
 *          the setup emails signed by Mushi Mushi's maker are not sent there.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Some modules read their env while they load.
vi.hoisted(() => { (globalThis as { Deno?: unknown }).Deno ??= { env: { get: () => undefined } } })
const cron = vi.hoisted(() => ({ finish: vi.fn(), fail: vi.fn() }))
const db = vi.hoisted(() => ({ asked: [] as string[] }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({ requireServiceRoleAuth: () => null }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ withSentry: (_: string, h: unknown) => h }))
vi.mock('../../supabase/functions/_shared/telemetry.ts', () => ({ startCronRun: async () => cron }))
vi.mock('../../supabase/functions/_shared/db.ts', () => ({
  getServiceClient: () => ({
    from: (table: string) => {
      db.asked.push(table)
      const q = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: { value: 'true' } }) }
      return q
    },
    auth: { admin: { listUsers: async () => (db.asked.push('users'), { data: { users: [] }, error: null }) } },
  }),
}))

import { renderDocOnKit } from '../../supabase/functions/_shared/email-doc-kit.ts'
import { MAIL_SENDER } from '../../supabase/functions/_shared/kensaurus-spine/mail.ts'
import { buildBudgetAlertEmail, buildQuotaAlertEmail } from '../../supabase/functions/_shared/usage-alert-email.ts'
import { buildReportEmail, buildUnreachableEmail } from '../../supabase/functions/api/routes/production-check.ts'

const CLOUD = { SUPABASE_URL: 'https://dxptnwrhwsqckaftyymj.supabase.co' }
const OWN = { SUPABASE_URL: 'https://abc.supabase.co' }
const MAIL = { RESEND_API_KEY: 'key', RESEND_FROM_EMAIL: 'bugs@example.test', LIFECYCLE_UNSUB_SECRET: 'a-secret-of-enough-length' }
let handler: ((req: Request) => Promise<Response>) | null = null
const server = (env: Record<string, string>) =>
  vi.stubGlobal('Deno', { env: { get: (k: string) => env[k] }, serve: (h: typeof handler) => { handler = h } })

const quota = {
  consoleUrl: 'https://bugs.example.test/admin', projectName: 'Acme', diagnosesUsed: 400, diagnosesLimit: 500, pct: 80,
  planName: 'Builder', spendCapUsd: null, projectId: 'p_1', alertTier: 80 as const,
}
const finding = { severity: 'high' as const, title: 'No https', fix: 'Turn it on', id: 'x', prompt: null }
const mails = () => ({
  quota: buildQuotaAlertEmail(quota),
  budget: buildBudgetAlertEmail('AI budget 80%: Acme', 'Acme has used $40 of $50.\n\n<b>Raise it</b> in Settings.'),
  report: buildReportEmail('shop.example.test', 'c1', { findings: [finding] } as never),
  unreachable: buildUnreachableEmail('shop.example.test', 'c1', 'https://shop.example.test', 'no_answer'),
})
const footer = (text: string) => text.slice(text.lastIndexOf('\n--\n') + 4).trim().split('\n')

beforeEach(() => {
  db.asked = []
  cron.finish.mockClear()
})
afterEach(() => vi.unstubAllGlobals())

describe('mail from a self-hosted server', () => {
  it('names no company, no address, no inbox and none of our other apps', () => {
    server(OWN)
    for (const [name, m] of Object.entries(mails())) {
      const all = m.html + m.text
      for (const fact of Object.values(MAIL_SENDER)) expect(all, `${name}: ${fact}`).not.toContain(fact)
      expect(all, name).not.toMatch(/kensaurus (?:llc|operator)|More from|mailto:/i)
      expect(m.subject, name).not.toMatch(/\n|kensaurus/i)
    }
  })

  it('ends with one line that says why it came', () => {
    server(OWN)
    const m = mails()
    expect(footer(m.quota.text)).toEqual(['You get this because you are an owner of the team Acme.'])
    expect(footer(m.budget.text)).toEqual(['Your Mushi Mushi server sent this email.'])
    expect(footer(m.report.text)).toHaveLength(1)
    expect(footer(m.report.text)[0]).toMatch(/^You asked for this email/)
    expect(footer(m.unreachable.text)[0]).toMatch(/^You asked for this email/)
  })

  it('says the same things as the hosted mail, and escapes them', () => {
    server(OWN)
    const m = mails()
    expect(m.quota.subject).toBe("Acme has used 80% of this month's diagnoses")
    expect(m.quota.text).toContain('Your team has used 400 of 500 diagnoses this month (80%).')
    expect(m.quota.text).toContain('You have not set a cap')
    expect(m.quota.html).toContain('href="https://bugs.example.test/admin/billing?project=p_1"')
    expect(m.budget.html).toContain('&lt;b&gt;Raise it&lt;/b&gt;')
    expect(m.report.text).toContain('[Fix first] No https')
  })

  it('works with a console on plain http, as on a home network', () => {
    server(OWN)
    expect(buildQuotaAlertEmail({ ...quota, consoleUrl: 'http://192.168.1.20:8080' }).html).toContain('href="http://192.168.1.20:8080/billing?project=p_1"')
  })
})

describe('the site check report from a self-hosted server', () => {
  const eight = Array.from({ length: 8 }, (_, i) => ({ ...finding, title: `Finding ${i + 1}` }))
  const reports = () => ({
    found: buildReportEmail('shop.example.test', 'c1', { findings: eight } as never),
    passed: buildReportEmail('shop.example.test', 'c1', { findings: [] }),
    unreachable: mails().unreachable,
  })

  it('does not ask the reader to sign up with Mushi Mushi Cloud', () => {
    for (const env of [OWN, { ...OWN, MUSHI_PUBLIC_ORIGIN: 'https://bugs.example.test' }]) {
      server(env)
      for (const [name, m] of Object.entries(reports())) expect(m.html + m.text, name).not.toMatch(/signup|Set up Mushi|free for three apps/i)
    }
  })

  it('links to no report page when the server has none, and lists every finding instead', () => {
    for (const env of [OWN, { ...OWN, MUSHI_PUBLIC_ORIGIN: 'not an address' }]) {
      server(env)
      const m = reports()
      for (const [name, r] of Object.entries(m)) expect(r.html + r.text, name).not.toMatch(/docs\/check|full report|kensaur\.us/i)
      expect(m.found.text).toContain('Finding 8')
      expect(m.found.text).not.toMatch(/And \d+ more/)
    }
  })

  it('links to its own report page once the server has a public address', () => {
    server({ ...OWN, MUSHI_PUBLIC_ORIGIN: 'https://bugs.example.test' })
    const m = reports()
    for (const [name, r] of Object.entries(m)) expect(r.text, name).toContain('https://bugs.example.test/mushi-mushi/docs/check?id=c1')
    expect(m.unreachable.text).toContain('https://bugs.example.test/mushi-mushi/docs/check?url=')
    expect(m.found.text).toContain('And 3 more in the full report.')
  })
})

describe('mail from Mushi Mushi Cloud', () => {
  it('keeps the kit and its sender block', () => {
    server(CLOUD)
    for (const [name, m] of Object.entries(mails())) {
      for (const fact of Object.values(MAIL_SENDER)) expect(m.text, `${name}: ${fact}`).toContain(fact)
    }
    expect(mails().report.text).toContain('https://mushi.kensaur.us/signup?src=check-email&check=c1')
    expect(mails().report.text).toContain('https://kensaur.us/mushi-mushi/docs/check?id=c1')
    server({ ...OWN, MUSHI_INSTANCE_MODE: 'hosted' })
    expect(mails().quota.text).toContain(MAIL_SENDER.legalNameEn)
    const doc = { preheader: 'p', heading: 'h', blocks: [], footer: [] }
    expect(renderDocOnKit(doc, { subject: 's', campaign: 'c' }).text).toContain('More from KENSAURUS')
  })
})

describe('the setup emails', () => {
  const tick = async (env: Record<string, string>) => {
    server({ ...env, ...MAIL })
    vi.resetModules()
    await import('../../supabase/functions/lifecycle-emails/index.ts')
    return (await (await handler!(new Request('https://x.test', { method: 'POST' }))).json()) as { data: Record<string, unknown> }
  }

  it('are not sent from a self-hosted server, even switched on with a mail sender', async () => {
    expect((await tick(OWN)).data).toEqual({ skipped: 'self_hosted', sent: 0 })
    expect(db.asked).toEqual([])
    expect(cron.finish).toHaveBeenCalledWith({ rowsAffected: 0, metadata: { skipped: 'self_hosted' } })
  })

  it('go on as before on Mushi Mushi Cloud', async () => {
    expect((await tick(CLOUD)).data).toMatchObject({ considered: 0, sent: 0 })
    expect(db.asked).toContain('users')
  })
})
