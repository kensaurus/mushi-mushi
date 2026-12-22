/**
 * The product is "Mushi Mushi" in every string a person reads in the console, never "Mushi" alone
 * (owner's quality bar; completion review 2026-12-14: Home's "Update the Mushi SDK …", the Signals
 * intro's "Guesses Mushi made on its own…" and about 170 more).
 *
 * Kept as they are, each with why:
 *   - "Ask Mushi": the assistant's own name, as the docs write it;
 *   - "Mushi check": the GitHub check's own name (server pr-check.ts PR_CHECK_NAME), which a
 *     repository's required checks match;
 *   - "Mushi report <id>": the line a pull request carries so the server links it to its report;
 *   - "Send to Mushi": the button in Lazycow Studio that the connect code is pasted after
 *     (components/releases/AppVideoActions.tsx);
 *   - code (identifiers such as `Mushi.init`, packages, paths), and the files listed in SKIP.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const SRC = resolve(__dirname, '..')

/** Files whose "Mushi" words are not console text, each with why. */
const SKIP: Readonly<Record<string, string>> = {
  'components/report-detail/fixPrompt.ts': 'a prompt for a coding agent, with the "Mushi report <id>" line the server parses',
  'lib/track.ts': 'errors for developers of the console',
  'lib/sdkSnippets.ts': 'code to paste (import { Mushi })',
  'components/inventory/inventoryView.ts': 'code to paste',
  'lib/sdkLockfileHelper.ts': "a workflow file written into the customer's repository",
  'pages/LoginPage.tsx': 'the two-word logo, one word per element',
  'lib/mushi-self.ts': "the console's own SDK set-up",
}

/** A lone "Mushi": not "Mushi Mushi", not code, not one of the kept names above. */
const LONE = /(?<!Mushi )(?<!Ask )(?<!press Send to )\bMushi\b(?! Mushi)(?! check\b)(?! report\b)(?![-_./@A-Za-z0-9])/

/** Code with comments removed: block comments, JSX comments, and `//` comments. */
function code(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1')
}

/** String literals ('…', "…", `…`) and JSX text (>…<), the places a person can read. */
const LITERALS = /'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`|>[^<>{}]+</g

function sourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) out.push(...sourceFiles(p))
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.(ts|tsx)$/.test(name) && !name.endsWith('.d.ts')) out.push(p)
  }
  return out
}

describe('the product is "Mushi Mushi" in console text', () => {
  it('finds no "Mushi" alone in a string a person reads', () => {
    const found: string[] = []
    for (const file of sourceFiles(SRC)) {
      const rel = relative(SRC, file).replace(/\\/g, '/')
      if (SKIP[rel]) continue
      for (const m of code(readFileSync(file, 'utf8')).matchAll(LITERALS)) {
        const lit = m[0]
        // Package names and import paths ('mushi-mushi', '@mushi-mushi/…').
        if (/^['"`]@?mushi/i.test(lit)) continue
        if (LONE.test(lit)) found.push(`${rel}: ${lit.replace(/\s+/g, ' ').trim().slice(0, 120)}`)
      }
    }
    expect(found).toEqual([])
  })

  it('every skipped file still exists (stale entries are removed)', () => {
    for (const rel of Object.keys(SKIP)) expect(() => statSync(join(SRC, rel))).not.toThrow()
  })

  it('would catch the strings this replaced, and keeps the names that stay', () => {
    for (const old of ["'Update the Mushi SDK'", '"Guesses Mushi made on its own."', '>Mushi could not read your apps.<', '>Send to Mushi<', "'Mushi\\'s fixer'"]) expect(LONE.test(old), old).toBe(true)
    for (const kept of ["'Mushi Mushi could not'", "'Ask Mushi'", '>press Send to Mushi and paste<', "'Turn on Mushi check'", '"Mushi report: 42"', "'Mushi.init'"]) expect(LONE.test(kept), kept).toBe(false)
  })
})
