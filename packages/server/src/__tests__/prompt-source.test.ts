/**
 * FILE: packages/server/src/__tests__/prompt-source.test.ts
 * PURPOSE: The copy of a report that the console's "Copy fix prompt" quotes: cleaned like
 *          every other text for a coding agent, and with logs cut without changing the prompt.
 *          The prompts are built with the console's own builder (fixPrompt.ts).
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { buildFixPrompt, buildUrlFixPrompt } from '../../../../apps/admin/src/components/report-detail/fixPrompt.ts'
import { makeFakeDb, type FakeDb, type Row } from './__stubs__/fake-supabase.ts'
import { expectSteadyGrowth } from './__stubs__/growth.ts'
import { growingConsole, longestConsole } from './__stubs__/longest-console.ts'
import { expectNoPerson, withPerson } from './__stubs__/person-in-text.ts'
import { promptSourceOf } from '../../supabase/functions/_shared/prompt-source.ts'
import { reportForModel, textForModel } from '../../supabase/functions/_shared/report-for-model.ts'

const P = '10000000-0000-4000-8000-000000000001'
const R = '20000000-0000-4000-8000-000000000001'

let db: FakeDb
let authMethod: 'jwt' | 'apiKey'
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn(), tagLangfuseTrace: vi.fn() }))
vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const log = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, audit: () => {}, child: () => log }
  return { log, createLogger: () => log }
})
vi.mock('../../supabase/functions/_shared/auth.ts', async (importOriginal) => {
  const pass = async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => {
    c.set('projectId', P)
    c.set('userId', 'owner')
    c.set('authMethod', authMethod)
    await next()
  }
  return { ...(await importOriginal<Record<string, unknown>>()), apiKeyAuth: pass, jwtAuth: pass, adminOrApiKey: () => pass, requireApiKeyScope: () => pass }
})
vi.mock('../../supabase/functions/_shared/background.ts', () => ({ runInBackground: () => {} }))
vi.mock('../../supabase/functions/_shared/rag.ts', async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), getRelevantCode: async () => [] }))
vi.mock('../../supabase/functions/api/shared.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  canAccessReportProject: async () => true,
  userCanAccessProject: async () => ({ allowed: true, role: 'owner' }),
}))

const line = (level: string, message: string) => ({ level, message, timestamp: 1 })
const lines = (n: number, level: string) => Array.from({ length: n }, (_, i) => line(level, `${level} ${i}`))
const request = (status: number, i: number) => ({ method: 'GET', url: `https://shop.example/api/${i}`, status, duration: 5, timestamp: i })
const row = (over: Row = {}): Row => ({
  id: R, project_id: P, status: 'classified', severity: 'high', category: 'bug', confidence: 0.9, source: 'widget', component: 'src/pay/Pay.tsx',
  title: 'Pay does nothing', summary: 'The pay button does nothing.', description: 'I tap pay and nothing happens.',
  stage1_classification: { category: 'bug' }, stage2_partial: null, stage2_model: 'model', reproduction_steps: ['Open pay', 'Tap pay'],
  stage2_analysis: { rootCause: 'The listener in src/pay/Pay.tsx is never bound.', suggestedFix: 'Bind it.' },
  environment: { url: 'https://shop.example/pay', platform: 'Win32', viewport: { width: 800, height: 600 } },
  processing_error: null, app_version: '1.115.0+build.42', sdk_package: '@mushi-mushi/web', sdk_version: '1.37.2', custom_metadata: null,
  console_logs: null, network_logs: null, breadcrumbs: null, ...over,
})
const sample = JSON.parse(readFileSync(resolve(__dirname, '../../../../apps/docs/data/sample-report.json'), 'utf8')) as Row

type Report = Parameters<typeof buildFixPrompt>[0]
const prompts = (r: Row) => {
  const report = r as unknown as Report
  return [buildFixPrompt(report), buildFixPrompt(report, { maxChars: 1_000_000 }), buildUrlFixPrompt(report)]
}
/** The whole row, cleaned, no log cut. */
const whole = (r: Row): Row => ({ ...reportForModel(r), component: textForModel(r.component as string) })
/** The report as the console gets it: the prompt then reads no text from the row itself. */
const sent = (r: Row, copy = promptSourceOf(r)): Row => ({ ...r, prompt_source: copy })

