// SPDX-License-Identifier: MIT
/**
 * FILE: packages/server/supabase/functions/_shared/mushi-capture-guard.ts
 * PURPOSE: Keep Mushi's own report sheet out of Screens captures (owner's
 *          re-check, 1 Dec 2026, R1: three stored pictures of one website
 *          check showed the "Send feedback · What went wrong?" sheet over
 *          the text, and the review then reported "Feedback panel covers
 *          reading content · Seen on 3 screens").
 *
 *   - Before the screenshot, the capture runs MUSHI_CAPTURE_PREP_SCRIPT in
 *     the page: it sets the SDK's capture switch (`window.__MUSHI_CAPTURE__`,
 *     read by @mushi-mushi/web from the next release), and hides the
 *     widget's root (`#mushi-mushi-widget`) with a style rule, which works on
 *     every SDK version already deployed.
 *   - Right before the shot, MUSHI_CAPTURE_CHECK_SCRIPT says whether a sheet
 *     is open and whether it would show. A sheet that would show means the
 *     picture is retaken (readCaptureGuard).
 *   - A finding whose evidence is Mushi's own UI is dropped when a check is
 *     read (isMushiOwnUiIssue), so pictures taken before this fix stop
 *     reporting the sheet as the app's problem.
 *
 * Why the sheet opened is not settled: a live scrape of the same page on
 * 2 Dec showed it closed, with no long task, and the app sets no automatic
 * prompts. The guard does not depend on knowing.
 *
 * Pure, no imports: firecrawl.ts, the website check and vitest load it as is.
 */

/** The widget's root element (packages/web/src/widget.ts). */
export const MUSHI_WIDGET_SELECTOR = '#mushi-mushi-widget'

/**
 * Runs in the captured page after it loads: turns on the SDK's capture switch
 * and hides the widget's root. Returns JSON: { open } (a sheet was open).
 */
export const MUSHI_CAPTURE_PREP_SCRIPT = `(() => {
  try { window.__MUSHI_CAPTURE__ = true; } catch (e) {}
  try { sessionStorage.setItem('mushi:capture', '1'); } catch (e) {}
  try {
    if (!document.getElementById('mushi-capture-hide')) {
      const s = document.createElement('style');
      s.id = 'mushi-capture-hide';
      s.textContent = '${MUSHI_WIDGET_SELECTOR}{display:none!important;visibility:hidden!important}';
      (document.head || document.documentElement).appendChild(s);
    }
  } catch (e) {}
  const h = document.querySelector('${MUSHI_WIDGET_SELECTOR}');
  const p = h && h.shadowRoot ? h.shadowRoot.querySelector('.mushi-panel.open') : null;
  return JSON.stringify({ open: !!p });
})()`

/**
 * Runs right before the screenshot: puts the hiding rule back if the page
 * removed it, and says whether a sheet is open and whether it would show,
 * and the address the page is at by then (a client-side redirect moves it:
 * glot.it's /settings opens /account/?tab=preferences).
 */
export const MUSHI_CAPTURE_CHECK_SCRIPT = `(() => {
  let rule = document.getElementById('mushi-capture-hide');
  if (!rule) {
    try {
      rule = document.createElement('style');
      rule.id = 'mushi-capture-hide';
      rule.textContent = '${MUSHI_WIDGET_SELECTOR}{display:none!important;visibility:hidden!important}';
      (document.head || document.documentElement).appendChild(rule);
    } catch (e) {}
  }
  const h = document.querySelector('${MUSHI_WIDGET_SELECTOR}');
  const p = h && h.shadowRoot ? h.shadowRoot.querySelector('.mushi-panel.open') : null;
  let shows = false;
  if (p && h) {
    const cs = getComputedStyle(h);
    const r = h.getBoundingClientRect();
    shows = cs.display !== 'none' && cs.visibility !== 'hidden' && (r.width > 0 || r.height > 0 || cs.display === 'contents');
  }
  let href = '';
  try { href = String(location.href).slice(0, 500); } catch (e) {}
  return JSON.stringify({ open: !!p, shows: shows, href: href });
})()`

