/**
 * FILE: packages/cli/src/sdk-use.ts
 * PURPOSE: Is the SDK really started by the app, or is its code only there?
 *          In Next.js the provider file alone shows no button: a layout (or
 *          pages/_app) has to render it. The wizard's checklist and `mushi
 *          doctor` ask here. It reads text and follows plain imports; what it
 *          cannot follow counts as "not yet used", never as used.
 */

import { existsSync } from 'node:fs'
import { join, posix, relative } from 'node:path'
import { isServerFramework, type FrameworkId } from './detect.js'
import { findInSource } from './snippet-inject.js'

const SDK = String.raw`['"](?:mushi-mushi|@mushi-mushi\/(?!node\b)[\w-]+)(?:\/(?!node\b|eslint\b)[\w./-]+)?['"]`
const SDK_IMPORT = new RegExp(String.raw`\bimport\s+(?!type\b)[^'";]*?from\s*${SDK}|\b(?:import|require)\(\s*${SDK}|\bimport\s*${SDK}`)
const SDK_TYPES = new RegExp(String.raw`\bimport\s+type\b[^'";]*?from\s*${SDK}`)
const NODE_SDK = /['"](?:mushi-mushi\/node|@mushi-mushi\/node)(?:\/[\w-]+)*['"]/
/** What starts the SDK in the browser or the phone app, in every snippet and docs page. */
const STARTS = /<(?:\w+\.)?MushiProvider\b|\bMushi\??\.(?:init|configure)\(|\binitMushi\(|\bprovideMushi(?:Angular)?\(|\bMushiPlugin\b/
const STARTS_NODE = /\bnew\s+MushiNodeClient\(/
const SCRIPT_TAG = /<script\b[^>]*mushi-mushi/i

const IMPORTS = /\bimport\s+(?!type\b)([^'";]+?)\s*\bfrom\s*['"]([^'"]+)['"]/g
/** `export { X } from './x'`, and a component that is loaded later: `const X = dynamic(() => import('./x'))`. */
const REEXPORTS = /\bexport\s+(\{[^}]*\})\s*from\s*['"]([^'"]+)['"]/g
const LATER = /\bconst\s+([A-Z]\w*)\s*=\s*(?:\w+\.)?(?:dynamic|lazy)\([^'"]*?\bimport\(\s*['"]([^'"]+)['"]/g
/** `import './x'` */
const FOR_EFFECT = /\bimport\s*['"]([^'"]+)['"]/g
/** The files Next.js runs by itself, for every page below them. */
const NEXT_ROOT = /^(?:src\/)?(?:app\/(?:.*\/)?layout|pages\/_(?:app|document)|instrumentation-client)\.(?:tsx|jsx|ts|js)$/
const NEXT_LAYOUT = /^(?:src\/)?app\/(?:.*\/)?layout\.[jt]sx?$/
const NEXT_APP = /^(?:src\/)?pages\/_app\.[jt]sx?$/

interface Source {
  file: string
  /** Without comments. */
  code: string
}

/** Where the app's code has the SDK, and whether the app uses it there. Paths are relative to `cwd`. */
export interface SdkUse {
  file: string
  used: boolean
}

async function readSources(cwd: string): Promise<Source[]> {
  const sources: Source[] = []
  await findInSource(cwd, (content, _name, path) => {
    if (/\.(?:test|spec|stories)\.\w+$/.test(path)) return false
    const code = content.replace(/\/\*[\s\S]*?\*\/|<!--[\s\S]*?-->/g, ' ').replace(/(^|\s)\/\/.*$/gm, '$1')
    sources.push({ file: relative(cwd, path).replace(/\\/g, '/'), code })
    return false
  })
  return sources
}

function startsSdk({ code }: Source, server: boolean): boolean {
  if (SCRIPT_TAG.test(code)) return true
  const body = code.replace(IMPORTS, '')
  return (SDK_IMPORT.test(code) && STARTS.test(body)) || (server && NODE_SDK.test(code) && STARTS_NODE.test(body))
}

/** True when `from` means `target`: `./x` from its folder, `@/x`, `~/x` or `x` from the app's root or src. */
function pointsAt(source: Source, from: string, target: string): boolean {
  const plain = target.replace(/\.\w+$/, '')
  const names = [target, plain, plain.replace(/\/index$/, '')]
  const means = (path: string) => names.includes(path) || names.includes(path.replace(/\.[jt]sx?$/, ''))
  if (from.startsWith('.')) return means(posix.join(posix.dirname(source.file), from))
  const rest = from.replace(/^[@~#]\//, '')
  return means(rest) || means(`src/${rest}`)
}

/** `{ A, B as C }` or `Default, { A }` as pairs: the name in the other file, and the name here. */
function namesIn(clause: string): Array<{ theirs: string; ours: string }> {
  const [outside = '', inside = ''] = clause.split(/[{}]/)
  const named = inside.split(',').map((part) => part.trim().split(/\s+as\s+/)).map(([theirs = '', ours = theirs]) => ({ theirs, ours }))
  const whole = outside.split(',').map((part) => part.trim()).filter(Boolean)
    .map((part) => (part.startsWith('*') ? { theirs: '*', ours: part.replace(/^\*\s*as\s+/, '') } : { theirs: 'default', ours: part }))
  return [...whole, ...named].filter(({ ours }) => /^[A-Za-z]\w*$/.test(ours))
}

/** Which names of a file lead to the SDK. `any`: the file itself starts or renders it. */
type Leads = 'any' | ReadonlySet<string>

/**
 * How `source` leads to the SDK through `target`: it loads that file for its effect, renders or
 * calls a name that leads there, or hands such a name on. Null when it does not, or not for certain.
 */
function leadsThrough(source: Source, target: string, leads: Leads): Leads | null {
  const leading = (theirs: string) => leads === 'any' || leads.has(theirs)
  const inUse = (name: string) => new RegExp(/^[A-Z]/.test(name) ? String.raw`<${name}\b` : String.raw`(?<![\w.])${name}\(`).test(source.code)
  const from = (pattern: RegExp, at: number) => [...source.code.matchAll(pattern)].filter((m) => pointsAt(source, m[at]!, target))

  if (from(IMPORTS, 2).some(([, clause]) => namesIn(clause!).some(({ theirs, ours }) => leading(theirs) && inUse(ours)))) return 'any'
  if (leads === 'any' && (from(FOR_EFFECT, 1).length > 0 || from(LATER, 2).some(([, name]) => inUse(name!)))) return 'any'
  const handedOn = from(REEXPORTS, 2).flatMap(([, clause]) => namesIn(clause!)).filter(({ theirs }) => leading(theirs)).map(({ ours }) => ours)
  return handedOn.length > 0 ? new Set(handedOn) : null
}

/** The Next.js root that shows the button: it starts the SDK, or leads to a file that does, in as many steps as it takes. */
function nextRootInUse(sources: readonly Source[], starting: readonly Source[]): string | null {
  const reached = new Map<Source, Leads>(starting.map((s) => [s, 'any']))
  for (const [target, leads] of reached) {
    if (leads === 'any' && NEXT_ROOT.test(target.file)) return target.file
    for (const source of sources) {
      const next = reached.has(source) ? null : leadsThrough(source, target.file, leads)
      if (next) reached.set(source, next)
    }
  }
  return null
}

/** The component a file gives to others, as `import { X }` or `import X` takes it. */
function componentOf(code: string): { name: string; isDefault: boolean } | null {
  const direct = /\bexport\s+(default\s+)?(?:function|const)\s+([A-Z]\w*)/.exec(code)
  if (direct) return { name: direct[2]!, isDefault: Boolean(direct[1]) }
  const named = /\bexport\s+(?:(default)\s+|\{\s*)([A-Z]\w*)/.exec(code)
  return named && { name: named[2]!, isDefault: Boolean(named[1]) }
}

function sdkUseIn(sources: readonly Source[], framework: FrameworkId): SdkUse | null {
  const server = isServerFramework(framework)
  const starting = sources.filter((s) => startsSdk(s, server))
  const inUse = framework === 'next' ? nextRootInUse(sources, starting) : starting[0]?.file
  if (inUse) return { file: inUse, used: true }
  // A helper or a type starts nothing: in Next.js the first file is then still to add.
  const added = framework === 'next'
    ? starting.find(({ code }) => componentOf(code)) ?? starting[0]
    : starting[0] ?? sources.find(({ code }) => SDK_IMPORT.test(code) || SDK_TYPES.test(code) || (server && NODE_SDK.test(code)))
  return added ? { file: added.file, used: false } : null
}

/** Where the SDK is in the app in `cwd`, and whether the app uses it; null when it is nowhere. */
export async function findSdkUse(cwd: string, framework: FrameworkId): Promise<SdkUse | null> {
  return sdkUseIn(await readSources(cwd), framework)
}

/** The second edit in a Next.js app. */
export interface LayoutStep {
  /** The file that has to render the provider. */
  file: string
  /** The file with the provider: the one that is there, or where the first snippet goes. */
  providers: string
  /** What to do there, in one line. */
  what: string
  /** The code for it, or the same line when the app starts the SDK in a way of its own. */
  code: string
}

/** What is left to do when the SDK's code is in `file` and nothing uses it. */
export function unusedHint(file: string, layout: LayoutStep | null): string {
  return layout?.what ?? `start it in ${file}, with the code that \`npx mushi-mushi\` prints`
}

/** The edit that makes the button show in a Next.js app, or null when the app has it. */
export async function nextLayoutStep(cwd: string): Promise<LayoutStep | null> {
  const sources = await readSources(cwd)
  const use = sdkUseIn(sources, 'next')
  if (use?.used) return null

  const at = (path: string) => existsSync(join(cwd, path))
  // Next.js takes `src/app` only when there is no `app` at the root, and the same for `pages`.
  const inSrc = (folder: string) => (!at(folder) && at(`src/${folder}`) ? 'src/' : '')
  const pages = !at('app') && !at('src/app') && (at('pages') || at('src/pages'))
  const base = inSrc(pages ? 'pages' : 'app')
  const existing = sources
    .map((s) => s.file)
    .filter((f) => (pages ? NEXT_APP : NEXT_LAYOUT).test(f))
    .sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b))
  const file = existing[0] ?? (pages ? `${base}pages/_app.tsx` : `${base}app/layout.tsx`)
  const provider = use && sources.find((s) => s.file === use.file)
  const providers = use?.file ?? (pages ? `${base}components/providers.tsx` : `${base}app/providers.tsx`)

  const component = provider && componentOf(provider.code)
  if (provider && !component) {
    // A provider next to the app's own start would start the SDK twice.
    const what = `in ${file}, render a client component that starts ${providers}`
    return { file, providers, what, code: `I${what.slice(1)}.` }
  }
  const { name, isDefault } = component || { name: 'Providers', isDefault: false }
  const path = posix.relative(posix.dirname(file), providers).replace(/\.\w+$/, '').replace(/\/index$/, '')
  const from = path.startsWith('.') ? path : `./${path}`
  const typed = /\.tsx?$/.test(file)
  const importLine = `import ${isDefault ? name : `{ ${name} }`} from '${from}'`
  const head = `// ${file} (keep the rest of your file)`
  const code = pages
    ? `${head}
${typed ? `import type { AppProps } from 'next/app'\n` : ''}${importLine}

export default function App({ Component, pageProps }${typed ? ': AppProps' : ''}) {
  return (
    <${name}>
      <Component {...pageProps} />
    </${name}>
  )
}`
    : `${head}
${importLine}

export default function RootLayout({ children }${typed ? ': { children: React.ReactNode }' : ''}) {
  return (
    <html lang="en">
      <body>
        <${name}>{children}</${name}>
      </body>
    </html>
  )
}`
  return { file, providers, what: `in ${file}, wrap ${pages ? '<Component>' : '{children}'} in <${name}>`, code }
}
