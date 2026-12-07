/**
 * FILE: packages/server/src/__tests__/cursor-payer.test.ts
 * PURPOSE: Who pays for a Cursor fix. Healthy accounts only, a chosen account
 *          is the one used, and Mushi picks rotates them.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  chooseCursorPayer,
  paidByLine,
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
    expect(payerOptions(accounts).map((o) => o.id)).toEqual(['auto', 'k-rich', 'k-poor'])
    expect(payerOptions(accounts).map((o) => o.label)).toEqual([
      'Mushi picks',
      'kenji.sakuramoto · 80% left',
      'kensaurus · 12% left',
    ])
    expect(payerOptions([failing])).toEqual([])
  })

  // mushi-report: e25e66ef-f0d0-4b7d-b57e-7a009e234766
  it('a chosen account is used, and a failing one is not', () => {
    expect(chooseCursorPayer(accounts, 'k-poor', 'k-rich')?.id).toBe('k-poor')
    expect(chooseCursorPayer(accounts, 'k-bad', null)).toBeNull()
    expect(chooseCursorPayer(accounts, 'missing', null)).toBeNull()
  })

  // mushi-report: e25e66ef-f0d0-4b7d-b57e-7a009e234766
  it('automatic choice alternates between two healthy accounts, most credit first', () => {
    const first = chooseCursorPayer(accounts, 'auto', null)
    expect(first?.id).toBe('k-rich')
    const second = chooseCursorPayer(accounts, null, first!.id)
    expect(second?.id).toBe('k-poor')
    expect(chooseCursorPayer(accounts, 'auto', second!.id)?.id).toBe('k-rich')
  })

  // mushi-report: e25e66ef-f0d0-4b7d-b57e-7a009e234766
  it('a failing account is skipped even when it has the most credit left', () => {
    expect(chooseCursorPayer([failing, poor], null, null)?.id).toBe('k-poor')
    expect(chooseCursorPayer(accounts, 'auto', 'k-bad')?.id).toBe('k-rich')
  })

  it('names the account on the run and in the pull request, never the key', () => {
    expect(paidByLine('kensaurus')).toBe('Paid by: kensaurus')
    expect(paidByLine('crsr_live_key_value')).toBe('Paid by: Cursor account')
    expect(payerLabelFromRef({ key_id: 'k-poor', key_label: 'kensaurus' })).toBe('kensaurus')
    expect(payerLabelFromRef({ key_id: 'k-poor' })).toBeNull()
  })

  it('the fix worker locks that account and the prompt names it', () => {
    const worker = readFileSync(resolve(__dirname, '../../supabase/functions/fix-worker/index.ts'), 'utf8')
    expect(worker).toContain('cursorPayerForDispatch')
    expect(worker).toContain('chosenCursorKeyId')
    expect(worker).toContain('paidBy')
    const route = readFileSync(resolve(__dirname, '../../supabase/functions/api/routes/fix-dispatch.ts'), 'utf8')
    expect(route).toContain('cursor_key_id: cursorKeyChoice.id')
  })

  it('reads a dispatch cursorKeyId as a saved account or as Mushi picks', () => {
    expect(parseCursorKeyChoice(undefined)).toEqual({ ok: true, id: null })
    expect(parseCursorKeyChoice('auto')).toEqual({ ok: true, id: null })
    expect(parseCursorKeyChoice('k-poor')).toEqual({ ok: false, message: 'cursorKeyId must be a saved Cursor account id.' })
    expect(parseCursorKeyChoice('11111111-1111-4111-8111-111111111111')).toEqual({
      ok: true,
      id: '11111111-1111-4111-8111-111111111111',
    })
  })
})
