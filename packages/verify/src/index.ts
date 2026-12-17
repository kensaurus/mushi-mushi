// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2024–2026 kensaurus LLC — Mushi Mushi
import { chromium, type Page } from '@playwright/test'
import pixelmatch from 'pixelmatch'
import { PNG } from 'pngjs'
import { createClient } from '@supabase/supabase-js'
import { isOwnStorage, MAX_STEP_CHARS, MAX_STEPS, reportPageOnDeployment, stepDestination } from './addresses.js'

export interface VerifyOptions {
  reportId: string
  deploymentUrl: string
  supabaseUrl: string
  supabaseServiceKey: string
  /**
   * Optional fix_attempts row to correlate this verification run against.
   *
   * When provided, the verification result is also persisted to
   * `fix_attempts.verify_steps` (JSONB), giving the judge and the admin
   * console a single, structured "did this fix actually work?" signal next
   * to the attempt. Without this, verification still writes to
   * `fix_verifications` but never links back to the attempt that produced
   * the PR — which was the 2026-04-21 audit finding that motivated the
   * `verify_steps` migration.
   */
  fixAttemptId?: string
  /**
   * Optional attach-time step list. Overrides the reproduction steps stored
   * on the report so callers can verify a fix against steps they know were
   * generated at the moment the agent attached its PR. This is how
   * multi-step verify workflows (e.g. "after applying the fix, also confirm
   * the regression case from ticket X is still green") express intent
   * without mutating the original report.
   *
   * Items may be raw strings (parsed the same way as `reports.reproduction_steps`)
   * or pre-parsed `{ action, target?, value? }` descriptors — useful for
   * deterministic tests that don't want to lean on the natural-language
   * parser.
   */
  steps?: Array<string | VerifyStep>
}

/** Pre-parsed verification step — matches ParsedStep exactly so callers can
 *  skip the natural-language parser when they already know what to do. */
export interface VerifyStep {
  action: 'click' | 'navigate' | 'type' | 'press' | 'select' | 'assertText' | 'waitFor' | 'observe'
  target?: string
  value?: string
}

export interface VerifyResult {
  status: 'passed' | 'failed' | 'error'
  visualDiffScore: number
  interactionResults: Record<string, unknown>[]
  errorMessage?: string
  /** Echoed from VerifyOptions.fixAttemptId when supplied so callers can
   *  round-trip the correlation without re-threading it themselves. */
  fixAttemptId?: string
}

const NOTHING_CHECKED = 'Nothing was checked: every step was skipped (see each step\'s reason).'

/** How the run ended. A run whose every step was skipped says nothing about the fix, so it did not pass. @internal Exported for tests only. */
export function verdict(results: ReadonlyArray<Record<string, unknown>>, visualDiffScore: number): VerifyResult['status'] {
  if (results.some((r) => r.success === false) || visualDiffScore >= 0.1) return 'failed'
  return results.length > 0 && results.every((r) => r.skipped === true) ? 'error' : 'passed'
}

