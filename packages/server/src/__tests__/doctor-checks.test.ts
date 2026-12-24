/**
 * FILE: doctor-checks.test.ts
 * PURPOSE: The pure server-doctor checks a self-host depends on
 *          (_shared/doctor-checks.ts): info never counts as a problem, the
 *          cron URL that still points at Mushi Mushi Cloud fails, and no
 *          line ever echoes a URL path or a secret.
 */
import { createECDH } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  consoleUrlCheck,
  doctorCheckId,
  doctorLabel,
  doctorWorst,
  llmKeyCheck,
  observabilityCheck,
  phoneNoticesCheck,
  runtimeUrlCheck,
  scheduledJobsCheck,
  screenshotsBucketCheck,
  sentryDsnSet,
} from '../../supabase/functions/_shared/doctor-checks.ts'

const CLOUD_REF = 'dxptnwrhwsqckaftyymj'

describe('doctorWorst', () => {
  it('info lines never raise the status', () => {
    expect(doctorWorst([{ status: 'pass' }, { status: 'info' }])).toBe('pass')
    expect(doctorWorst([{ status: 'info' }, { status: 'warn' }])).toBe('warn')
    expect(doctorWorst([{ status: 'warn' }, { status: 'fail' }])).toBe('fail')
    expect(doctorWorst([])).toBe('pass')
  })
})

describe('labels', () => {
  it('known ids get a plain-English name; per-app rows share their id', () => {
    expect(doctorCheckId('codebase_index:abc')).toBe('codebase_index')
    expect(doctorLabel('codebase_index:abc')).toBe('Code index')
    expect(doctorLabel('runtime_url')).toBe('Cron jobs call this server')
    expect(doctorLabel('platform_slack_oauth')).toBe('Slack oauth')
  })
})

describe('llmKeyCheck', () => {
  it('a server key passes and names the provider', () => {
    expect(llmKeyCheck({ envAnthropic: true, envOpenai: false, appKeys: 0 })).toMatchObject({ status: 'pass', summary: 'Anthropic key set on the server.' })
    expect(llmKeyCheck({ envAnthropic: true, envOpenai: true, appKeys: null }).summary).toBe('Anthropic and OpenAI key set on the server.')
  })
  it('an app key passes without a server key', () => {
    expect(llmKeyCheck({ envAnthropic: false, envOpenai: false, appKeys: 2 }).status).toBe('pass')
  })
  it('no key is info with a console fix, never a failure', () => {
    const c = llmKeyCheck({ envAnthropic: false, envOpenai: false, appKeys: 0 })
    expect(c).toMatchObject({ status: 'info', fixHref: '/settings?tab=byok' })
    expect(c.hint).toContain('Settings → AI keys')
    expect(llmKeyCheck({ envAnthropic: false, envOpenai: false, appKeys: null }).summary).toContain('could not be read')
  })
})

describe('runtimeUrlCheck', () => {
  it('a self-host still calling Mushi Mushi Cloud fails with the selfhost up fix', () => {
    const c = runtimeUrlCheck({ mode: 'self-hosted', supabaseUrl: `https://${CLOUD_REF}.supabase.co`, cloudRef: CLOUD_REF })
    expect(c.status).toBe('fail')
    expect(c.hint).toContain('selfhost up --skip-deploy')
    expect(c.hint).toContain('run --rm migrate')
  })
  it('Cloud calling itself passes', () => {
    expect(runtimeUrlCheck({ mode: 'hosted', supabaseUrl: `https://${CLOUD_REF}.supabase.co`, cloudRef: CLOUD_REF }).status).toBe('pass')
  })
  it('an empty URL fails; a read error warns', () => {
    expect(runtimeUrlCheck({ mode: 'self-hosted', supabaseUrl: '', cloudRef: CLOUD_REF }).status).toBe('fail')
    expect(runtimeUrlCheck({ mode: 'self-hosted', supabaseUrl: null, cloudRef: CLOUD_REF, readError: 'timeout' }).status).toBe('warn')
  })
  it('shows only the origin of the URL', () => {
    const c = runtimeUrlCheck({ mode: 'self-hosted', supabaseUrl: 'http://caddy:8000/some/path?token=abc', cloudRef: CLOUD_REF })
    expect(c).toMatchObject({ status: 'pass', summary: 'Cron jobs call http://caddy:8000.' })
    expect(c.summary).not.toContain('token')
  })
})

describe('screenshotsBucketCheck', () => {
  it('private passes, public or missing fails, unreadable warns', () => {
    expect(screenshotsBucketCheck({ bucket: { public: false } }).status).toBe('pass')
    expect(screenshotsBucketCheck({ bucket: { public: true } }).status).toBe('fail')
    expect(screenshotsBucketCheck({ bucket: null }).status).toBe('fail')
    expect(screenshotsBucketCheck({ bucket: null, readError: 'boom' }).status).toBe('warn')
  })
})

