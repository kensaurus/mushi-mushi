/**
 * FILE: packages/server/src/__tests__/cursor-payer.test.ts
 * PURPOSE: Who pays for a Cursor fix. Eligible accounts only. The one with
 *          the most credit left is the default on every run. A chosen
 *          account is the one used. A failing account is skipped.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  chooseCursorPayer,
  defaultPayerId,
  parseCursorKeyChoice,
  payerLabelFromRef,
  payerOptions,
  type CursorPayerAccount,
} from '../../supabase/functions/_shared/cursor-payer.ts'

const rich: CursorPayerAccount = { id: 'k-rich', label: 'kenji.sakuramoto', remaining: 80, error: null }
const poor: CursorPayerAccount = { id: 'k-poor', label: 'kensaurus', remaining: 12, error: null }
const failing: CursorPayerAccount = { id: 'k-bad', label: 'broken-account', remaining: 99, error: 'the key check failed' }
const accounts = [poor, failing, rich]

describe('who pays for a Cursor fix', () => {
  // mushi-report: e25e66ef-f0d0-4b7d-b57e-7a009e234766
  it('lists only healthy accounts, most credit left first', () => {
    expect(payerOptions(accounts).map((o) => o.id)).toEqual(['k-rich', 'k-poor'])
    expect(payerOptions(accounts).map((o) => o.label)).toEqual(['kenji.sakuramoto · 80% left', 'kensaurus · 12% left'])
    expect(payerOptions([failing])).toEqual([])
    expect(defaultPayerId(accounts)).toBe('k-rich')
  })

  // mushi-report: e25e66ef-f0d0-4b7d-b57e-7a009e234766
  it('a chosen account is used, and a failing one is not', () => {
    expect(chooseCursorPayer(accounts, 'k-poor')?.id).toBe('k-poor')
    expect(chooseCursorPayer(accounts, 'k-bad')).toBeNull()
    expect(chooseCursorPayer(accounts, 'missing')).toBeNull()
  })

  // mushi-report: e25e66ef-f0d0-4b7d-b57e-7a009e234766
  it('the account with the most credit left stays the default across runs', () => {
    expect(chooseCursorPayer(accounts, null)?.id).toBe('k-rich')
    expect(chooseCursorPayer(accounts, null)?.id).toBe('k-rich')
    expect(chooseCursorPayer(accounts, 'auto')?.id).toBe('k-rich')
  })

  // mushi-report: e25e66ef-f0d0-4b7d-b57e-7a009e234766
  it('a failing account is skipped even when it has the most credit left', () => {
    expect(chooseCursorPayer([failing, poor], null)?.id).toBe('k-poor')
  })

  it('names the account on the attempt, never the key', () => {
    expect(payerLabelFromRef({ key_id: 'k-poor', key_label: 'kensaurus' })).toBe('kensaurus')
    expect(payerLabelFromRef({ key_id: 'k-poor', key_label: 'crsr_live_key_value' })).toBe('Cursor account')
    expect(payerLabelFromRef({ key_id: 'k-poor' })).toBeNull()
  })

  it('reads a dispatch cursorKeyId as a saved account or as no choice', () => {
    expect(parseCursorKeyChoice(undefined)).toEqual({ ok: true, id: null })
    expect(parseCursorKeyChoice('auto')).toEqual({ ok: true, id: null })
    expect(parseCursorKeyChoice('k-poor')).toEqual({ ok: false, message: 'cursorKeyId must be a saved Cursor account id.' })
    expect(parseCursorKeyChoice('11111111-1111-4111-8111-111111111111')).toEqual({
      ok: true,
      id: '11111111-1111-4111-8111-111111111111',
    })
  })
})

describe('what the key list sends', () => {
  it("GET /v1/admin/byok/keys never selects last_error: it is the provider's raw text, and project API keys can call the route", () => {
    const src = readFileSync(resolve(__dirname, '../../supabase/functions/api/routes/settings-research.ts'), 'utf8')
    const at = src.indexOf("app.get('/v1/admin/byok/keys', adminOrApiKey()")
    expect(at).toBeGreaterThan(0)
    const route = src.slice(at, src.indexOf('
  app.', at + 10))
    expect(route).toContain(".from('byok_keys')")
    expect(route).not.toContain('last_error')
  })
})