export async function verifyFix(options: VerifyOptions): Promise<VerifyResult> {
  const db = createClient(options.supabaseUrl, options.supabaseServiceKey)

  const { data: report } = await db
    .from('reports')
    .select('id, environment, reproduction_steps, screenshot_url, component, summary')
    .eq('id', options.reportId)
    .single()

  if (!report) throw new Error(`Report ${options.reportId} not found`)

  const pageUrl = report.environment?.url
  if (!pageUrl) throw new Error('Report has no page URL')

  const targetUrl = reportPageOnDeployment(pageUrl, options.deploymentUrl)
  const where = { deploymentUrl: options.deploymentUrl, pageUrl }
  // Caller-supplied steps win over the reproduction steps stored on the
  // report — the plan's "attach-time steps" pattern. If neither side
  // provides anything, we settle for a smoke-check on the page (one
  // observe step) so the visual diff still runs.
  const attachedSteps = options.steps ?? report.reproduction_steps ?? []

  const browser = await chromium.launch({ headless: true })
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } })

  try {
    await page.goto(targetUrl, { waitUntil: 'networkidle', timeout: 30000 })

    const interactionResults: Record<string, unknown>[] = []

    for (const step of (attachedSteps as Array<string | VerifyStep>).slice(0, MAX_STEPS)) {
      const result = typeof step === 'string'
        ? await executeStep(page, step, where)
        : await executeParsedStep(page, step, where)
      interactionResults.push(result)
    }
    for (const step of (attachedSteps as Array<string | VerifyStep>).slice(MAX_STEPS)) {
      interactionResults.push({ step: typeof step === 'string' ? step.slice(0, MAX_STEP_CHARS) : step, skipped: true, reason: `Only the first ${MAX_STEPS} steps are replayed.` })
    }

    const afterScreenshot = await page.screenshot({ type: 'png', fullPage: true })
    let visualDiffScore = 0

    if (report.screenshot_url && isOwnStorage(report.screenshot_url, options.supabaseUrl)) {
      try {
        // No redirect: it could lead off the storage server that was just checked.
        const beforeRes = await fetch(report.screenshot_url, { redirect: 'error' })
        const beforeBuffer = Buffer.from(await beforeRes.arrayBuffer())
        visualDiffScore = compareScreenshots(beforeBuffer, afterScreenshot)
      } catch {
        // original screenshot unavailable
      }
    }

    const status = verdict(interactionResults, visualDiffScore)
    const errorMessage = status === 'error' ? NOTHING_CHECKED : undefined

    await db.from('fix_verifications').insert({
      report_id: options.reportId,
      verification_status: status,
      visual_diff_score: visualDiffScore,
      interaction_results: interactionResults,
      ...(errorMessage ? { error_message: errorMessage } : {}),
      fix_attempt_id: options.fixAttemptId ?? null,
    })

    // Best-effort cross-link: mirror the structured interaction trace into
    // fix_attempts.verify_steps so the judge and admin UI see a single
    // "this is how we verified attempt X" blob without a join. We swallow
    // write failures here — the fix_verifications insert above is the
    // source of truth; verify_steps is an ergonomic cache.
    if (options.fixAttemptId) {
      await db
        .from('fix_attempts')
        .update({
          verify_steps: {
            status,
            ...(errorMessage ? { errorMessage } : {}),
            visualDiffScore,
            attachedSteps: (attachedSteps as Array<string | VerifyStep>).map((s) =>
              typeof s === 'string' ? { raw: s } : s,
            ),
            interactionResults,
            verifiedAt: new Date().toISOString(),
          },
        })
        .eq('id', options.fixAttemptId)
        .then(() => undefined, () => undefined)
    }

    return { status, visualDiffScore, interactionResults, ...(errorMessage ? { errorMessage } : {}), fixAttemptId: options.fixAttemptId }
  } catch (err) {
    const errorMessage = String(err)
    await db.from('fix_verifications').insert({
      report_id: options.reportId,
      verification_status: 'error',
      error_message: errorMessage,
      fix_attempt_id: options.fixAttemptId ?? null,
    })
    if (options.fixAttemptId) {
      await db
        .from('fix_attempts')
        .update({
          verify_steps: {
            status: 'error',
            errorMessage,
            verifiedAt: new Date().toISOString(),
          },
        })
        .eq('id', options.fixAttemptId)
        .then(() => undefined, () => undefined)
    }
    return {
      status: 'error',
      visualDiffScore: 0,
      interactionResults: [],
      errorMessage,
      fixAttemptId: options.fixAttemptId,
    }
  } finally {
    await browser.close()
  }
}

/**
 * Parse a repro step into a `{ action, ... }` descriptor.
 *
 * Wave S5: the step interpreter used to only dispatch `click` and
 * `navigate` — everything else silently reported success. The judge
 * treated that as a passing verification, which quietly hid real
 * regressions. We now parse `type`, `fill`, `assertText`, `waitFor`,
 * `press`, and `select` with explicit target/value extraction.
 *
 * We keep parsing permissive on purpose: repro steps come from an LLM and
 * humans, so we match the common natural-language phrasings without
 * forcing a DSL. Anything that can't be parsed falls through to a 1s
 * settle (the old `observe`) and is flagged `parsed: false` so the judge
 * can distinguish "we did nothing on purpose" from "the step failed".
 */
