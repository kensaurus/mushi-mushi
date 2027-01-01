/**
 * Most people run the CLI as `npx mushi-mushi` and have no `mushi` on their
 * machine; the npm package named `mushi` is somebody else's. So a command the
 * CLI tells them to type is written `npx mushi-mushi <command>`, which also
 * works after a global install.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { expect, it } from 'vitest'

const SRC = fileURLToPath(new URL('.', import.meta.url))
const files = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : /\.ts$/.test(e.name) && !/\.test\.ts$/.test(e.name) ? [join(dir, e.name)] : []))
const sources = files(SRC).map((f) => ({ name: relative(SRC, f).replace(/\\/g, '/'), code: readFileSync(f, 'utf8') }))

/** Every top-level command, as registered. */
const COMMANDS = new Set(sources.flatMap((s) => [...s.code.matchAll(/\bprogram\s*\.command\(\s*'([a-z-]+)/g)].map((m) => m[1]!)))

/** The name of the command, not something to type: markers that are matched or stored, credits, and the shell completion of an installed `mushi`. */
const NOT_TYPED = [
  /^agent-notes\.ts:.*mushi:start/,
  // RULES_BEFORE_MARKERS: the old text an old file is recognised by. It never changes.
  /^agent-notes\.ts:.*`mushi sync-lessons`/,
  /^completion\.ts:/,
  /^commands\/completion-cli\.ts:/,
  /^connect\.ts:.*added by mushi connect/,
  /^(commands\/|nudge|runner\/hooks).*(Written|Generated|auto-updated) by/,
  /^commands\/selfhost\.ts:.*mushi selfhost up — deploying/,
  /^commands\/setup\.ts:.*\[mushi setup\]/,
  /^commands\/work.*(Made by a local|Closed by mushi work|WORK_(STOPPED|INFRA)_PREFIX|done\(null)/,
  /^commands\/worker\.ts:.*`mushi work --daemon`/,
  /^worker\/daemon\.ts:.*`mushi worker: /,
  /^worker\/install\.ts:.*local worker \(mushi work --daemon\)/,
  /^worker\/sandbox\.ts:/,
  /^commands\/ux\.ts:.*npm_command === 'exec'/,
  // Only somebody who installed the CLI sees these two.
  /^init\.ts:.*mushi upgrade --self/,
  /^init\.ts:.*not mushi setup/,
]

/** The name in a sentence about the command. */
const NAMED = /^mushi work (would|needs|also|opened)\b/

function bareCommands(name: string, code: string): string[] {
  if (!/(?<![\w@/.-])mushi [a-z<]/.test(code)) return []
  const file = ts.createSourceFile('x.ts', code, ts.ScriptTarget.Latest, true)
  const lines = code.split('\n')
  const found: string[] = []
  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddleOrTemplateTail(node)) {
      const text = node.getText()
      for (const m of text.matchAll(/(?<![\w@/.-])mushi (<command>|[a-z-]+)/g)) {
        if (NAMED.test(text.slice(m.index))) continue
        if (m[1] !== '<command>' && !COMMANDS.has(m[1]!)) continue
        const at = file.getLineAndCharacterOfPosition(node.getStart() + m.index).line
        const line = `${name}:${lines[at]!.trim()}`
        if (!NOT_TYPED.some((re) => re.test(line))) found.push(`${name}:${at + 1}: ${lines[at]!.trim().slice(0, 140)}`)
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
  return found
}

it('sees a command that only works after a global install', () => {
  expect(COMMANDS.size).toBeGreaterThan(50)
  expect(bareCommands('x.ts', "const a = 'Run `mushi login` first'")).toHaveLength(1)
  expect(bareCommands('x.ts', 'const a = `next: mushi fixes verify ${id}`')).toHaveLength(1)
  expect(bareCommands('x.ts', "const a = 'Run `npx mushi-mushi login`, then ask for the mushi tools'")).toEqual([])
})

it('the CLI only tells people to type commands that work without an install', () => {
  expect(sources.flatMap((s) => bareCommands(s.name, s.code))).toEqual([])
}, 20_000) // parses about a hundred files
