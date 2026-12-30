/**
 * FILE: native-playbook-wiring.test.ts
 * PURPOSE: The known native error playbook reaches every prompt that
 *          diagnoses or fixes a report (ADR 0086 decision 7), shown on a
 *          report shaped like glot.it's GLOT-IT-EC: a Sentry error titled
 *          "Something went wrong" whose only code is `code: 10` in the event
 *          extra, in an app with an open native_config report.
 *          - nativePlaybookForReport: Stage 1 and the fix prompts may quote
 *            the matched words, Stage 2 never does; both name the open
 *            native_config report as step 1. An ordinary report costs no
 *            findings read; a native_config report gets no section.
 *          - The fix packet (report page, MCP, `mushi fix`) carries it, read
 *            from a row that selected fewer columns.
 *          - fast-filter, classify-report and fix-worker pass it into their
 *            prompts (source pins: those handlers start Deno.serve on import).
 *          The local worker's claim is covered in work-routes.test.ts.
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'
import { expectNoPerson } from './__stubs__/person-in-text.ts'
import { nativePlaybookText } from '../../supabase/functions/_shared/native-error-playbook.ts'
import { playbookSource } from '../../supabase/functions/_shared/native-playbook.ts'
import { reportForModel } from '../../supabase/functions/_shared/report-for-model.ts'

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => null }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({
  adminOrApiKey: () => async (_c: unknown, next: () => Promise<void>) => next(),
  jwtAuth: async (_c: unknown, next: () => Promise<void>) => next(),
}))
vi.mock('../../supabase/functions/_shared/rag.ts', () => ({ getRelevantCode: async () => [] }))
vi.mock('../../supabase/functions/_shared/knowledge-graph.ts', () => ({ getBlastRadius: async () => [] }))

let nc: typeof import('../../supabase/functions/_shared/native-config-db.ts')
let ctxRoutes: typeof import('../../supabase/functions/api/routes/report-agent-context.ts')

beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: (k: string) => process.env[k] } }
  nc = await import('../../supabase/functions/_shared/native-config-db.ts')
  ctxRoutes = await import('../../supabase/functions/api/routes/report-agent-context.ts')
})

const P = '1000000d-0000-4000-8000-000000000000'
const EC = '2000000d-0000-4000-8000-000000000000'
const NC = '3000000d-0000-4000-8000-000000000000'
const PLAIN = '4000000d-0000-4000-8000-000000000000'

/** As sentry-ingest writes a GLOT-IT-EC-like issue (values scrubbed). */
const SENTRY_EC = {
  id: EC,
  project_id: P,
  source: 'sentry',
  status: 'classified',
  summary: 'Google sign-in fails on Android',
  description: 'Error: Something went wrong\n\nWhere: feature=google-signin\n\nEvent extra:\nbridge: sign-in-dead-end\ncode: 10\nfallbackError: Google sign-in is not available right now',
  console_logs: [{ level: 'error', message: 'Error: Something went wrong', stack: 'at win.androidBridge.onmessage\nat returnResult', timestamp: 0 }],
  environment: { platform: 'javascript' },
  stage2_analysis: { rootCause: 'unknown', suggestedFix: null },
  confidence: 0.6,
}

const OPEN_NATIVE_CONFIG = {
  id: NC,
  project_id: P,
  source: 'native_config',
  status: 'classified',
  summary: 'Android GoogleAuth ignores serverClientId in capacitor.config.ts: the plugin reads androidClientId or clientId, not serverClientId',
  description: 'Your capacitor.config.ts sets `plugins.GoogleAuth.serverClientId` (line 172)…',
  console_logs: null,
  environment: { source: 'native-config', pluginId: 'GoogleAuth', key: 'serverClientId', platforms: ['android'], configPath: 'capacitor.config.ts' },
  parent_report_id: null,
}

