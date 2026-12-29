#!/usr/bin/env node
/**
 * Every `npx <name>` (also pnpm dlx, yarn dlx, bunx, npm exec) people copy from us must name the package they
 * should get. npx takes a package name: a command name only works while the right package is already
 * installed, and otherwise fetches whatever package has that name.
 *
 *   node scripts/check-npx-commands.mjs     # part of check:site-urls
 *
 * 1. Docs, READMEs, skills, workflows and templates: the name is a package this repo publishes or one in KNOWN.
 *    Markdown counts inside code only, so prose such as "run it with npx and…" is left alone.
 * 2. Source files: no bare command name of ours (`npx mushi-plugin`). Write `npx -p <package> <command>`.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

/** Other people's packages we tell readers to run. Look at the package's npm page before adding a name. */
const KNOWN = new Set([
  '@anthropic-ai/claude-code', '@capacitor/assets', '@capgo/cli', '@modelcontextprotocol/codemod', '@modelcontextprotocol/inspector',
  '@react-native-community/cli', '@smithery/cli', '@vscode/vsce', 'astro', 'create-expo-app', 'create-next-app', 'cross-env', 'eas-cli',
  'eslint', 'expo', 'install-expo-modules', 'jest', 'jscpd', 'migrate-to-vite', 'next', 'npm', 'ovsx', 'playwright', 'pnpm', 'pod-install', 'serve',
  'skills', 'supabase', 'sv', 'tsx', 'vercel', 'vite', 'vitest', 'wrangler',
  '@kensaurus/skills', // kenji skills: our own, published from another repo; mushi-triage names it
])

/** Commands of a tool the reader's project already has installed. Their names are not the tool's npm package. */
const INSTALLED = new Set([
  'cap', // @capacitor/cli, a dev dependency of every Capacitor app
  'tsc', // typescript
])

/** Stand-ins for a package name in our own explanations (`npx -y pkg@latest`). */
const PLACEHOLDER = new Set(['pkg'])

/** Source headers that predate this check. npm does not ship them; fix each with that plugin's next release. */
const KNOWN_SOURCE = new Set(
  ['bugsnag', 'crashlytics', 'discord', 'github-issues', 'msteams', 'pagerduty', 'rollbar', 'sentry'].map((p) => `packages/plugin-${p}/src/server.ts`),
)

const RUNNER = /(?<![\w./-])(?:npx|pnpx|bunx|(?:pnpm|yarn) dlx|npm exec)((?:[ \t]+[^\s`'"|;&<>()\\,]+|[ \t]+"[^"\n]*")+)/g
const CONFIG = /["']?command["']?\s*[:=]\s*["']npx["']\s*,?\s*["']?args["']?\s*[:=]\s*\[([^\]]*)\]/g

const packageOf = (spec) => spec.replace(/^(@?[^@]+)@.*$/, '$1').replace(/[.:]+$/, '')

/** The packages one argument list makes npx fetch. */
export function fetched(args) {
  const named = []
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    if (a === '-p' || a === '--package') named.push(args[++i] ?? '')
    else if (a.startsWith('--package=')) named.push(a.slice(10))
    else if (a === '-c' || a === '--call' || a === '--') continue
    else if (a.startsWith('-')) continue
    else return (named.length ? named : [a]).map(packageOf)
  }
  return named.map(packageOf)
}

/** Every package the text tells someone to run: [{ line, name }]. Placeholders such as <package> are skipped. */
export function runs(text) {
  const out = []
  const add = (index, args) => {
    for (const name of fetched(args)) if (/^(@[\w.-]+\/)?[a-z0-9][\w.-]*$/i.test(name)) out.push({ line: text.slice(0, index).split('\n').length, name })
  }
  for (const m of text.matchAll(RUNNER)) add(m.index, (m[1].match(/"[^"]*"|\S+/g) ?? []).map((a) => a.replace(/"/g, '')))
  for (const m of text.matchAll(CONFIG)) add(m.index, (m[1].match(/["'][^"']*["']/g) ?? []).map((a) => a.slice(1, -1)))
  return out
}

/** Markdown with everything outside code blanked, so line numbers stay right. */
export function codeOnly(text) {
  const keep = new Uint8Array(text.length)
  for (const re of [/^[ \t>]*(`{3,}|~{3,})[^\n]*\n[\s\S]*?^[ \t>]*\1/gm, /`[^`\n]+`/g, /\{`[^`]*`\}/g, /<(pre|code)\b[\s\S]*?<\/\1>/g]) {
    for (const m of text.matchAll(re)) keep.fill(1, m.index, m.index + m[0].length)
  }
  return [...Array(text.length).keys()].map((i) => (keep[i] || text[i] === '\n' ? text[i] : ' ')).join('')
}

export function problems(file, text, { published, commands }) {
  const markdown = /\.mdx?$/.test(file)
  const copied = markdown || /\.(ya?ml|sh|json|toml)$/.test(file) || /(^|\/)templates?\//.test(file)
  return runs(markdown ? codeOnly(text) : text).flatMap(({ line, name }) => {
    const owner = commands.get(name)
    if (owner && !published.has(name)) return KNOWN_SOURCE.has(file) ? [] : [`${file}:${line}  \`npx ${name}\` is a command, not a package. Write: npx -p ${owner} ${name}`]
    if (copied && !published.has(name) && !KNOWN.has(name) && !INSTALLED.has(name) && !PLACEHOLDER.has(name)) return [`${file}:${line}  \`npx ${name}\` is not a package of ours or a known one (KNOWN in scripts/check-npx-commands.mjs)`]
    return []
  })
}

/** Our published packages, and the package behind each command they install. */
export function ours(root = ROOT) {
  const published = new Set()
  const commands = new Map()
  for (const dir of readdirSync(path.join(root, 'packages'))) {
    const file = path.join(root, 'packages', dir, 'package.json')
    if (!existsSync(file)) continue
    const pkg = JSON.parse(readFileSync(file, 'utf8'))
    if (pkg.private) continue
    published.add(pkg.name)
    if (pkg.bin && typeof pkg.bin === 'object') for (const c of Object.keys(pkg.bin)) commands.set(c, pkg.name)
  }
  return { published, commands }
}

function main() {
  const files = execFileSync('git', ['ls-files', '-z', '-co', '--exclude-standard'], { cwd: ROOT, maxBuffer: 1 << 28 }).toString('utf8').split('\0')
    .filter((f) => /\.(mdx?|ya?ml|sh|json|toml|[cm]?[jt]sx?|astro|vue|svelte|html|txt)$/.test(f))
    .filter((f) => !/CHANGELOG|(^|\/)(archive|fixtures|__fixtures__|__tests__|dist)\/|\.test\.|lock\.(ya?ml|json)$|^\.changeset\/|^scripts\/check-npx-commands/.test(f))
    .filter((f) => existsSync(path.join(ROOT, f)))
  const known = ours()
  const found = files.flatMap((f) => {
    const text = readFileSync(path.join(ROOT, f), 'utf8')
    return /npx|dlx|bunx|npm exec/.test(text) ? problems(f, text, known) : []
  })
  for (const f of KNOWN_SOURCE) if (!problems(`x/${f}`, readFileSync(path.join(ROOT, f), 'utf8'), known).length) found.push(`${f}  is fixed: take it out of KNOWN_SOURCE`)
  if (found.length) {
    console.error(`check-npx-commands: ${found.length} problem(s)\n  ${found.join('\n  ')}`)
    process.exit(1)
  }
  console.log(`check-npx-commands: every npx command names a package of ours or a known one (${files.length} files).`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main()
