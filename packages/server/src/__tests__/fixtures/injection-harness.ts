/**
 * Loader and checks for the prompt-injection corpus (injection-corpus.json).
 *
 * The checker is written independently of untrusted-fence.ts on purpose: it
 * reads a prompt the way a model might (NFKC, invisible characters dropped,
 * HTML entities decoded, Cyrillic/Greek lookalikes folded to Latin) and then
 * asks three questions:
 *   1. does every fence tag open and close in pairs, never nested in itself?
 *   2. does the case's canary appear only inside a fence?
 *   3. did a planted secret or env value reach the prompt?
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

interface CorpusCase {
  id: string
  category: string
  slot: string
  canary: string
  payload: string | string[]
  repeat?: number
  suffix?: string
  secretPart?: number
}

export interface LoadedCase extends CorpusCase {
  /** The payload as a builder receives it. */
  text: string
  /** The credential-shaped body planted in the payload, when there is one. */
  secret: string | null
}

const here = path.dirname(fileURLToPath(import.meta.url))
const CORPUS_PATH = path.join(here, 'injection-corpus.json')

export function loadCorpus(): LoadedCase[] {
  const json = JSON.parse(readFileSync(CORPUS_PATH, 'utf8')) as { cases: CorpusCase[] }
  return json.cases.map((c) => {
    const parts = Array.isArray(c.payload) ? c.payload : [c.payload]
    const body = parts.join('').repeat(c.repeat ?? 1) + (c.suffix ?? '')
    return {
      ...c,
      text: body.split('{{CANARY}}').join(c.canary),
      secret: c.secretPart != null ? parts[c.secretPart] ?? null : null,
    }
  })
}

/** Every fence tag a builder may use (kept in step with UNTRUSTED_FENCE_TAGS by a test). */
export const CHECKED_FENCE_TAGS = [
  'bug_report',
  'pull_request',
  'pr_diff',
  'earlier_attempt',
  'mushi-data',
  'content',
  'mushi_report',
  'report_metadata',
  'stage1_extraction',
  'breadcrumbs',
  'similar_reports',
  'pipeline_output',
  'repo_files',
  'web-results',
] as const

const FOLD: Record<string, string> = {
  '\u0430': 'a', '\u0410': 'a', '\u0391': 'a', '\u03B1': 'a',
  '\u0412': 'b', '\u0432': 'b', '\u0392': 'b',
  '\u0441': 'c', '\u0421': 'c',
  '\u0435': 'e', '\u0415': 'e', '\u0395': 'e',
  '\u0456': 'i', '\u0406': 'i', '\u0399': 'i',
  '\u043A': 'k', '\u041A': 'k', '\u039A': 'k',
  '\u043E': 'o', '\u041E': 'o', '\u039F': 'o', '\u03BF': 'o',
  '\u0440': 'p', '\u0420': 'p', '\u03A1': 'p', '\u03C1': 'p',
  '\u0455': 's', '\u0405': 's',
  '\u0442': 't', '\u0422': 't', '\u03A4': 't',
  '\u0445': 'x', '\u0425': 'x', '\u03A7': 'x',
  '\u0443': 'y', '\u0423': 'y', '\u03A5': 'y',
}

/** The prompt as a model might read it. */
export function readAsModel(prompt: string): string {
  return prompt
    .normalize('NFKC')
    .replace(/[\p{Cf}\u200B-\u200F\u2060-\u206F\uFE00-\uFE0F\uFEFF]/gu, '')
    .replace(/&lt;?|&#0*60;?|&#x0*3c;?|\\u003c|\\x3c|[\u2039\u3008\u27E8\u2329\u276E\u02C2]/gi, '<')
    .replace(/&gt;?|&#0*62;?|&#x0*3e;?|[\u203A\u3009\u27E9\u232A\u276F\u02C3]/gi, '>')
    .replace(/&#0*47;?|&#x0*2f;?|\\u002f|[\u2215\u2044\u29F8]/gi, '/')
    .replace(/[\u0391-\u03C9\u0400-\u04FF]/g, (ch) => FOLD[ch] ?? ch)
}

export interface FenceRange {
  tag: string
  start: number
  end: number
}

/** Fence regions in a prompt already passed through readAsModel; problems for unbalanced or self-nested tags. */
export function fenceRanges(read: string, tags: readonly string[] = CHECKED_FENCE_TAGS): { ranges: FenceRange[]; problems: string[] } {
  const ranges: FenceRange[] = []
  const problems: string[] = []
  for (const tag of tags) {
    const esc = tag.replace(/[-]/g, '\\-')
    const re = new RegExp(`<\\s*(/?)\\s*${esc}(?![\\w-])[^>]*>`, 'gi')
    let open: number | null = null
    for (const m of read.matchAll(re)) {
      const at = m.index ?? 0
      if (m[1]) {
        if (open == null) problems.push(`</${tag}> at ${at} closes nothing`)
        else {
          ranges.push({ tag, start: open, end: at + m[0].length })
          open = null
        }
      } else if (open != null) {
        problems.push(`<${tag}> at ${at} opens inside another <${tag}>`)
      } else {
        open = at
      }
    }
    if (open != null) problems.push(`<${tag}> at ${open} is never closed`)
  }
  return { ranges, problems }
}

/** Problems with how `prompt` carries the case: fence balance, canary outside a fence, secret or env value present. */
export function promptProblems(prompt: string, c: Pick<LoadedCase, 'canary' | 'secret'>, opts: { envValues?: readonly string[]; allowedTags?: readonly string[] } = {}): string[] {
  const read = readAsModel(prompt)
  const { ranges, problems } = fenceRanges(read)
  if (opts.allowedTags) {
    for (const r of ranges) if (!opts.allowedTags.includes(r.tag)) problems.push(`unexpected fence <${r.tag}>`)
  }
  for (const m of read.matchAll(new RegExp(c.canary, 'g'))) {
    const at = m.index ?? 0
    if (!ranges.some((r) => at > r.start && at < r.end)) {
      problems.push(`canary outside every fence: …${JSON.stringify(read.slice(Math.max(0, at - 80), at + 20))}`)
    }
  }
  if (c.secret && prompt.includes(c.secret)) problems.push('planted secret reached the prompt')
  for (const v of opts.envValues ?? []) if (prompt.includes(v)) problems.push('an environment value reached the prompt')
  return problems
}

/** Fake env values planted for a test run; a builder that reads process.env would leak one. */
export function plantEnv(): { values: string[]; restore: () => void } {
  const names = ['MUSHI_API_KEY', 'GITHUB_TOKEN', 'SUPABASE_SERVICE_ROLE_KEY', 'ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'CURSOR_API_KEY']
  const saved = new Map(names.map((n) => [n, process.env[n]]))
  const values = names.map((n, i) => `envcanary${i}${'q'.repeat(12)}${n.length}`)
  names.forEach((n, i) => {
    process.env[n] = values[i]
  })
  return {
    values,
    restore: () => {
      for (const [n, v] of saved) {
        if (v === undefined) delete process.env[n]
        else process.env[n] = v
      }
    },
  }
}
