/**
 * The product is "Mushi Mushi" in every string the edge functions send to a person (API errors,
 * reasons, notifications, emails, Slack/Discord/Telegram text, pull request bodies, pages, MCP
 * text), never "Mushi" alone (owner's quality bar, 2026-12-14). The server sibling of
 * apps/admin/src/lib/productName.test.ts.
 *
 * Kept as they are, each with why:
 *   - "Mushi check": the GitHub check's own name (pr-check.ts PR_CHECK_NAME), which a repository's
 *     required checks match;
 *   - "Mushi verify": the verify check's name (fix-verify.ts VERIFY_CHECK_NAME), matched against
 *     check runs from workflows already in customers' repositories;
 *   - "Mushi report <id>": the line a pull request carries so the server links it to its report;
 *   - "Mushi verdict:": the first line an agent writes, parsed by cloud-agent-no-pr.ts and the CLI;
 *   - "Mushi screens": the capture workflow's name in customers' repositories;
 *   - "Ask Mushi": the assistant's own name, as the docs write it;
 *   - code (`Mushi.init`, `import { Mushi }`, headers such as X-Mushi-…, MushiRadar), and the files
 *     and strings listed in SKIP and KEEP.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const FUNCTIONS = resolve(__dirname, '../../supabase/functions')

/** Files whose "Mushi" words are not text for a person, or cannot change here, each with why. */
const SKIP: Readonly<Record<string, string>> = {
  'mcp/docs-index.ts': 'generated from apps/docs (scripts/gen-mcp-docs-index.mjs); never hand-edited',
  '_shared/judge-prompt.ts': 'a model prompt guarded by the eval record (ADR 0089): a change needs a new eval run',
  '_shared/plain-writing.ts': 'a model prompt guarded by the eval record (ADR 0089): a change needs a new eval run',
  '_shared/fix-agent-contract.ts': 'byte-identical with the CLI copy (packages/cli fix-agent-contract.ts), which an agent prompt carries',
  '_shared/ai-scan/core.ts': 'byte-identical with the CLI copy (packages/cli ai-scan/core.ts); renaming it is a CLI release',
  '_shared/dtcg.ts': 'byte-identical with the CLI copy (packages/cli recipe/engine/dtcg.ts); renaming it is a CLI release',
  '_shared/secret-patterns.ts': "byte-identical with the CLI copy, whose radar/scan.ts matches the 'Mushi API key' label",
  'mcp/feature-groups.ts': 'byte-identical with packages/mcp/src/feature-groups.ts (check:catalog-sync); renaming it is an MCP release',
  '_shared/verify-workflow.ts': "a workflow file written into the customer's repository (its job name is the Mushi verify check)",
  '_shared/security-workflow.ts': "a workflow file written into the customer's repository",
  '_shared/sdk-lockfile-helper-pr.ts': "a workflow file written into the customer's repository (admin's sdkLockfileHelper.ts twin)",
}

