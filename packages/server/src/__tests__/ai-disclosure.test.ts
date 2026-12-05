/**
 * FILE: ai-disclosure.test.ts
 * PURPOSE: Every PR and commit an AI agent writes for Mushi is marked
 *          AI-generated (EU AI Act Art. 50): the helpers in ai-disclosure.ts,
 *          and a ratchet over the edge functions so a new place that opens
 *          a PR cannot skip the mark without saying why.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  AI_AUTOMATION_LINE,
  AI_GENERATED_LABEL,
  AI_GENERATED_LINE,
  aiGeneratedTrailer,
  withAiGeneratedLabel,
  withAiGeneratedLine,
  withAiGeneratedTrailer,
} from '../../supabase/functions/_shared/ai-disclosure.ts'

describe('ai-disclosure helpers', () => {
  it('puts the line first, once', () => {
    const body = '## What changed\nRounded the total.'
    const once = withAiGeneratedLine(body)
    expect(once.startsWith(AI_GENERATED_LINE)).toBe(true)
    expect(once.endsWith(body)).toBe(true)
    expect(withAiGeneratedLine(once)).toBe(once)
    expect(withAiGeneratedLine(null)).toBe(AI_GENERATED_LINE)
    expect(withAiGeneratedLine('', AI_AUTOMATION_LINE)).toBe(AI_AUTOMATION_LINE)
    // A body that already carries either line is left alone.
    expect(withAiGeneratedLine(`${AI_AUTOMATION_LINE}\n\nx`)).toBe(`${AI_AUTOMATION_LINE}\n\nx`)
  })

  it('adds the label once and keeps the others', () => {
    expect(withAiGeneratedLabel(['mushi-autofix'])).toEqual(['mushi-autofix', AI_GENERATED_LABEL])
    expect(withAiGeneratedLabel([AI_GENERATED_LABEL, 'x'])).toEqual([AI_GENERATED_LABEL, 'x'])
    expect(withAiGeneratedLabel()).toEqual([AI_GENERATED_LABEL])
  })

  it('names the agent in the trailer, without characters that break a trailer', () => {
    expect(aiGeneratedTrailer('claude-sonnet-4-6')).toBe('AI-generated: Mushi Mushi (claude-sonnet-4-6)')
    expect(aiGeneratedTrailer(null)).toBe('AI-generated: Mushi Mushi')
    expect(aiGeneratedTrailer('evil\nSigned-off-by: someone')).toBe('AI-generated: Mushi Mushi (evilSigned-off-by: someone)')
    expect(aiGeneratedTrailer('x'.repeat(200)).length).toBeLessThanOrEqual(100)
  })

  it('starts a trailer block after the body, or joins the one that is there', () => {
    expect(withAiGeneratedTrailer('fix: round the total', 'm')).toBe('fix: round the total\n\nAI-generated: Mushi Mushi (m)')
    expect(withAiGeneratedTrailer('fix: x\n\nWhy it broke.\n', 'm')).toBe('fix: x\n\nWhy it broke.\n\nAI-generated: Mushi Mushi (m)')
    expect(withAiGeneratedTrailer('fix: x\n\nWhy.\n\nFixes: APP-12\nMushi-Report: abc', 'm')).toBe('fix: x\n\nWhy.\n\nFixes: APP-12\nMushi-Report: abc\nAI-generated: Mushi Mushi (m)')
    const once = withAiGeneratedTrailer('fix: x', 'm')
    expect(withAiGeneratedTrailer(once, 'other')).toBe(once)
  })
})

/**
 * Places that open a PR (a POST to /pulls, or the shared PR helpers) whose
 * content an AI agent did not write. Each needs a reason; every other such
 * file must import ai-disclosure.ts.
 */
const NOT_AI_WRITTEN: Record<string, string> = {
  '_shared/github-pr.ts': 'the PR helpers themselves; callers pass the label and body',
  '_shared/sdk-upgrade-pr.ts': 'a version bump written from a template, no model involved',
  '_shared/sdk-upgrade-runner.ts': 'a version bump written from a template, no model involved',
  '_shared/ci-cost-fix-runner.ts': 'workflow edits written by rules, no model involved',
  'api/routes/ux-capture-setup.ts': 'a setup file written from a template, no model involved',
  '_shared/sdk-lockfile-helper-pr.ts': 'the lockfile workflow written from its template (ADR 0108), no model involved',
}

const FUNCTIONS = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'supabase', 'functions')

function sourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) {
      if (name !== 'node_modules' && name !== '__tests__') out.push(...sourceFiles(p))
    } else if (name.endsWith('.ts') && !name.endsWith('.test.ts')) out.push(p)
  }
  return out
}

const OPENS_PR = /\/pulls[`'"]|\bopenPullRequestForBranch\(|\bcreatePrFromFiles\(|\brefreshOpenPullRequest\(/

describe('every PR an AI agent wrote is marked', () => {
  const files = sourceFiles(FUNCTIONS).map((p) => ({ rel: relative(FUNCTIONS, p).split('\\').join('/'), text: readFileSync(p, 'utf8') }))
  const openers = files.filter((f) => OPENS_PR.test(f.text.replace(/^\s*(?:\/\/|\*).*$/gm, '')))

  it('finds the places that open PRs', () => {
    const names = openers.map((f) => f.rel)
    for (const known of ['fix-worker/index.ts', '_shared/fix-verify-github.ts', 'merge-queue/index.ts', 'test-gen-from-report/index.ts', 'test-gen-from-story/index.ts']) {
      expect(names).toContain(known)
    }
  })

  it('each one imports ai-disclosure.ts or is listed with a reason', () => {
    const missing = openers.filter((f) => !NOT_AI_WRITTEN[f.rel] && !/from '(?:\.\.\/_shared|\.)\/ai-disclosure\.ts'/.test(f.text)).map((f) => f.rel)
    expect(missing).toEqual([])
  })

  it('the cloud-agent path marks the PRs vendors open', () => {
    const adapters = files.find((f) => f.rel === '_shared/agent-adapters.ts')!.text
    expect(adapters).toMatch(/deps\.disclose \?\? discloseCloudPr/)
  })

  it('the allow-list names only files that still exist and still open PRs', () => {
    for (const rel of Object.keys(NOT_AI_WRITTEN)) {
      const f = files.find((x) => x.rel === rel)
      expect(f, rel).toBeTruthy()
      expect(OPENS_PR.test(f!.text), rel).toBe(true)
    }
  })
})