/** What the two scripts said: a sheet was open at load, is open at the shot, and would be in the picture. */
export interface CaptureGuard {
  openBefore: boolean
  openAtShot: boolean
  /** The sheet would be in the picture: retake it. */
  showsAtShot: boolean
  /** The page's address right before the shot, when the script said (after any client-side redirect). */
  href?: string
}

function parseReturn(v: unknown): Record<string, unknown> | null {
  const raw = v && typeof v === 'object' && 'value' in (v as Record<string, unknown>) ? (v as { value: unknown }).value : v
  if (typeof raw !== 'string') return raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null
  try {
    const o = JSON.parse(raw)
    return o && typeof o === 'object' ? (o as Record<string, unknown>) : null
  } catch {
    return null
  }
}

/**
 * Pure: the guard's answer from Firecrawl's `actions.javascriptReturns` (the
 * prep script's return first, the check's second), or null when the scrape
 * ran neither.
 */
export function readCaptureGuard(returns: unknown): CaptureGuard | null {
  if (!Array.isArray(returns) || returns.length < 2) return null
  const prep = parseReturn(returns[0])
  const check = parseReturn(returns[returns.length - 1])
  if (!prep || !check) return null
  const href = typeof check.href === 'string' && /^https?:\/\//i.test(check.href) ? check.href.slice(0, 500) : ''
  return { openBefore: prep.open === true, openAtShot: check.open === true, showsAtShot: check.shows === true, ...(href ? { href } : {}) }
}

// ── Findings about Mushi's own UI ───────────────────────────────────────────

/** The sheet's own words in every language the SDK ships (packages/web/src/i18n): its title and its prompt. */
const MUSHI_SHEET_WORDS = /send feedback|what went wrong|enviar comentarios|qué salió mal|フィードバックを送る|何が起きましたか|ส่งความคิดเห็น|เกิดอะไรขึ้น|\bmushi\b/i

/** A finding about a feedback sheet, panel or form, not a part of the app's own page. */
const FEEDBACK_UI = /\bfeedback (?:panel|sheet|widget|prompt|form|dialog|drawer|modal|overlay|reporter)\b|\breport(?:ing)? (?:sheet|panel|widget)\b|\bmushi\b|フィードバック/i

/**
 * Pure: a finding whose subject is Mushi's own report sheet: its title or
 * cause is about a feedback sheet, and its words quote the sheet ("Send
 * feedback", "What went wrong?", in any language the SDK ships). A finding
 * that only mentions the sheet in passing ("the back and bookmark icons, and
 * the close icon of the Send feedback header") is about the app and stays.
 */
export function isMushiOwnUiIssue(i: { title?: string | null; cause?: string | null; evidence?: string | null; problem?: string | null }): boolean {
  const subject = `${i.title ?? ''}\n${i.cause ?? ''}`
  if (!FEEDBACK_UI.test(subject)) return false
  return MUSHI_SHEET_WORDS.test(`${i.title ?? ''}\n${i.evidence ?? ''}\n${i.problem ?? ''}`) || /\bfeedback widget\b/i.test(i.cause ?? '')
}

/** Pure: a grouped cause about Mushi's own sheet (its title names it, or every page it lists does). */
export function isMushiOwnUiCause(c: { title: string; problem?: string | null; pages?: ReadonlyArray<{ issueTitle?: string; evidence?: string }> }): boolean {
  if (isMushiOwnUiIssue({ title: c.title, problem: c.problem, evidence: (c.pages ?? []).map((p) => p.evidence ?? '').join('\n') })) return true
  const pages = c.pages ?? []
  return pages.length > 0 && pages.every((p) => isMushiOwnUiIssue({ title: p.issueTitle, evidence: p.evidence }))
}
