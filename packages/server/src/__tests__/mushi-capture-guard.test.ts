/**
 * FILE: packages/server/src/__tests__/mushi-capture-guard.test.ts
 * PURPOSE: Mushi's own report sheet never counts as the app's problem (R1,
 *          owner's re-check 2026-12-01): the capture's two in-page scripts,
 *          reading their answer, and dropping findings about the sheet. The
 *          findings below are the ones a website check of a reading app
 *          filed on 1 Dec, word for word.
 */
import { describe, expect, it } from 'vitest'
import {
  isMushiOwnUiCause,
  isMushiOwnUiIssue,
  MUSHI_CAPTURE_CHECK_SCRIPT,
  MUSHI_CAPTURE_PREP_SCRIPT,
  readCaptureGuard,
} from '../../supabase/functions/_shared/mushi-capture-guard.ts'

describe('the in-page scripts', () => {
  it('set the SDK capture switch, hide the widget root, and report the sheet', () => {
    expect(MUSHI_CAPTURE_PREP_SCRIPT).toContain('__MUSHI_CAPTURE__')
    expect(MUSHI_CAPTURE_PREP_SCRIPT).toContain('#mushi-mushi-widget{display:none!important')
    expect(MUSHI_CAPTURE_CHECK_SCRIPT).toContain('.mushi-panel.open')
    // Both are expressions Firecrawl and devtools can evaluate as they are.
    expect(() => new Function(`return ${MUSHI_CAPTURE_PREP_SCRIPT}`)).not.toThrow()
    expect(() => new Function(`return ${MUSHI_CAPTURE_CHECK_SCRIPT}`)).not.toThrow()
  })

  it('reads Firecrawl’s javascriptReturns, or null when the scripts did not run', () => {
    expect(readCaptureGuard([{ type: 'string', value: '{"open":true}' }, { type: 'string', value: '{"open":true,"shows":true}' }])).toEqual({ openBefore: true, openAtShot: true, showsAtShot: true })
    expect(readCaptureGuard(['{"open":false}', '{"open":false,"shows":false}'])).toEqual({ openBefore: false, openAtShot: false, showsAtShot: false })
    expect(readCaptureGuard(undefined)).toBeNull()
    expect(readCaptureGuard([{ type: 'string', value: 'not json' }, { type: 'string', value: '{}' }])).toBeNull()
  })
})

describe('findings about the sheet are dropped', () => {
  it('drops a finding whose subject is the sheet and whose words quote it', () => {
    expect(isMushiOwnUiIssue({ title: 'Feedback panel covers the chapter', evidence: 'The "Send feedback" panel covers the lower portion of the chapter title.', cause: 'Shared feedback widget' })).toBe(true)
    expect(isMushiOwnUiIssue({ title: 'Feedback prompt assumes a problem', evidence: '"What went wrong?" and "Idea".', cause: 'Shared feedback widget' })).toBe(true)
    expect(isMushiOwnUiIssue({ title: 'Feedback panel covers the chapter', evidence: 'The 「フィードバックを送る」 panel covers the lower portion of the chapter.', cause: 'Shared feedback widget' })).toBe(true)
    expect(isMushiOwnUiIssue({ title: 'Feedback form is not localized', evidence: '“Send feedback”, “What went wrong?”, “Visual / layout issue”', cause: 'Shared feedback widget localization' })).toBe(true)
  })

  it('keeps a finding about the app that only mentions the sheet in passing, and the app’s own forms', () => {
    expect(isMushiOwnUiIssue({ title: 'Icon controls have no visible names', evidence: 'The bookmark icon at the top right; the close icon of the "Send feedback" header.', cause: 'Shared navigation and feedback controls' })).toBe(false)
    expect(isMushiOwnUiIssue({ title: 'Contact form has no labels', evidence: '"Your message" field', cause: 'Contact page form' })).toBe(false)
    expect(isMushiOwnUiIssue({ title: 'Reading cues are faint', evidence: '"SCROLL TO READ"' })).toBe(false)
  })

  it('drops a grouped cause about the sheet', () => {
    expect(isMushiOwnUiCause({ title: 'Feedback panel covers reading content (Shared feedback widget)', pages: [{ issueTitle: 'Feedback panel covers the chapter', evidence: 'The "Send feedback" panel covers the chapter.' }] })).toBe(true)
    expect(isMushiOwnUiCause({ title: 'Icon actions have no visible names (Icon-button labeling rule)', pages: [{ issueTitle: 'Icon controls have no visible names', evidence: 'close icon of the "Send feedback" header' }] })).toBe(false)
  })
})
