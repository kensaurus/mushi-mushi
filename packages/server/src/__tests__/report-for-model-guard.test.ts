/**
 * FILE: packages/server/src/__tests__/report-for-model-guard.test.ts
 * PURPOSE: Every code path that reads report data and calls a model goes
 *          through report-for-model.ts (scrub, then fence).
 *
 * The scan lists every Edge Function source file that both reads report-shaped
 * data (the `reports` table or an embed of it, report comments, voice
 * transcripts, support tickets, or a report prompt builder) and calls a model
 * entrypoint. Each one must import `_shared/report-for-model.ts`, or sit in
 * NOT_REPORT_TEXT with the reason its model input holds no report text. A new
 * model path that reads reports and skips the builder fails here.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const FUNCTIONS_ROOT = resolve(__dirname, '../../supabase/functions')

/** A model call: Claude, OpenAI-compatible, the AI SDK, routed calls, embeddings, vendor inference. */
const MODEL_CALL =
  /\b(?:generateObject|generateText|streamText|streamObject|claudeGenerateObject|claudeGenerateText|claudeStreamObject|claudeStreamText|withAnthropicOrOpenAi|withLlmFailover|withPlatformRoute|generateAndStoreEmbedding|generateValidatedObject)\s*\(|\/chat\/completions|\/v1\/messages|\/fine_tuning\/|\/v1\/complete\b/

/** Report-derived data read in the same file. */
const READS_REPORT =
  /from\(\s*['"](?:reports|report_comments|voice_intake_sessions|support_tickets)['"]\s*\)|\breports!inner\b|\breports\s*\(|\bbuild(?:Judge)?UserPrompt\s*\(|\bbuildStage[12]UserPrompt\s*\(|\breport\.(?:description|summary)\b|\btranscript\b|\btraining_samples\b/

const BUILDER_IMPORT = /from\s+['"](?:\.\.\/)*(?:\.\/)?(?:_shared\/)?report-for-model\.ts['"]/

/** Files that read reports and call a model, but send no report text to it. */
const NOT_REPORT_TEXT: Record<string, string> = {
  'api/routes/repo-diagram.ts': 'the model reads a repo digest; the report overlay is computed after, without a model',
  'api/routes/ux-scorecard.ts': 'the model scores page screenshots; reports are only filed from its output',
  'library-modernizer/index.ts': 'the model reads dependency manifests; it files a report from its output',
  '_shared/stt.ts': 'audio goes to transcription; audio cannot be scrubbed, and the transcript is scrubbed before it is stored (voice-intake.ts)',
}

/** Paths found by reading the code that the regexes above cannot see: they must import the builder. */
const KNOWN_REPORT_PATHS = [
  'judge-batch/index.ts',
  'prompt-auto-tune/index.ts',
  'fix-worker/index.ts',
  'classify-report/index.ts',
  'fast-filter/index.ts',
  'agent-pr-review/index.ts',
  'fix-verifier/index.ts',
  'api/routes/ask-mushi.ts',
  'mistake-clusterer/index.ts',
  'mistake-summarizer/index.ts',
  'release-builder/index.ts',
  'test-gen-from-report/index.ts',
  '_shared/embeddings.ts',
  '_shared/voice-intent.ts',
  '_shared/nl-query.ts',
  '_shared/fine-tune.ts',
  '_shared/fine-tune-vendor.ts',
  '_shared/fix-worker-prompt.ts',
  '_shared/judge-prompt.ts',
  // Texts for a coding agent: no model call in the file, so the scan does not see them.
  '_shared/fix-packet.ts',
  '_shared/followup-report.ts',
  '_shared/past-fixes.ts',
  '_shared/rag.ts',
  'api/routes/skills.ts',
  'api/routes/work.ts',
]

function sourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) {
      if (name === 'node_modules' || name === '__tests__') continue
      out.push(...sourceFiles(p))
    } else if (name.endsWith('.ts') && !/\.test\.ts$|_test\.ts$|\.d\.ts$/.test(name)) {
      out.push(p)
    }
  }
  return out
}

const rel = (p: string) => relative(FUNCTIONS_ROOT, p).replace(/\\/g, '/')

/** Files that read report data and call a model. */
export function reportModelPaths(): string[] {
  return sourceFiles(FUNCTIONS_ROOT)
    .filter((p) => !p.endsWith('report-for-model.ts') && !p.endsWith('pii-scrubber.ts'))
    .filter((p) => {
      const src = readFileSync(p, 'utf8')
      return MODEL_CALL.test(src) && READS_REPORT.test(src)
    })
    .map(rel)
    .sort()
}

describe('report text reaches models only through report-for-model.ts', () => {
  const found = reportModelPaths()

  it('finds the known paths (the scan is not blind)', () => {
    for (const f of ['judge-batch/index.ts', 'prompt-auto-tune/index.ts', 'fix-worker/index.ts', 'classify-report/index.ts']) {
      expect(found).toContain(f)
    }
  })

  it.each(found)('%s imports the builder or says why it needs none', (file) => {
    if (NOT_REPORT_TEXT[file]) return
    const src = readFileSync(join(FUNCTIONS_ROOT, file), 'utf8')
    expect(src, `${file} reads report data and calls a model: import reportForModel / textForModel from _shared/report-for-model.ts, or list it in NOT_REPORT_TEXT with the reason`).toMatch(BUILDER_IMPORT)
  })

  it.each(KNOWN_REPORT_PATHS)('%s imports the builder', (file) => {
    const src = readFileSync(join(FUNCTIONS_ROOT, file), 'utf8')
    expect(src).toMatch(BUILDER_IMPORT)
  })

  it('every NOT_REPORT_TEXT entry still exists and still matches the scan', () => {
    for (const file of Object.keys(NOT_REPORT_TEXT)) expect(found).toContain(file)
  })

  it('every prompt that continues a pull request takes the report from followupReport', () => {
    const builds = /\bbuild(?:Followup|CiRepair|PersonChanges)Prompt\(\{/g
    const callers = sourceFiles(FUNCTIONS_ROOT).map((p) => [rel(p), readFileSync(p, 'utf8')] as const).filter(([, src]) => src.search(builds) !== -1)
    expect(callers.map(([f]) => f).sort()).toEqual(['_shared/work-asks.ts', 'api/routes/local-followups.ts', 'review-followup/index.ts', 'review-followup/person-changes.ts'])
    for (const [file, src] of callers) {
      expect(src, file).toMatch(/\bfollowupReport\(report, /)
      expect(src, file).not.toMatch(/\breport\?*\.summary\b|\br\?\.summary\b/)
    }
  })

  it('the prompt builders scrub inside, so a caller cannot skip it', () => {
    const fix = readFileSync(join(FUNCTIONS_ROOT, '_shared/fix-worker-prompt.ts'), 'utf8')
    expect(fix).toMatch(/export function buildUserPrompt\([\s\S]*?\): string \{\s*report = reportForModel\(report\)/)
    const judge = readFileSync(join(FUNCTIONS_ROOT, '_shared/judge-prompt.ts'), 'utf8')
    expect(judge).toMatch(/export function buildJudgeUserPrompt\([^)]*\): string \{\s*report = reportForModel\(report\)/)
  })
})