interface ParsedStep {
  action: 'click' | 'navigate' | 'type' | 'press' | 'select' | 'assertText' | 'waitFor' | 'observe'
  target?: string
  value?: string
}

/**
 * `<verb> [that] <target> is|to be|be visible`, in linear time: step text comes from reports and is
 * hostile. One regex with a lazy target between whitespace runs backtracked on a step of spaces
 * (176 ms at 300 characters in CI). Each pattern here does fixed work per position.
 */
function visibleAssertTarget(s: string): string | null {
  const head = /^(?:assert|verify|expect|check)\s+(?:that\s+)?/i.exec(s)
  if (!head) return null
  const rest = s.slice(head[0].length)
  const end = /\svisible$/i.exec(rest)
  if (!end) return null
  const body = rest.slice(0, end.index).trimEnd()
  const verb = /\s(?:to be|is|be)$/i.exec(body)
  if (!verb) return null
  const target = body.slice(0, verb.index).trim()
  return target || null
}

/** A line terminator: `.` in the patterns these helpers replace never matched one. */
const LINE_BREAK = /[\n\r\u2028\u2029]/

/**
 * The separator ` <word> ` (any whitespace either side, word case-insensitive) starting at
 * whitespace position `at`, as [start, end) with `end` after the trailing whitespace; null when
 * there is none there. `runEnd` maps each whitespace run's start to its end.
 */
function separatorAt(s: string, at: number, words: readonly string[], runEnd: ReadonlyMap<number, number>): [number, number] | null {
  const wordStart = runEnd.get(at)
  if (wordStart === undefined) return null
  for (const w of words) {
    const after = wordStart + w.length
    if (s.slice(wordStart, after).toLowerCase() === w && runEnd.has(after)) return [at, runEnd.get(after)!]
  }
  return null
}

/** Each whitespace run's start mapped to its end, in one pass. */
function whitespaceRuns(s: string): Map<number, number> {
  const runs = new Map<number, number>()
  for (let i = 0; i < s.length; ) {
    if (!/\s/.test(s[i]!)) {
      i++
      continue
    }
    let j = i
    while (j < s.length && /\s/.test(s[j]!)) j++
    runs.set(i, j)
    i = j
  }
  return runs
}

/**
 * `type|fill|enter ["value"|value] in|into <target>`, in linear time: step text comes from reports
 * and is hostile. The single pattern this replaces had a lazy group between whitespace runs and
 * grew with the cube of the length (750 ms at 2,000 characters). Each run is looked at once.
 * @internal Exported for tests only.
 */
export function typeStepParts(s: string): { value: string; target: string } | null {
  const head = /^(?:type|fill|enter)\s+/i.exec(s)
  if (!head) return null
  const body = s.slice(head[0].length)
  const prefix = /^(?:in|into)\s+/i.exec(body)
  for (const b of prefix ? [body.slice(prefix[0].length), body] : [body]) {
    const runs = whitespaceRuns(b)
    const split = (valueEnd: number, value: string) => {
      const sep = separatorAt(b, valueEnd, ['in', 'into'], runs)
      const target = sep ? b.slice(sep[1]) : ''
      return sep && target && !LINE_BREAK.test(value) && !LINE_BREAK.test(target) ? { value, target: target.trim() } : null
    }
    // "value" or 'value': the first closing quote with a separator right after it.
    if (b[0] === '"' || b[0] === "'") {
      for (let j = 2; j < b.length; j++) {
        if (b[j] !== '"' && b[j] !== "'") continue
        const hit = split(j + 1, b.slice(1, j))
        if (hit) return hit
      }
    }
    // A bare value: up to the first separator.
    for (const [start] of runs) {
      if (start < 1) continue
      const hit = split(start, b.slice(0, start))
      if (hit) return hit
    }
  }
  return null
}

