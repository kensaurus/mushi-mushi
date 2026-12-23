/**
 * What the CLI prints for people carries no terminal control characters, and
 * every source file prints through print.ts or prompts.ts.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { printErrLine, printFile, printLine, safeText } from './print.js'

const SRC = fileURLToPath(new URL('.', import.meta.url))

describe('safeText', () => {
  it('takes out both control ranges and the direction characters', () => {
    const codes = [...Array(32).keys(), ...Array.from({ length: 33 }, (_, i) => 0x7f + i), 0x061c, 0x200e, 0x200f, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069].filter((c) => c !== 9 && c !== 10)
    for (const c of codes) expect(safeText(`a${String.fromCharCode(c)}é`), c.toString(16)).toBe('aé')
  })

  it('keeps words, line breaks, tabs and other scripts', () => {
    const text = 'Save fails\n\tat checkout: 保存 שלום 👩‍💻 é'
    expect(safeText(text)).toBe(text)
    expect(safeText('one\r\ntwo')).toBe('one\ntwo')
  })

  it('a colour goes as a whole, and an open sequence hides nothing after it', () => {
    expect(safeText('\u001b[31mred\u001b[0m')).toBe('red')
    expect(safeText('\u001b]0;title and the rest')).toBe(']0;title and the rest')
  })
})

describe('printing', () => {
  afterEach(() => vi.restoreAllMocks())

  it('cleans text and errors, and leaves other values alone', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    printLine('a\u001b[2Kb', 3)
    printErrLine(new Error('no\u009b2Jpe'))
    expect(log).toHaveBeenCalledWith('ab', 3)
    expect(String(err.mock.calls[0]![0])).toContain('Error: nope')
  })

  it('a file is byte for byte unless it goes to a terminal', () => {
    const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
    const tty = process.stdout.isTTY
    try {
      process.stdout.isTTY = false
      printFile('a\u0007b')
      process.stdout.isTTY = true
      printFile('a\u0007b')
    } finally {
      process.stdout.isTTY = tty
    }
    expect(write.mock.calls.map((c) => c[0])).toEqual(['a\u0007b', 'ab'])
  })
})

/** JSON.stringify(...) and nothing else, with or without a line break after it. */
function isJson(node: ts.Expression | undefined): boolean {
  if (!node) return false
  if (ts.isCallExpression(node)) return node.expression.getText() === 'JSON.stringify'
  const isBreak = (n: ts.Expression) => ts.isStringLiteral(n) && n.text === '\n'
  if (ts.isBinaryExpression(node)) return node.operatorToken.kind === ts.SyntaxKind.PlusToken && isJson(node.left) && isBreak(node.right)
  return ts.isTemplateExpression(node) && node.head.text === '' && node.templateSpans.length === 1 && node.templateSpans[0]!.literal.text === '\n' && isJson(node.templateSpans[0]!.expression)
}

/** The places in a source file that print without print.ts or prompts.ts. */
function directPrints(source: string): string[] {
  // Every direct print names one of these, so the other files need no parsing.
  if (!/console|stdout|stderr|@clack|readline/.test(source)) return []
  const file = ts.createSourceFile('x.ts', source, ts.ScriptTarget.Latest, true)
  const found: string[] = []
  const visit = (node: ts.Node): void => {
    // The text of a node is slow to read, so only the few that can match are read.
    const may = ts.isPropertyAccessExpression(node) && ((ts.isIdentifier(node.expression) && node.expression.text === 'console') || /^(write|end)$/.test(node.name.text))
    const name = may ? node.getText().replace(/\s+/g, '') : ''
    if (/^console\.\w+$/.test(name) || /^process\.std(out|err)\.(write|end)$/.test(name)) {
      const call = ts.isCallExpression(node.parent) && node.parent.expression === node ? node.parent : null
      const clears = name === 'console.clear' && call?.arguments.length === 0
      if (!clears && !(call && call.arguments.length === 1 && isJson(call.arguments[0]))) found.push(`${file.getLineAndCharacterOfPosition(node.getStart()).line + 1}: ${node.parent.getText().slice(0, 100)}`)
    }
    const loaded = ts.isImportDeclaration(node) ? node.moduleSpecifier : ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || node.expression.getText() === 'require') ? node.arguments[0] : undefined
    if (loaded && ts.isStringLiteralLike(loaded) && /^(@clack\/|(node:)?(console|readline)(\/|$))/.test(loaded.text)) found.push(node.getText())
    ts.forEachChild(node, visit)
  }
  visit(file)
  return found
}

describe('every file prints through print.ts', () => {
  it('the check sees a direct print, and lets JSON through', () => {
    expect(directPrints('console.log(`Title: ${r.title}`)')).toHaveLength(1)
    expect(directPrints('console.log(JSON.stringify(a), r.title)')).toHaveLength(1)
    expect(directPrints('process.stdout.write(r.title)')).toHaveLength(1)
    expect(directPrints('rows.forEach(console.log)')).toHaveLength(1)
    expect(directPrints("import * as p from '@clack/prompts'")).toHaveLength(1)
    expect(directPrints("const p = await import('@clack/prompts')")).toHaveLength(1)
    expect(directPrints("const { createInterface } = await import('node:readline')")).toHaveLength(1)
    expect(directPrints('console.clear()')).toEqual([])
    expect(directPrints('console.log(JSON.stringify(a, null, 2)); process.stdout.write(JSON.stringify(a) + "\\n"); process.stdout.write(`${JSON.stringify(a)}\\n`)')).toEqual([])
  })

  it('no source file has one', () => {
    const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : /\.ts$/.test(e.name) && !/\.test\.ts$/.test(e.name) ? [join(dir, e.name)] : []))
    const all = files(SRC)
    expect(all.length).toBeGreaterThan(80)
    const own = new Set(['print.ts', 'prompts.ts', 'test-harness.ts'])
    const found = all.filter((f) => !own.has(relative(SRC, f))).flatMap((f) => directPrints(readFileSync(f, 'utf8')).map((p) => `${relative(SRC, f)}:${p}`))
    expect(found).toEqual([])
  }, 20_000) // parses about a hundred files, next to other suites on a busy machine
})