describe('consoleUrlCheck and observabilityCheck', () => {
  it('both are optional: info when unset, pass when set', () => {
    expect(consoleUrlCheck({ adminBaseUrl: undefined }).status).toBe('info')
    expect(consoleUrlCheck({ adminBaseUrl: 'https://mushi.example.com/admin' })).toMatchObject({ status: 'pass', summary: 'Links open https://mushi.example.com.' })
    expect(observabilityCheck({ langfuse: false, sentry: true }).status).toBe('info')
    expect(observabilityCheck({ langfuse: true, sentry: true }).status).toBe('pass')
  })
  it('Sentry counts SENTRY_DSN_SERVER or SENTRY_DSN', () => {
    expect(sentryDsnSet((n) => (n === 'SENTRY_DSN_SERVER' ? 'x' : undefined))).toBe(true)
    expect(sentryDsnSet((n) => (n === 'SENTRY_DSN' ? 'x' : undefined))).toBe(true)
    expect(sentryDsnSet(() => undefined)).toBe(false)
  })
})

describe('phoneNoticesCheck', () => {
  const pair = createECDH('prime256v1')
  const publicKey = pair.generateKeys('base64url')
  const privateKey = Buffer.concat([Buffer.alloc(32), pair.getPrivateKey()]).subarray(-32).toString('base64url')
  const config = { publicKey, privateKey, subject: 'mailto:you@example.com' }

  it('no keys is info with the command that makes them; a good pair passes', () => {
    expect(phoneNoticesCheck({ config: null, adminBaseUrl: 'https://m.example.com' })).toMatchObject({ status: 'info', hint: expect.stringContaining('push-keys') })
    expect(phoneNoticesCheck({ config, adminBaseUrl: 'https://m.example.com' }).status).toBe('pass')
    expect(phoneNoticesCheck({ config, adminBaseUrl: 'http://localhost:3000' }).status).toBe('pass')
  })

  it('keys or a contact the push services refuse are a failure, and never show the key', () => {
    const bad = phoneNoticesCheck({ config: { ...config, privateKey: 'c2hvcnQ' }, adminBaseUrl: null })
    expect(bad.status).toBe('fail')
    expect(JSON.stringify(bad)).not.toContain('c2hvcnQ')
    expect(phoneNoticesCheck({ config: { ...config, subject: 'you@example.com' }, adminBaseUrl: null }).status).toBe('fail')
  })

  it('says that a plain http address gets no notices', () => {
    expect(phoneNoticesCheck({ config, adminBaseUrl: 'http://10.0.0.5:3000' })).toMatchObject({ status: 'info', summary: expect.stringContaining('https') })
  })
})

describe('scheduledJobsCheck', () => {
  const row = (key: string, word: string, tone: string, reason: string) => ({ key, word, tone, reason })

  it('passes with the page’s own count when nothing needs you', () => {
    const c = scheduledJobsCheck([row('fix-verifier', 'OK', 'ok', 'Finished in 13 s'), row('qa-story-runner', 'Running', 'info', 'Started 1 min ago')])
    expect(c).toMatchObject({ name: 'scheduled_jobs', label: 'Scheduled jobs', status: 'pass' })
    expect(c.summary).toBe('1 of 2 scheduled jobs OK; none needs you.')
  })

  it('names each job that needs you with its reason, and fails on a failed one (2026-12-05)', () => {
    const c = scheduledJobsCheck([
      row('fix-verifier', 'Needs you', 'danger', 'Stopped without finishing'),
      row('ci-sync', 'Needs you', 'danger', '1 of 1 calls returned non-2xx [504]'),
      row('vuln-watch', 'Needs you', 'warn', 'No answer within the time limit'),
      row('judge-batch', 'OK', 'ok', 'Finished in 40 s'),
    ])
    expect(c.status).toBe('fail')
    expect(c.summary).toBe(
      '3 scheduled jobs need you: fix-verifier (Stopped without finishing), ci-sync (1 of 1 calls returned non-2xx [504]), vuln-watch (No answer within the time limit).',
    )
    expect(c.fixHref).toBe('/health?tab=cron')
  })

  it('warns when only late or unanswered jobs need you, and caps the list at five', () => {
    const many = Array.from({ length: 7 }, (_, i) => row(`job-${i}`, 'Needs you', 'warn', 'No answer within the time limit'))
    const c = scheduledJobsCheck(many)
    expect(c.status).toBe('warn')
    expect(c.summary).toMatch(/^7 scheduled jobs need you: .* and 2 more\.$/)
  })

  it('an unreadable catalog warns instead of claiming health', () => {
    expect(scheduledJobsCheck(null)).toMatchObject({ status: 'warn', summary: 'Could not read the scheduled jobs.' })
  })
})