describe('the trimmed copy gives the same prompt as the whole report', () => {
  it.each<[string, Row]>([
    ['the docs sample', sample],
    ['no logs', row()],
    ['six plain lines, which the prompt shows', row({ console_logs: lines(6, 'log') })],
    ['seven plain lines, which it leaves out', row({ console_logs: lines(7, 'log') })],
    ['an error and a warning before 400 plain lines', row({ console_logs: [line('error', 'first'), line('WARNING', 'second'), ...lines(400, 'log')] })],
    ['300 warnings after two errors', row({ console_logs: [line('error', 'old'), line('Fatal', 'older'), ...lines(300, 'warn')] })],
    ['300 errors', row({ console_logs: lines(300, 'error') })],
    ['the longest console', row({ console_logs: longestConsole('ai ') })],
    ['four failed requests before 400 good ones', row({ network_logs: [401, 0, 500, 404, ...Array<number>(400).fill(200)].map(request) })],
    ['a request with an error text and no failure status', row({ network_logs: [{ ...request(200, 1), error: 'aborted' }, ...Array.from({ length: 200 }, (_, i) => request(204, i))] })],
    ['a diagnosis that is still being written', row({ stage2_analysis: null, stage2_partial: { rootCause: 'The listener' } })],
    ['steps only in their own column', row({ reproduction_steps: ['Open the cart'], stage2_analysis: { rootCause: 'The listener is never bound.' } })],
    ['a failed diagnosis', row({ stage2_analysis: null, stage1_classification: null, processing_error: 'timed out', status: 'new' })],
    ['no model read it', row({ stage2_analysis: null, stage1_classification: null, source: 'vuln_watch' })],
    ['an unsure diagnosis', row({ confidence: 0.4 })],
    ['only the first quick check ran', row({ stage2_analysis: null, status: 'new' })],
    ['a setup task', row({ source: 'sdk_health', description: 'Add the SDK to src/main.ts. Done when: it starts.', environment: { packageJson: 'apps/web/package.json' } })],
  ])('%s', (_name, r) => {
    const copy = promptSourceOf(r)
    expect(prompts(sent(r, copy))).toEqual(prompts(whole(r)))
    for (const log of ['console_logs', 'network_logs']) expect((copy[log] as unknown[] | null)?.length ?? 0).toBeLessThanOrEqual(100)
  })

  it('keeps every error and warning, the newest 50 lines and their order', () => {
    const copy = promptSourceOf(row({ console_logs: [line('error', 'first'), line('warn', 'second'), ...lines(400, 'log')] }))
    expect((copy.console_logs as Array<{ message: string }>).map((l) => l.message)).toEqual(['first', 'second', ...Array.from({ length: 50 }, (_, i) => `log ${350 + i}`)])
  })

  it('takes a log with broken entries', () => {
    expect(() => promptSourceOf(row({ console_logs: [null, 'text', {}, ...lines(60, 'log')], network_logs: { not: 'a list' }, custom_metadata: 'x', component: 7 }))).not.toThrow()
  })
})

describe('GET /v1/admin/reports/:id', () => {
  let app: Hono
  beforeAll(async () => {
    ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
    const { registerReportsRoutes } = await import('../../supabase/functions/api/routes/reports.ts')
    app = new Hono()
    registerReportsRoutes(app as never)
  })
  const get = async (r: Row, method: 'jwt' | 'apiKey') => {
    db = makeFakeDb({ reports: [r], report_groups: [] })
    // The route reads one summary with .rpc(…).maybeSingle(), which the stand-in does not have.
    const none = Promise.resolve({ data: null, error: null })
    db.rpc = (() => Object.assign(none, { maybeSingle: () => none })) as unknown as FakeDb['rpc']
    authMethod = method
    const res = await app.request(`/v1/admin/reports/${R}`)
    expect(res.status).toBe(200)
    return ((await res.json()) as { data: Record<string, any> }).data
  }

  it('sends the console a cleaned copy beside the stored text', async () => {
    const texts = ['Pay does nothing.', 'I tap it.', 'Checkout', 'Tap pay.', 'The click is lost.', 'Bind it.', 'pay failed']
    const [title, description, component, step, rootCause, suggestedFix, message] = texts.map(withPerson)
    const stored = row({
      title, summary: title, description, component, reproduction_steps: [step], console_logs: [line('error', message!)],
      stage2_analysis: { rootCause, suggestedFix }, stage2_partial: { rootCause },
      environment: { url: 'https://shop.example/pay?email=jo@shop.example', userName: 'Jo', platform: 'Win32' },
      custom_metadata: { source: 'widget', customer: 'jo@shop.example' },
    })
    const data = await get(stored, 'jwt')
    expect(data).toMatchObject({ title, description, component })
    expectNoPerson(JSON.stringify(data.prompt_source), ...texts)
    expectNoPerson(prompts(sent(stored, data.prompt_source))[1]!, ...texts)
    expect(data.prompt_source.custom_metadata).toEqual({ source: 'widget' })
    expect(data.prompt_source).toMatchObject({ app_version: '1.115.0+build.42', sdk_version: '1.37.2', severity: 'high' })
  })

  it('sends an agent no second copy', async () => {
    expect(await get(row(), 'apiKey')).not.toHaveProperty('prompt_source')
  })

  it.each(['a', 'ai ', '1 '])('stays quick on the longest console log a report can hold (%j)', async (unit) => {
    const data = await get(row({ console_logs: longestConsole(unit) }), 'jwt')
    expect(data.prompt_source.console_logs).toHaveLength(100)
    await expectSteadyGrowth((times) => {
      const stored = row({ console_logs: growingConsole(unit, times) })
      return () => get(stored, 'jwt')
    })
  })
})
