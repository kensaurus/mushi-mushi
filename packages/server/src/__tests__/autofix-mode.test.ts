/**
 * The autonomy dial (ADR 0075 §5, _shared/autofix-mode.ts) and how it maps
 * onto the old autofix_enabled switch.
 */
import { describe, expect, it } from 'vitest'
import {
  allowsAutomaticFixes,
  automaticFixBlockedByMode,
  autofixEnabledFor,
  autofixModeColumns,
  effectiveAutofixMode,
  modeForLegacyToggle,
  NEW_PROJECT_AUTOFIX_MODE,
} from '../../supabase/functions/_shared/autofix-mode.ts'
import { parseAutofixToggleBody } from '../../supabase/functions/_shared/autofix-toggle.ts'

describe('effectiveAutofixMode', () => {
  it('a new project (no row, or the column default) is Diagnose only', () => {
    expect(NEW_PROJECT_AUTOFIX_MODE).toBe('diagnose_only')
    expect(effectiveAutofixMode(null)).toBe('diagnose_only')
    expect(effectiveAutofixMode({ autofix_mode: 'diagnose_only', autofix_enabled: false })).toBe('diagnose_only')
  })

  // 2026-12-05: NULL is a position nobody chose, so it is the safe one; fixes start
  // on their own only after a person picks "Draft fixes for confident diagnoses".
  it('a project from before the dial gets the safe position, never confident', () => {
    expect(effectiveAutofixMode({ autofix_mode: null, autofix_enabled: true })).toBe('on_request')
    expect(effectiveAutofixMode({ autofix_mode: null, autofix_enabled: false })).toBe('diagnose_only')
    expect(effectiveAutofixMode({ autofix_enabled: true })).toBe('on_request')
    expect(allowsAutomaticFixes(effectiveAutofixMode({ autofix_mode: null, autofix_enabled: true }))).toBe(false)
  })

  it('a saved position wins over the old switch, and junk falls back to it', () => {
    expect(effectiveAutofixMode({ autofix_mode: 'on_request', autofix_enabled: true })).toBe('on_request')
    expect(effectiveAutofixMode({ autofix_mode: 'auto', autofix_enabled: false })).toBe('diagnose_only')
  })
})

describe('what each position allows', () => {
  it('only Diagnose only stops a person from starting a fix', () => {
    expect(autofixEnabledFor('diagnose_only')).toBe(false)
    expect(autofixEnabledFor('on_request')).toBe(true)
    expect(autofixEnabledFor('confident')).toBe(true)
  })

  it('only "confident" lets Mushi start fixes on its own', () => {
    expect(allowsAutomaticFixes('diagnose_only')).toBe(false)
    expect(allowsAutomaticFixes('on_request')).toBe(false)
    expect(allowsAutomaticFixes('confident')).toBe(true)
    expect(automaticFixBlockedByMode('confident')).toBeNull()
    expect(automaticFixBlockedByMode('on_request')).toMatch(/only when you ask/)
    expect(automaticFixBlockedByMode('diagnose_only')).toMatch(/Diagnose only/)
  })

  it('writes both columns together, so autofix_enabled never disagrees with the mode', () => {
    expect(autofixModeColumns('diagnose_only')).toEqual({ autofix_mode: 'diagnose_only', autofix_enabled: false })
    expect(autofixModeColumns('on_request')).toEqual({ autofix_mode: 'on_request', autofix_enabled: true })
    expect(autofixModeColumns('confident')).toEqual({ autofix_mode: 'confident', autofix_enabled: true })
  })
})

describe('the old on/off switch on the dial', () => {
  it('off is Diagnose only from anywhere', () => {
    for (const m of ['diagnose_only', 'on_request', 'confident'] as const) expect(modeForLegacyToggle(false, m)).toBe('diagnose_only')
  })

  it('on from Diagnose only is "when I ask", not fixes on their own', () => {
    expect(modeForLegacyToggle(true, 'diagnose_only')).toBe('on_request')
  })

  it('on while already on keeps the position', () => {
    expect(modeForLegacyToggle(true, 'on_request')).toBe('on_request')
    expect(modeForLegacyToggle(true, 'confident')).toBe('confident')
  })
})

describe('the toggle body', () => {
  it('accepts a dial position', () => {
    expect(parseAutofixToggleBody({ mode: 'on_request' })).toEqual({ ok: true, mode: 'on_request' })
    expect(parseAutofixToggleBody({ mode: 'confident', enabled: false })).toEqual({ ok: true, mode: 'confident' })
  })

  it('refuses an unknown position instead of guessing', () => {
    for (const mode of ['auto', '', null, 1, true]) {
      expect(parseAutofixToggleBody({ mode }), JSON.stringify(mode)).toMatchObject({ ok: false, status: 400, code: 'BAD_BODY' })
    }
  })

  it('still accepts the old switch', () => {
    expect(parseAutofixToggleBody({ enabled: true })).toEqual({ ok: true, enabled: true })
  })
})
