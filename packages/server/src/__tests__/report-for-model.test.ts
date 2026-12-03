/**
 * FILE: packages/server/src/__tests__/report-for-model.test.ts
 * PURPOSE: reportForModel removes personal data from every report field a
 *          prompt reads, and keeps the code a fix needs.
 */
import { describe, expect, it } from 'vitest'
import { reportForModel, reportsForModel, textForModel, codeForModel } from '../../supabase/functions/_shared/report-for-model.ts'
import { buildJudgeUserPrompt } from '../../supabase/functions/_shared/judge-prompt.ts'
import { buildUserPrompt } from '../../supabase/functions/_shared/fix-worker-prompt.ts'

const EMAIL = 'jane.doe@example.com'
const PHONE = '+1 415-555-1212'
// Built from parts so the source holds no token-shaped literal for secret scanners.
const JWT = ['eyJhbGciOiJIUzI1NiJ9', 'eyJzdWIiOiIxMjM0NTY3ODkwIn0', 'dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U'].join('.')
const OPENAI_KEY = 'sk-proj-abcdefghijklmnopqrstuvwxyz123456'

const STACK = `TypeError: x is undefined\n    at checkout (https://shop.example/assets/app.js:1234:56)\n    at 1733123456789 v1.2.3.4`

const ROW = {
  id: 'r1',
  status: 'new',
  description: `Checkout fails for ${EMAIL}, call ${PHONE}`,
  summary: `User ${EMAIL} cannot pay`,
  user_intent: `pay with token ${JWT}`,
  voice_transcript: `my email is ${EMAIL}`,
  reproduction_steps: [`log in as ${EMAIL}`, 'press Pay'],
  stage2_analysis: { root_cause: `session of ${EMAIL} expired`, files: ['src/app.ts:1234'] },
  console_logs: [{ level: 'error', message: `failed for ${EMAIL}`, stack: `${STACK}\n reporter ${EMAIL} key ${OPENAI_KEY}` }],
  breadcrumbs: [{ category: 'ui', message: `typed ${EMAIL}`, data: { userName: 'Jane Doe', count: 3 } }],
  network_logs: [{ method: 'GET', url: `https://api.example/u?email=${EMAIL}&page=2`, status: 500, requestHeaders: { Authorization: 'Bearer abc', Accept: 'json' } }],
  environment: { url: `https://shop.example/account?user=${EMAIL}`, userAgent: 'Mozilla/5.0 Chrome/120.0.0.0', platform: 'web' },
  custom_metadata: { userEmail: EMAIL, fullName: 'Jane Doe', plan: 'pro', appVersion: '1.2.3.4', note: `ping ${EMAIL}` },
  selected_element: { tagName: 'INPUT', text: `Hello ${EMAIL}`, selector: '#email' },
}

describe('reportForModel', () => {
  const out = reportForModel(ROW)
  const flat = JSON.stringify(out)

  it('leaves no email, phone, JWT or key anywhere in the row', () => {
    expect(flat).not.toContain(EMAIL)
    expect(flat).not.toContain('415-555-1212')
    expect(flat).not.toContain(JWT)
    expect(flat).not.toContain(OPENAI_KEY)
    expect(flat).not.toContain('Jane Doe')
    expect(flat).not.toContain('Bearer abc')
  })

  it('keeps stack frames, line:column, timestamps and versions in code fields', () => {
    const stack = (out.console_logs[0] as { stack: string }).stack
    expect(stack).toContain('app.js:1234:56')
    expect(stack).toContain('1733123456789')
    expect(stack).toContain('v1.2.3.4')
    expect(out.environment.userAgent).toBe('Mozilla/5.0 Chrome/120.0.0.0')
    expect(out.custom_metadata.appVersion).toBe('1.2.3.4')
    expect(out.selected_element.selector).toBe('#email')
    expect(out.custom_metadata.plan).toBe('pro')
  })

  it('keeps ids, enums and numbers, and does not change its input', () => {
    expect(out.id).toBe('r1')
    expect(out.status).toBe('new')
    expect(out.network_logs[0].status).toBe(500)
    expect(out.breadcrumbs[0].data).toMatchObject({ count: 3 })
    expect(ROW.description).toContain(EMAIL)
  })

  it('handles nested `reports` embeds and lists', () => {
    const rows = reportsForModel([{ report_id: 'r1', judge_reasoning: `mentions ${EMAIL}`, reports: { description: EMAIL } }])
    expect(JSON.stringify(rows)).not.toContain(EMAIL)
    expect(reportsForModel(null)).toEqual([])
    expect(reportForModel(null)).toBeNull()
  })

  it('text and code profiles', () => {
    expect(textForModel(`reach me at ${PHONE}`)).not.toContain('555-1212')
    expect(codeForModel('at f (app.js:1234:56) 1733123456789 1.2.3.4')).toBe('at f (app.js:1234:56) 1733123456789 1.2.3.4')
    expect(codeForModel(`at f (${EMAIL})`)).not.toContain(EMAIL)
  })
})

describe('the prompt builders scrub whatever they are given', () => {
  it('judge prompt', () => {
    const prompt = buildJudgeUserPrompt(ROW as never)
    expect(prompt).not.toContain(EMAIL)
  })

  it('fix-worker prompt keeps the stack and drops the person', () => {
    const prompt = buildUserPrompt(ROW as never, null, '', { owner: 'o', repo: 'r', defaultBranch: 'main' } as never)
    expect(prompt).not.toContain(EMAIL)
    expect(prompt).not.toContain(OPENAI_KEY)
    expect(prompt).toContain('failed for')
  })
})
