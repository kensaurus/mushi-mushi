/**
 * A flat section has no corners (ADR 0099; owner shots 2026-12-06: "Add skill source" showed
 * only a top border with rounded corners, half a card). `card-flat` (SurfacePanel) is a hairline
 * on top and nothing else, so a `rounded-*` class on it draws two curved ends on a straight line.
 * Use a plain flat section, or a full hairline Card.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { describe, expect, it } from 'vitest'

const SRC = join(__dirname, '..')

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) sourceFiles(p, out)
    else if (name.endsWith('.tsx') && !/\.test\.tsx$/.test(name)) out.push(p)
  }
  return out
}

describe('flat sections have no corners (ADR 0099)', () => {
  it('never gives a SurfacePanel or card-flat a rounded-* class', () => {
    const halfCards: string[] = []
    for (const file of sourceFiles(SRC)) {
      const lines = readFileSync(file, 'utf8').split('\n')
      lines.forEach((line, i) => {
        const panel = /<SurfacePanel\b[^>]*className="([^"]*)"/.exec(line)?.[1]
        const flat = /\bcard-flat\b[^"'`]*/.exec(line)?.[0]
        const cls = `${panel ?? ''} ${flat ?? ''}`
        if (/\brounded-(?!none\b)[\w[\]-]+/.test(cls)) halfCards.push(`${relative(SRC, file).split(sep).join('/')}:${i + 1}`)
      })
    }
    expect(halfCards).toEqual([])
  })
})
