/**
 * A text link is `<Btn variant="link">`, never a ghost button with its padding stripped.
 *
 * Ghost keeps its border and its minimum height, so `variant="ghost"` plus `!px-0` drew
 * "Sign up" inside a stray outlined box mid-sentence, and turned "Forgot your password?" and
 * "Sign in with SSO" into two more full-width boxes under the one solid button (live walk of
 * the sign-in page, 2026-12-05; ADR 0099: the rest of a section's actions are links).
 * A ghost Btn that strips its padding must also drop its border (`!border-0`), and should
 * simply be `variant="link"`.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { describe, expect, it } from 'vitest'

/** Opening JSX tags with their attributes (multi-line), as in flat-layout.test.tsx. */
const TAG_OPEN = /<([A-Za-z][\w.]*)\b((?:[^>"'{}/]|\/(?!>)|"[^"]*"|'[^']*'|\{(?:[^{}]|\{[^{}]*\})*\})*)\/?>/g

/** Lines where a ghost Btn strips its padding but keeps its border. */
function findGhostLinks(source: string): number[] {
  const lines: number[] = []
  for (const m of source.matchAll(TAG_OPEN)) {
    if (m[1] !== 'Btn') continue
    const attrs = m[2] ?? ''
    if (!/\bvariant="ghost"/.test(attrs)) continue
    // Tailwind v4 takes `!` before or after the class (`!px-0` and `px-0!`).
    if (!/(^|[\s"'`{])(!px-0|px-0!)(\s|$|["'`}])/.test(attrs)) continue
    if (/(^|[\s"'`{])(!border-0|border-0!)(\s|$|["'`}])/.test(attrs)) continue
    lines.push(source.slice(0, m.index).split('\n').length)
  }
  return lines
}

const SRC = join(__dirname, '..')

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) sourceFiles(p, out)
    else if (name.endsWith('.tsx') && !/\.test\.tsx$/.test(name)) out.push(p)
  }
  return out
}

describe('a text link is not a box', () => {
  it('finds a ghost Btn that strips its padding and keeps its border', () => {
    const boxed = `<p>Don't have an account?{' '}
      <Btn type="button" variant="ghost" size="sm" onClick={go} className={\`inline !px-0 !py-0 text-2xs \${LINK_ACCENT}\`}>
        Sign up
      </Btn></p>`
    expect(findGhostLinks(boxed)).toEqual([2])
    expect(findGhostLinks(`<Btn variant="link" size="sm" className="text-2xs">Sign up</Btn>`)).toEqual([])
    expect(findGhostLinks(`<Btn variant="ghost" className="!px-0 !border-0 !bg-transparent">x</Btn>`)).toEqual([])
    expect(findGhostLinks(`<Btn variant="ghost" size="sm">Refresh</Btn>`)).toEqual([])
    expect(findGhostLinks(`<Btn variant="ghost" className="px-0! py-0! text-xs">Back</Btn>`)).toEqual([1])
    expect(findGhostLinks(`<Btn variant="ghost" className="px-0! border-0!">Back</Btn>`)).toEqual([])
  })

  it('the sign-in page switches between sign in and sign up with accent links, never grey', () => {
    // Lead, 2026-12-05: a link that is a new person's next step keeps the accent ink.
    const source = readFileSync(join(SRC, 'pages/LoginPage.tsx'), 'utf8')
    const footer = /(Don't have an account\?|Already have an account\?|Remember your password\?|Prefer a password\?)\{' '\}\s*<Btn\b([^>]*)>/g
    const switches = [...source.matchAll(footer)]
    expect(switches).toHaveLength(4)
    for (const m of switches) expect(m[2], m[1]).toMatch(/\bvariant="linkAccent"/)
  })

  it('no console source draws a text link as a ghost box', () => {
    const hits: string[] = []
    for (const file of sourceFiles(SRC)) {
      const rel = relative(SRC, file).split(sep).join('/')
      for (const line of findGhostLinks(readFileSync(file, 'utf8'))) hits.push(`${rel}:${line}`)
    }
    expect(hits).toEqual([])
  })
})