const PLAIN_REPORT = { id: PLAIN, project_id: P, source: 'widget', status: 'classified', summary: 'Checkout button does nothing', description: 'I click checkout and nothing happens', console_logs: [{ level: 'error', message: 'TypeError: x is undefined' }] }

const STEP_1 = `1. Code: Mushi Mushi's native config check already found the likely cause: on Android, GoogleAuth never reads the config key serverClientId (report ${NC}). Fix that first.`

function seed(): FakeDb {
  return makeFakeDb({ reports: [{ ...SENTRY_EC }, { ...OPEN_NATIVE_CONFIG }, { ...PLAIN_REPORT }] } as never, { autoId: true })
}

describe('nativePlaybookForReport on a GLOT-IT-EC-shaped Sentry report', () => {
  it('Stage 1 and the fix prompts: DEVELOPER_ERROR, the matched words, the open native_config report first', async () => {
    const section = await nc.nativePlaybookForReport(seed() as never, SENTRY_EC, { quoteEvidence: true })
    expect(section).toContain('## Known native error (Mushi Mushi playbook')
    expect(section).toContain('Google Sign-In on Android: DEVELOPER_ERROR (ApiException 10)')
    expect(section).toContain('Matched: "code: 10"')
    expect(section.split('\n').find((l) => /^1\. /.test(l))).toBe(STEP_1)
  })

  it('Stage 2: the same checks and finding, nothing quoted from the report', async () => {
    const section = await nc.nativePlaybookForReport(seed() as never, SENTRY_EC, { quoteEvidence: false })
    expect(section).toContain(STEP_1)
    expect(section).not.toContain('Matched: "')
    expect(section).not.toContain('sign-in-dead-end')
    expect(section).not.toContain(OPEN_NATIVE_CONFIG.summary)
  })

  it('an ordinary report gets nothing and reads no findings; a native_config report gets nothing', async () => {
    const db = seed()
    const from = vi.spyOn(db as unknown as { from: (t: string) => unknown }, 'from')
    expect(await nc.nativePlaybookForReport(db as never, PLAIN_REPORT, { quoteEvidence: true })).toBe('')
    expect(from).not.toHaveBeenCalled()
    expect(await nc.nativePlaybookForReport(db as never, OPEN_NATIVE_CONFIG, { quoteEvidence: true })).toBe('')
  })

  it('gets only the cleaned texts a match reads, not the whole log', () => {
    const line = (i: number) => ({ message: `line ${i} for jo@shop.example`, stack: 'at a.js:1:2' })
    const row = { id: 'r', project_id: 'p', source: 'web', summary: 'S', description: 'Mail jo@shop.example', environment: { url: 'x' }, network_logs: [{ url: 'x' }], console_logs: Array.from({ length: 500 }, (_, i) => line(i)) }
    const read = playbookSource(row)
    expect(Object.keys(read).sort()).toEqual(['console_logs', 'description', 'id', 'project_id', 'source', 'summary'])
    expectNoPerson(JSON.stringify(read))
    expect(nativePlaybookText(read)).toBe(nativePlaybookText(reportForModel(row)))
    expect(read.console_logs).toHaveLength(20)
    expect(playbookSource({ id: 'r' })).toEqual({ id: 'r' })
  })

  it('reads the text again for a row that selected fewer columns', async () => {
    const section = await nc.nativePlaybookForReport(seed() as never, { id: EC, project_id: P, summary: SENTRY_EC.summary }, { quoteEvidence: true })
    expect(section).toContain(STEP_1)
  })
})