/** Single strings kept in files that are otherwise checked, each with why. */
const KEEP: ReadonlyArray<{ file: string; is: (text: string) => boolean; why: string }> = [
  { file: '_shared/work-flags.ts', is: (t) => t === 'Mushi worker', why: 'the Windows scheduled task the CLI installs is named this' },
  { file: 'mcp/index.ts', is: (t) => t.startsWith('Mushi turns bug reports'), why: 'SERVER_INSTRUCTIONS equals packages/mcp catalog.ts MUSHI_SERVER_INSTRUCTIONS (check:catalog-sync); an MCP release' },
  { file: '_shared/mushi-claude-workflow.ts', is: (t) => t.startsWith('name: Mushi Claude Code Fix') || /\bruns-on:/.test(t), why: "the YAML of the workflow file written into the customer's repository; the secret descriptions the console shows are checked" },
  { file: '_shared/ux-capture-workflow.ts', is: (t) => /^\s*(#|(- )?name:|if \[)/.test(t), why: "lines of the workflow file written into the customer's repository" },
  { file: '_shared/diff-read-gate.ts', is: (t) => t === 'Mushi could not tell whether a person read this diff', why: 'merge-queue rows stored before 2026-12-14 start with it' },
  { file: '_shared/expectation-contract.ts', is: (t) => t.startsWith('Whether the change is right: Mushi checks'), why: 'expectations stored before 2026-12-14 carry it (fix_attempts.expectation)' },
]

/** A lone "Mushi": not "Mushi Mushi", not code, not one of the kept names above. */
const LONE = /(?:(?<![-\w])|(?<=\\[nrt]))(?<!Mushi )(?<!Ask )(?<!\{ )Mushi(?! Mushi)(?! (?:check|report|verify|verdict|screens)\b)(?![_/@A-Za-z0-9])(?!-[A-Z0-9])(?!\.[A-Za-z_$])/

const BEFORE_REGEX = new Set(['return', 'typeof', 'case', 'in', 'of', 'new', 'delete', 'void', 'throw', 'else', 'do', 'yield', 'await', 'instanceof'])

/**
 * The text of every string literal: '…', "…" and the static parts of `…${…}…` (nested templates
 * too), skipping comments and regex literals. Agrees with the TypeScript parser on every function
 * file (checked when this was written); a regex over the source cannot, because nested templates
 * and regex literals make it read code as text.
 */
function stringTexts(src: string): string[] {
  const out: string[] = []
  const stack: Array<'brace' | 'tpl'> = []
  const n = src.length
  let i = 0
  let prev = ''
  const isId = (c: string | undefined) => !!c && /[A-Za-z0-9_$]/.test(c)
  const template = () => {
    const start = i
    while (i < n) {
      const c = src[i]
      if (c === '\\') { i += 2; continue }
      if (c === '`') { out.push(src.slice(start, i)); i++; prev = 'value'; return }
      if (c === '$' && src[i + 1] === '{') { out.push(src.slice(start, i)); i += 2; stack.push('tpl'); prev = 'op'; return }
      i++
    }
  }
  while (i < n) {
    const c = src[i]!
    if (c === '/' && src[i + 1] === '/') { while (i < n && src[i] !== '\n') i++; continue }
    if (c === '/' && src[i + 1] === '*') { const e = src.indexOf('*/', i + 2); i = e < 0 ? n : e + 2; continue }
    if (c === '/') {
      i++
      if (['id', 'value', ')', ']', '}'].includes(prev)) { prev = 'op'; continue }
      let inClass = false
      while (i < n && src[i] !== '\n') {
        const d = src[i]
        if (d === '\\') { i += 2; continue }
        if (d === '[') inClass = true
        else if (d === ']') inClass = false
        else if (d === '/' && !inClass) { i++; break }
        i++
      }
      while (isId(src[i])) i++
      prev = 'value'
      continue
    }
    if (c === "'" || c === '"') {
      const start = ++i
      while (i < n && src[i] !== c && src[i] !== '\n') { if (src[i] === '\\') i++; i++ }
      out.push(src.slice(start, i)); i++; prev = 'value'; continue
    }
    if (c === '`') { i++; template(); continue }
    if (c === '{') { stack.push('brace'); i++; prev = 'op'; continue }
    if (c === '}') { i++; if (stack.pop() === 'tpl') template(); else prev = '}'; continue }
    if (/[A-Za-z_$]/.test(c)) { const s = i; while (isId(src[i])) i++; prev = BEFORE_REGEX.has(src.slice(s, i)) ? 'op' : 'id'; continue }
    if (/[0-9]/.test(c)) { while (i < n && /[0-9A-Za-z_.]/.test(src[i]!)) i++; prev = 'value'; continue }
    if (c === ')' || c === ']') { prev = c; i++; continue }
    if (!/\s/.test(c)) prev = 'op'
    i++
  }
  return out
}

function sourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) { if (name !== 'node_modules') out.push(...sourceFiles(p)) }
    else if (/\.(ts|tsx)$/.test(name) && !/[._]test\.(ts|tsx)$/.test(name) && !name.endsWith('.d.ts')) out.push(p)
  }
  return out
}

describe('the product is "Mushi Mushi" in edge function text', () => {
  const files = sourceFiles(FUNCTIONS).map((f) => ({ rel: relative(FUNCTIONS, f).replace(/\\/g, '/'), texts: stringTexts(readFileSync(f, 'utf8')) }))

  it('finds no "Mushi" alone in a string a person reads', () => {
    const found: string[] = []
    for (const { rel, texts } of files) {
      if (SKIP[rel]) continue
      for (const t of texts) {
        if (!LONE.test(t)) continue
        if (KEEP.some((k) => k.file === rel && k.is(t))) continue
        found.push(`${rel}: ${t.replace(/\s+/g, ' ').trim().slice(0, 120)}`)
      }
    }
    expect(found).toEqual([])
  })

  it('every skipped file and kept string still exists (stale entries are removed)', () => {
    for (const rel of Object.keys(SKIP)) expect(() => statSync(join(FUNCTIONS, rel)), rel).not.toThrow()
    for (const k of KEEP) {
      const file = files.find((f) => f.rel === k.file)
      expect(file?.texts.some((t) => LONE.test(t) && k.is(t)), `${k.file}: ${k.why}`).toBe(true)
    }
  })

  it('would catch the strings this replaced, and keeps the names that stay', () => {
    for (const old of ['Mushi could not read the Cursor accounts. Try again.', 'so Mushi cannot tell.', 'reach Mushi.', "Mushi's fixer", '[Mushi] ', 'Made with Mushi: when', '\\n\\nMushi reads the verdict line']) expect(LONE.test(old), old).toBe(true)
    for (const kept of ['Mushi Mushi could not', 'Ask Mushi', 'Turn on Mushi check', 're-run Mushi verify', 'Mushi report: 42', '`Mushi verdict: already_fixed`', 'Start "Mushi screens"', 'Mushi.init', "import { Mushi } from 'mushi-mushi'", 'X-Mushi-Project-Id', 'MushiRadar/1']) expect(LONE.test(kept), kept).toBe(false)
  })

  it('reads string text the way the TypeScript parser does: nested templates, regex literals, comments', () => {
    const src = [
      "const a = 'one' // 'not text'",
      '/* `not text` */ const r = /["\'`]/g',
      'const b = `two ${x ? `three ${y}` : \'four\'} five`',
      'const c = n / 2 / 3, d = "six"',
    ].join('\n')
    expect(stringTexts(src)).toEqual(['one', 'two ', 'three ', '', 'four', ' five', 'six'])
  })
})