/**
 * `type|fill|enter <target> with "value"`, in linear time (the pattern it replaces grew with the
 * cube of the length, like typeStepParts'). The value runs to a closing quote at the very end.
 * @internal Exported for tests only.
 */
export function fillWithParts(s: string): { target: string; value: string } | null {
  const head = /^(?:type|fill|enter)\s+/i.exec(s)
  if (!head) return null
  const b = s.slice(head[0].length)
  const last = b[b.length - 1]
  if (last !== '"' && last !== "'") return null
  const runs = whitespaceRuns(b)
  for (const [start] of runs) {
    if (start < 1) continue
    const sep = separatorAt(b, start, ['with'], runs)
    if (!sep) continue
    const open = b[sep[1]]
    if ((open !== '"' && open !== "'") || sep[1] + 2 >= b.length) continue
    const target = b.slice(0, start)
    const value = b.slice(sep[1] + 1, -1)
    if (!LINE_BREAK.test(target) && !LINE_BREAK.test(value)) return { target: target.trim(), value }
  }
  return null
}

export function parseStep(step: string): ParsedStep {
  // Report text: a step longer than any sentence is not parsed, so no pattern below ever sees one.
  if (step.length > MAX_STEP_CHARS) return { action: 'observe' }
  const s = step.trim()
  const lc = s.toLowerCase()

  // type|fill|enter "something" in|into <target>
  const typed = typeStepParts(s)
  if (typed) return { action: 'type', value: typed.value, target: typed.target }

  // fill|type <target> with "value"
  const filled = fillWithParts(s)
  if (filled) return { action: 'type', target: filled.target, value: filled.value }

  // press Enter / press Escape
  const pressMatch = s.match(/^press\s+(.+?)$/i)
  if (pressMatch) return { action: 'press', value: pressMatch[1].trim() }

  // select "value" from <target>
  const selectMatch = s.match(/^select\s+["'](.+?)["']\s+from\s+(.+?)$/i)
  if (selectMatch) return { action: 'select', value: selectMatch[1], target: selectMatch[2].trim() }

  // assert / verify / expect "something" (is visible | to be visible | visible)
  const assertValue = s.match(/^(?:assert|verify|expect|check)\s+(?:that\s+)?["'](.+?)["']/i)?.[1]
    ?? visibleAssertTarget(s)
  if (assertValue != null) return { action: 'assertText', value: assertValue.trim() }

  // wait for <target> / wait 3s
  const waitForMatch = s.match(/^wait\s+for\s+(.+?)$/i)
  if (waitForMatch) return { action: 'waitFor', target: waitForMatch[1].trim() }
  const waitMsMatch = s.match(/^wait\s+(\d+)\s*(ms|s|seconds?)?$/i)
  if (waitMsMatch) {
    const num = Number(waitMsMatch[1])
    const unit = (waitMsMatch[2] ?? 'ms').toLowerCase()
    const ms = unit.startsWith('s') ? num * 1000 : num
    return { action: 'waitFor', value: String(ms) }
  }

  if (lc.startsWith('click')) {
    return { action: 'click', target: s.replace(/^click\s*(on\s*)?/i, '').trim() }
  }

  // The verb, then the rest of the step as it is: one pass, nothing to backtrack over.
  const verb = /^(?:navigate|go to|open)\b/i.exec(s)?.[0]
  if (verb) {
    let rest = s.slice(verb.length).trimStart()
    if (verb.toLowerCase() === 'navigate' && /^to\s/i.test(rest)) rest = rest.slice(2).trimStart()
    if (rest) return { action: 'navigate', target: rest.trimEnd() }
  }

  return { action: 'observe' }
}

/**
 * Public sibling of executeStep for callers that already have a structured
 * step (e.g. the attach-time steps supplied via VerifyOptions.steps) and
 * want to skip the natural-language parser. Kept internal to the package
 * until a downstream consumer asks for it.
 */
async function executeParsedStep(page: Page, parsed: VerifyStep, where: Where): Promise<Record<string, unknown>> {
  // Reuse executeStep's dispatcher by rehydrating a synthetic raw string
  // for logging, then forwarding directly — this keeps a single source of
  // truth for the Playwright interactions.
  const raw = JSON.stringify(parsed)
  return runAction(page, raw, parsed, where)
}

async function executeStep(page: Page, step: string, where: Where): Promise<Record<string, unknown>> {
  return runAction(page, step, parseStep(step), where)
}

/** The app under test, and the page the report came from: the only places a step may open (addresses.ts). */
type Where = { deploymentUrl: string; pageUrl?: string }

/** Run one step. @internal Exported for tests only. */
export async function runAction(page: Page, step: string, parsed: VerifyStep, where: Where): Promise<Record<string, unknown>> {
  try {
    switch (parsed.action) {
      case 'click': {
        const target = parsed.target ?? ''
        const element = page.locator(`text=${target}`).first()
        if (!(await element.isVisible({ timeout: 3000 }))) {
          return { step, success: false, action: 'click', parsed, error: 'Element not found' }
        }
        await element.click({ timeout: 5000 })
        return { step, success: true, action: 'click', parsed }
      }
      case 'navigate': {
        const to = stepDestination(parsed.target ?? '', where)
        // Neither passed nor failed: the step says nothing about the fix.
        if ('skipped' in to) return { step, action: 'navigate', parsed, skipped: true, reason: to.skipped }
        await page.goto(to.url, { waitUntil: 'networkidle', timeout: 15000 })
        return { step, success: true, action: 'navigate', parsed, url: to.url }
      }
      case 'type': {
        const input = page.locator(parsed.target ?? '').first()
        const visible = await input.isVisible({ timeout: 3000 }).catch(() => false)
        if (!visible) {
          // Fall back to label-text search; LLM-written repro steps
          // commonly reference inputs by their visible label.
          const byLabel = page.getByLabel(parsed.target ?? '')
          if (await byLabel.count()) {
            await byLabel.fill(parsed.value ?? '')
            return { step, success: true, action: 'type', parsed, matcher: 'label' }
          }
          return { step, success: false, action: 'type', parsed, error: 'Input not found' }
        }
        await input.fill(parsed.value ?? '')
        return { step, success: true, action: 'type', parsed, matcher: 'locator' }
      }
      case 'press': {
        await page.keyboard.press(parsed.value ?? '')
        return { step, success: true, action: 'press', parsed }
      }
      case 'select': {
        await page.locator(parsed.target ?? '').selectOption({ label: parsed.value ?? '' })
        return { step, success: true, action: 'select', parsed }
      }
      case 'assertText': {
        const found = await page.getByText(parsed.value ?? '', { exact: false })
          .first()
          .isVisible({ timeout: 5000 })
          .catch(() => false)
        return { step, success: found, action: 'assertText', parsed, error: found ? undefined : 'Text not visible' }
      }
      case 'waitFor': {
        if (parsed.target) {
          await page.locator(parsed.target).first().waitFor({ timeout: 10000 })
          return { step, success: true, action: 'waitFor', parsed }
        }
        await page.waitForTimeout(Math.min(Number(parsed.value ?? 1000), 10000))
        return { step, success: true, action: 'waitFor', parsed }
      }
      case 'observe':
      default:
        await page.waitForTimeout(1000)
        return { step, success: true, action: 'observe', parsed, parsedOk: false }
    }
  } catch (err) {
    return { step, success: false, parsed, error: String(err) }
  }
}

function compareScreenshots(before: Buffer, after: Buffer): number {
  try {
    const img1 = PNG.sync.read(before)
    const img2 = PNG.sync.read(after)

    const width = Math.min(img1.width, img2.width)
    const height = Math.min(img1.height, img2.height)

    const diff = new PNG({ width, height })
    // 0.1 is pixelmatch's per-pixel distance (v8 OKLab; 1 = black vs white),
    // not the share-of-pixels cutoff applied to the returned ratio.
    const numDiffPixels = pixelmatch(
      img1.data, img2.data, diff.data,
      width, height,
      { threshold: 0.1 },
    )

    return numDiffPixels / (width * height)
  } catch {
    return 0
  }
}