describe('the fix packet (report page, MCP, mushi fix)', () => {
  it('carries the playbook and the open native_config report, before the task', async () => {
    // The columns buildReportFixPacket's route selects: no description, no console_logs.
    const row = { id: EC, project_id: P, status: 'classified', severity: 'high', category: 'bug', component: null, summary: SENTRY_EC.summary, confidence: 0.6, stage2_analysis: SENTRY_EC.stage2_analysis, reproduction_steps: null, bug_ontology_tags: null, screenshot_url: null }
    const { fixPacket } = await ctxRoutes.buildReportFixPacket(seed() as never, row, null)
    expect(fixPacket).toContain('Google Sign-In on Android: DEVELOPER_ERROR (ApiException 10)')
    expect(fixPacket).toContain(STEP_1)
    expect(fixPacket!.indexOf('## Known native error')).toBeLessThan(fixPacket!.indexOf('## Your task'))
  })

  it('quotes the cleaned words, and its own text stays word for word', async () => {
    const said = (who: string) => ({ ...SENTRY_EC, description: `Build stopped: google-services.json of ${who} is missing` })
    const section = async (who: string) => {
      const { fixPacket } = await ctxRoutes.buildReportFixPacket(seed() as never, said(who), null)
      return fixPacket!.slice(fixPacket!.indexOf('## Known native error'), fixPacket!.indexOf('## Your task'))
    }
    const quoted = await section('jo@shop.example, +1 415-555-0134')
    expectNoPerson(quoted)
    expect(quoted).toContain('Matched: "google-services.json of [REDACTED_EMAIL], [REDACTED_PHONE] is missing"')
    expect(quoted.replace('[REDACTED_EMAIL], [REDACTED_PHONE]', 'the app')).toBe(await section('the app'))
  })
})

