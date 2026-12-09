/**
 * FILE: packages/server/src/__tests__/acceptance-trigger.test.ts
 * PURPOSE: D20's automatic path costs nothing unless the project opted in and the reporter wrote
 *          acceptance criteria; it never throws into triage.
 */
import { describe, expect, it, vi } from 'vitest'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'
import { requestAcceptanceCheck } from '../../supabase/functions/_shared/acceptance-trigger.ts'

const WITH = { id: 'r1', project_id: 'p1', description: 'Broken. Acceptance: the badge says 3; the list has 3 rows.' }
const deps = (fetchImpl: typeof fetch) => ({ supabaseUrl: 'https://x.supabase.co', serviceKey: 'k', fetch: fetchImpl })
const db = (mode: string | null) => makeFakeDb({ project_settings: mode === null ? [] : [{ project_id: 'p1', acceptance_check_mode: mode }] })

describe('requestAcceptanceCheck', () => {
  it('asks the worker once the project chose review or auto and the report has criteria', async () => {
    for (const mode of ['review', 'auto']) {
      const f = vi.fn(async () => new Response('{}', { status: 200 }))
      expect(await requestAcceptanceCheck(db(mode) as never, WITH, deps(f as never))).toBe('requested')
      const body = JSON.parse((f.mock.calls[0] as unknown as [string, RequestInit])[1].body as string)
      expect(body).toMatchObject({ project_id: 'p1', report_id: 'r1', mode: 'acceptance', origin: 'triage' })
    }
  })

  it('does nothing when off, unset, or the report has no criteria', async () => {
    const f = vi.fn()
    expect(await requestAcceptanceCheck(db('off') as never, WITH, deps(f as never))).toBe('off')
    expect(await requestAcceptanceCheck(db(null) as never, WITH, deps(f as never))).toBe('off')
    expect(await requestAcceptanceCheck(db('auto') as never, { ...WITH, description: 'It broke.' }, deps(f as never))).toBe('no_criteria')
    expect(f).not.toHaveBeenCalled()
  })

  it('reads as off while the migration is pending, and a worker failure never throws', async () => {
    const pending = makeFakeDb({ project_settings: [] }, { failRead: () => ({ code: '42703', message: 'column does not exist' }) })
    expect(await requestAcceptanceCheck(pending as never, WITH, deps(vi.fn() as never))).toBe('off')
    const boom = vi.fn(async () => { throw new Error('network') })
    expect(await requestAcceptanceCheck(db('auto') as never, WITH, deps(boom as never))).toBe('failed')
    const exists = vi.fn(async () => new Response('{}', { status: 409 }))
    expect(await requestAcceptanceCheck(db('auto') as never, WITH, deps(exists as never))).toBe('requested')
  })
})