describe('the diagnosis and fix-worker prompts pass it in', () => {
  const src = (p: string) => readFileSync(resolve(__dirname, '../../supabase/functions', p), 'utf8')

  it('fast-filter (Stage 1) quotes; classify-report (Stage 2) does not', () => {
    // fast-filter's live path and its backfill share one input builder (review r3 P0-1).
    expect(src('fast-filter/index.ts')).toMatch(/await buildStage1Input\(db, projectId, scrubbedReport, /)
    const ff = src('fast-filter/stage1-input.ts')
    expect(ff).toMatch(/const nativePlaybook = await nativePlaybookForReport\(db, \{ \.\.\.scrubbedReport, project_id: projectId \}, \{ quoteEvidence: true \}\)/)
    // The prompts are built in _shared since the prompt builders moved there.
    expect(ff).toContain('buildStage1UserPrompt(scrubbedReport, nativePlaybook)')
    const s1 = src('_shared/stage1-prompt.ts')
    expect(s1).toContain('appDiagnosticsSection(scrubbedReport.custom_metadata)')
    expect(s1).toMatch(/untrustedBlock\('bug_report', report, [^\n]*\)\}\$\{nativePlaybook\}`/)
    const cr = src('classify-report/index.ts')
    expect(cr).toMatch(/const nativePlaybook = await nativePlaybookForReport\(db, \{ \.\.\.scrubbedReport, project_id: projectId \}, \{ quoteEvidence: false \}\)/)
    expect(cr).toMatch(/buildStage2UserPrompt\(\{[^}]*nativePlaybook/)
    expect(src('_shared/stage2-prompt.ts')).toMatch(/\$\{sentryContext\}\$\{nativePlaybook\}/)
  })

  it('fix-worker: the LLM path and the cloud-agent prompt both get it, in the user prompt', () => {
    const fw = src('fix-worker/index.ts')
    // `r` is the cloud prompt's report: the whole fix's, or one bug's of a combined fix.
    expect(fw.match(/await nativePlaybookForReport\(db, (?:report|r), \{ quoteEvidence: true \}\)/g)).toHaveLength(2)
    expect(src('_shared/fix-worker-prompt.ts')).toMatch(/\$\{nativePlaybook \? `\\n\$\{nativePlaybook\.trim\(\)\}\\n` : ''\}\n## Your Task/)
  })
})

describe('api and api-ext read the playbook without the config checker', () => {
  // Their uploads sit at Supabase's size limit (scripts/deploy-edge-function.test.mjs),
  // and the checker chain (config parsing, plugin facts, the npm tarball reader) is ~75 KB.
  const FN = resolve(__dirname, '../../supabase/functions')
  /** Every file a module reaches through relative imports, `import type` included (the upload counts those too). */
  const reach = (entry: string): string[] => {
    const seen = new Set<string>()
    const visit = (abs: string) => {
      if (seen.has(abs)) return
      seen.add(abs)
      for (const m of readFileSync(abs, 'utf8').matchAll(/(?:from|import)\s*\(?\s*'(\.{1,2}\/[^']+\.ts)'/g)) visit(resolve(abs, '..', m[1]))
    }
    visit(resolve(FN, entry))
    return [...seen].map((p) => p.slice(FN.length + 1).replaceAll('\\', '/'))
  }

  it('native-playbook.ts reaches no part of the checker', () => {
    const files = reach('_shared/native-playbook.ts')
    expect(files).toContain('_shared/native-error-playbook.ts')
    expect(files.filter((f) => f.startsWith('_shared/native-config'))).toEqual([])
  })

  it('the fix packet and the local worker claim import the thin reader', () => {
    for (const route of ['api/routes/report-agent-context.ts', 'api/routes/work.ts']) {
      const s = readFileSync(resolve(FN, route), 'utf8')
      expect(s).toMatch(/import \{ nativePlaybookForReport, playbookSource \} from '\.\.\/\.\.\/_shared\/native-playbook\.ts'/)
      expect(s).not.toContain('native-config-db.ts')
    }
  })

  it('native-config-db.ts hands the workers the same reader', async () => {
    const thin = await import('../../supabase/functions/_shared/native-playbook.ts')
    expect(nc.nativePlaybookForReport).toBe(thin.nativePlaybookForReport)
    expect(nc.NATIVE_CONFIG_SOURCE).toBe(thin.NATIVE_CONFIG_SOURCE)
  })
})

describe('api and api-ext read the playbook without the config checker', () => {
  // Their uploads sit at Supabase's size limit (scripts/deploy-edge-function.test.mjs),
  // and the checker chain (config parsing, plugin facts, the npm tarball reader) is ~75 KB.
  const FN = resolve(__dirname, '../../supabase/functions')
  /** Every file a module reaches through relative imports, `import type` included (the upload counts those too). */
  const reach = (entry: string): string[] => {
    const seen = new Set<string>()
    const visit = (abs: string) => {
      if (seen.has(abs)) return
      seen.add(abs)
      for (const m of readFileSync(abs, 'utf8').matchAll(/(?:from|import)\s*\(?\s*'(\.{1,2}\/[^']+\.ts)'/g)) visit(resolve(abs, '..', m[1]))
    }
    visit(resolve(FN, entry))
    return [...seen].map((p) => p.slice(FN.length + 1).replaceAll('\\', '/'))
  }

  it('native-playbook.ts reaches no part of the checker', () => {
    const files = reach('_shared/native-playbook.ts')
    expect(files).toContain('_shared/native-error-playbook.ts')
    expect(files.filter((f) => f.startsWith('_shared/native-config'))).toEqual([])
  })

  it('the fix packet and the local worker claim import the thin reader', () => {
    for (const route of ['api/routes/report-agent-context.ts', 'api/routes/work.ts']) {
      const s = readFileSync(resolve(FN, route), 'utf8')
      expect(s).toMatch(/import \{ nativePlaybookForReport, playbookSource \} from '\.\.\/\.\.\/_shared\/native-playbook\.ts'/)
      expect(s).not.toContain('native-config-db.ts')
    }
  })

  it('native-config-db.ts hands the workers the same reader', async () => {
    const thin = await import('../../supabase/functions/_shared/native-playbook.ts')
    expect(nc.nativePlaybookForReport).toBe(thin.nativePlaybookForReport)
    expect(nc.NATIVE_CONFIG_SOURCE).toBe(thin.NATIVE_CONFIG_SOURCE)
  })
})
