/**
 * FILE: packages/server/supabase/functions/_shared/native-config/plugin-facts.ts
 * PURPOSE: What a published Capacitor plugin reads from `plugins.<Id>` in the
 *          app's config, per platform (ADR 0086). The facts are pure functions
 *          of the package's files at one version, so they are cached by
 *          name@version and never refetched.
 *
 * Read from the native sources only:
 *   Android (Java / Kotlin): the plugin id is `@CapacitorPlugin(name = "X")`,
 *     or the class's simple name when `name` is empty (Capacitor's
 *     PluginHandle). A config read is a literal key on `getConfig()`, on a
 *     variable holding it, on a `PluginConfig` parameter, on Kotlin's `config`
 *     property, on `getConfigValue("k")`, or on
 *     `getPluginConfiguration("Other")` (a read of another plugin's block:
 *     @capacitor/android's SystemBars reads `Keyboard.resizeOnFullScreen`).
 *   iOS (Swift / Objective-C): the id is `CAP_PLUGIN(Class, "X", …)` or
 *     `jsName = "X"`. Reads are `getConfigValue("k")`, `getConfig().getX("k")`,
 *     `config.getPluginConfig("Other")` and `getPluginConfigValue("Other", "k")`.
 *
 * Plugin-call data is not config: `call.getString("clientId")` and
 * `call.getData().getString(...)` are what JavaScript passed to a method.
 *
 * A read whose key is not a literal (and not a constant we can resolve), a
 * read of the whole object (`getConfigJSON()`), or a lookup of another
 * plugin's block by a computed name makes that platform `dynamic`: Mushi then
 * never says a key on it is ignored.
 *
 * Pure: no Deno or npm imports.
 */

export type Platform = 'android' | 'ios'
export const PLATFORMS: readonly Platform[] = ['android', 'ios']

/** Bump when extraction changes, so cached facts are recomputed. */
export const PLUGIN_FACTS_VERSION = 1

export interface ConfigRead {
  /** The plugin id whose block is read. */
  plugin: string
  key: string
  file: string
  line: number
}

export interface PlatformFacts {
  /** Plugin ids this package registers on the platform. */
  ids: string[]
  reads: ConfigRead[]
  /** Reads Mushi could not pin to a key; any one makes the platform unknown. */
  dynamic: Array<{ file: string; line: number; why: string }>
  /** A block of another plugin looked up by a computed name. */
  crossDynamic: boolean
  /** Identifier-like string literals anywhere in the platform's sources (a safety net). */
  literals: string[]
  sourceFiles: number
}

export interface PluginFacts {
  name: string
  version: string
  factsVersion: number
  platforms: Partial<Record<Platform, PlatformFacts>>
  /** JSDoc text per property name, from the package's .d.ts files. */
  docs: Record<string, string>
  /** Identifier-like words in the package's JavaScript (not .d.ts): the CLI or web code might read a key. */
  jsWords: string[]
}

export interface PackageFile {
  /** Path inside the package, without the tarball's `package/` prefix. */
  path: string
  text: string
}

const ANDROID_SRC = /^android\/.*\.(java|kt)$/
const IOS_SRC = /^ios\/.*\.(swift|m|mm|h)$/
/** Capacitor's own platforms keep their sources elsewhere (and register CapacitorHttp, SystemBars, …). */
const CORE_SRC: Record<string, { platform: Platform; re: RegExp }> = {
  '@capacitor/android': { platform: 'android', re: /^capacitor\/src\/main\/java\/.*\.(java|kt)$/ },
  '@capacitor/ios': { platform: 'ios', re: /^Capacitor\/Capacitor\/.*\.(swift|m|h)$/ },
}
const SKIP_SRC = /(^|\/)(test|tests|androidTest|PluginTests|Tests|\.build)\//
const DTS = /\.d\.ts$/
const JS = /\.(m?js|cjs)$/
const MAX_LITERALS = 4000
const MAX_JS_WORDS = 6000
const IDENTISH = /^[A-Za-z_][A-Za-z0-9_]{1,63}$/

export function platformOfSource(path: string, packageName = ''): Platform | null {
  if (SKIP_SRC.test(path)) return null
  const core = CORE_SRC[packageName]
  if (core) return core.re.test(path) ? core.platform : null
  if (ANDROID_SRC.test(path)) return 'android'
  if (IOS_SRC.test(path)) return 'ios'
  return null
}

/** Files worth keeping from a tarball: native sources, type definitions, JS, package.json. */
export function wantedPackageFile(path: string, packageName = ''): boolean {
  return platformOfSource(path, packageName) != null || DTS.test(path) || (JS.test(path) && !/\.min\./.test(path) && !/(^|\/)node_modules\//.test(path)) || path === 'package.json'
}

/** Comments out, strings kept (C-family: Java, Kotlin, Swift, Objective-C). */
function stripCComments(src: string): string {
  const out = src.split('')
  let i = 0
  while (i < src.length) {
    const c = src[i]
    if (c === '"') {
      // Swift/Kotlin raw strings are rare in config reads; a plain scan is enough.
      if (src.startsWith('"""', i)) {
        const end = src.indexOf('"""', i + 3)
        i = end < 0 ? src.length : end + 3
        continue
      }
      i++
      while (i < src.length && src[i] !== '"' && src[i] !== '\n') i += src[i] === '\\' ? 2 : 1
      i++
      continue
    }
    if (c === '/' && src[i + 1] === '/') {
      while (i < src.length && src[i] !== '\n') out[i++] = ' '
      continue
    }
    if (c === '/' && src[i + 1] === '*') {
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) {
        if (src[i] !== '\n') out[i] = ' '
        i++
      }
      if (i < src.length) out[i] = out[i + 1] = ' '
      i += 2
      continue
    }
    i++
  }
  return out.join('')
}

function lineOf(src: string, index: number): number {
  let n = 1
  for (let i = 0; i < index; i++) if (src.charCodeAt(i) === 10) n++
  return n
}

const READ_METHODS = 'getString|getBoolean|getInt|getDouble|getLong|getFloat|getArray|getObject|getJSONObject|getConfigJSON|getConfigValue|has|getValue'

/** String constants a key argument may name: `static final String K = "x"`, `const val K = "x"`, `let k = "x"`. */
function constantsIn(src: string): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>()
  const re = /\b([A-Za-z_][A-Za-z0-9_]*)\s*(?::\s*String\??)?\s*=\s*@?"([A-Za-z_][A-Za-z0-9_.-]{0,63})"\s*[;\n)]/g
  let m: RegExpExecArray | null
  while ((m = re.exec(src)) !== null) {
    const set = out.get(m[1]) ?? new Set<string>()
    set.add(m[2])
    out.set(m[1], set)
  }
  return out
}

/** The first argument at `open` (index of `(`): a literal key, a resolved constant, or null when computed. */
function firstArg(src: string, open: number, constants: Map<string, Set<string>>): { keys: string[] } | { dynamic: string } | { none: true } {
  let i = open + 1
  while (i < src.length && /\s/.test(src[i])) i++
  if (src[i] === ')') return { none: true }
  // Objective-C selectors pass the key after a colon: [cfg getString:@"key" …].
  if (src[i] === '@') i++
  if (src[i] === '"') {
    const end = src.indexOf('"', i + 1)
    const key = src.slice(i + 1, end)
    if (end > i && IDENTISH.test(key)) return { keys: [key] }
    return { dynamic: 'a key that is not a plain name' }
  }
  // A declaration, not a call: `getConfigValue(String key)`, `(_ key: String)`, `(key: String)`.
  if (/^(?:[A-Za-z_][\w.<>?]*\s+[A-Za-z_]\w*\s*[,)]|_\s+\w+\s*:|\w+\s*:\s*[A-Z]\w*)/.test(src.slice(i, i + 80))) return { none: true }
  const m = /^(?:self\.|this\.)?([A-Za-z_][A-Za-z0-9_.]*)\s*[,)]/.exec(src.slice(i, i + 120))
  if (m) {
    const name = m[1].split('.').pop()!
    const vals = constants.get(name)
    if (vals && vals.size) return { keys: [...vals] }
    return { dynamic: `the key \`${m[1]}\` is a variable` }
  }
  return { dynamic: 'a computed key' }
}

/** The id argument of getPluginConfiguration(…) / getPluginConfig(…). */
function pluginIdArg(src: string, open: number): string | 'own' | null {
  const rest = src.slice(open + 1, open + 120)
  const lit = /^\s*@?"([A-Za-z_][A-Za-z0-9_]*)"\s*[,)]/.exec(rest)
  if (lit) return lit[1]
  // The plugin's own id, as Capacitor's Plugin.getConfig() and Swift plugins pass it.
  if (/^\s*(?:self\.|this\.)?(?:pluginId|jsName|getPluginId\(\)|handle\.getId\(\)|getId\(\)|pluginHandle\.getId\(\))\s*[,)]/.test(rest)) return 'own'
  return null
}

interface FileScan {
  ids: string[]
  reads: Array<{ plugin: string | 'own'; key: string; line: number }>
  dynamic: Array<{ line: number; why: string }>
  crossDynamic: boolean
}

/** Find the closing `)` index of the call whose `(` is at `open`. */
function closeParen(src: string, open: number): number {
  let depth = 0
  for (let i = open; i < src.length; i++) {
    const c = src[i]
    if (c === '"') {
      i++
      while (i < src.length && src[i] !== '"' && src[i] !== '\n') i += src[i] === '\\' ? 2 : 1
      continue
    }
    if (c === '(') depth++
    else if (c === ')' && --depth === 0) return i
  }
  return src.length
}

/** `a = 1, b = @X(c = 2), d = { e }` → `a = 1, b = @X, d = ` (nested brackets dropped). */
function maskNestedBrackets(s: string): string {
  let out = ''
  let depth = 0
  for (const c of s) {
    if (c === '(' || c === '{' || c === '[') depth++
    else if (c === ')' || c === '}' || c === ']') depth = Math.max(0, depth - 1)
    else if (depth === 0) out += c
  }
  return out
}

function scanSource(raw: string, platform: Platform, constants: Map<string, Set<string>>, isCore: boolean): FileScan {
  const src = stripCComments(raw)
  const ids: string[] = []
  if (platform === 'android') {
    for (const m of src.matchAll(/@(?:CapacitorPlugin|NativePlugin)\b\s*/g)) {
      let after = m.index! + m[0].length
      let args = ''
      if (src[after] === '(') {
        const close = closeParen(src, after)
        // Top-level arguments only: nested @Permission(…) / { … } masked out.
        args = maskNestedBrackets(src.slice(after + 1, close))
        after = close + 1
      }
      const named = /\bname\s*=\s*"([A-Za-z_][A-Za-z0-9_]*)"/.exec(args)
      if (named) {
        ids.push(named[1])
        continue
      }
      // The class the annotation sits on: only other annotations and modifiers may come between.
      const cls = /^\s*(?:@[A-Za-z_][\w.]*(?:\([^)]*\))?\s*)*(?:(?:public|private|protected|internal|open|final|abstract|sealed)\s+)*class\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(src.slice(after, after + 600))
      if (cls) ids.push(cls[1])
    }
  } else {
    for (const m of src.matchAll(/CAP_PLUGIN\(\s*[A-Za-z_][A-Za-z0-9_]*\s*,\s*"([A-Za-z_][A-Za-z0-9_]*)"/g)) ids.push(m[1])
    for (const m of src.matchAll(/\bjsName\s*(?::\s*String\s*)?=\s*"([A-Za-z_][A-Za-z0-9_]*)"/g)) ids.push(m[1])
  }

  // Handles: names bound to this plugin's config, or to another plugin's block.
  const own = new Set<string>(platform === 'android' ? ['config'] : [])
  const cross = new Map<string, string>()
  for (const m of src.matchAll(/\b([A-Za-z_][A-Za-z0-9_]*)\s*(?::\s*PluginConfig\??\s*)?=\s*(?:self\.|this\.)?getConfig\(\)/g)) own.add(m[1])
  for (const m of src.matchAll(/\bPluginConfig\??\s+([A-Za-z_][A-Za-z0-9_]*)\b/g)) own.add(m[1])
  for (const m of src.matchAll(/\b([A-Za-z_][A-Za-z0-9_]*)\s*:\s*PluginConfig\b/g)) own.add(m[1])
  for (const m of src.matchAll(/\b([A-Za-z_][A-Za-z0-9_]*)\s*(?::\s*PluginConfig\??\s*)?=\s*[A-Za-z0-9_.?!()]*?getPluginConfig(?:uration)?\(/g)) {
    const open = m.index! + m[0].length - 1
    const id = pluginIdArg(src, open)
    if (id === 'own') own.add(m[1])
    else if (id) cross.set(m[1], id)
  }

  const reads: FileScan['reads'] = []
  const dynamic: FileScan['dynamic'] = []
  let crossDynamic = false
  const addArg = (plugin: string | 'own', open: number, at: number, method: string) => {
    if (method === 'getConfigJSON') {
      dynamic.push({ line: lineOf(src, at), why: 'reads the whole config object (getConfigJSON)' })
      return
    }
    const arg = firstArg(src, open, constants)
    if ('keys' in arg) for (const key of arg.keys) reads.push({ plugin, key, line: lineOf(src, at) })
    else if ('dynamic' in arg) dynamic.push({ line: lineOf(src, at), why: arg.dynamic })
  }

  // getPluginConfiguration("X") / getPluginConfig("X") anywhere: chained reads, or a computed id.
  for (const m of src.matchAll(/getPluginConfig(?:uration)?\s*\(/g)) {
    const open = m.index! + m[0].length - 1
    const id = pluginIdArg(src, open)
    if (id == null && !isCore) crossDynamic = true
    const after = closeParen(src, open) + 1
    const chained = new RegExp(String.raw`^\s*[?!]?\.\s*(${READ_METHODS})\s*\(`).exec(src.slice(after, after + 80))
    if (chained && id) addArg(id, after + chained[0].length - 1, m.index!, chained[1])
  }
  // getPluginConfigValue("X", "key") (iOS).
  for (const m of src.matchAll(/getPluginConfigValue\s*\(\s*@?"([A-Za-z_][A-Za-z0-9_]*)"\s*,\s*/g)) {
    const keyStart = m.index! + m[0].length - 1
    const arg = firstArg(src, keyStart, constants)
    if ('keys' in arg) for (const key of arg.keys) reads.push({ plugin: m[1], key, line: lineOf(src, m.index!) })
    else if ('dynamic' in arg) dynamic.push({ line: lineOf(src, m.index!), why: arg.dynamic })
  }
  // getConfigValue("k") on the plugin itself (Swift, Java, Objective-C `[self getConfigValue:@"k"]`).
  for (const m of src.matchAll(/(?<![A-Za-z0-9_])getConfigValue\s*[(:]/g)) {
    const before = src.slice(Math.max(0, m.index! - 40), m.index!)
    if (/getPlugin\w*\s*$/.test(before)) continue
    if (/\bcall\s*[?!]?\.\s*$/.test(before)) continue
    const open = m.index! + m[0].length - 1
    if (src[open] === ':') {
      // Objective-C: [self getConfigValue:@"key"]
      const lit = /^:\s*@"([A-Za-z_][A-Za-z0-9_]*)"/.exec(src.slice(open, open + 80))
      if (lit) reads.push({ plugin: 'own', key: lit[1], line: lineOf(src, m.index!) })
      else dynamic.push({ line: lineOf(src, m.index!), why: 'getConfigValue with a computed key' })
      continue
    }
    addArg('own', open, m.index!, 'getConfigValue')
  }
  // <receiver>.getX("k") where the receiver is getConfig() or a handle.
  const recv = /(?:(?:self|this)\s*[?!]?\.\s*)?(getConfig\s*\(\s*\)|[A-Za-z_][A-Za-z0-9_]*)\s*[?!]?\.\s*(getString|getBoolean|getInt|getDouble|getLong|getFloat|getArray|getObject|getJSONObject|getConfigJSON|has)\s*\(/g
  for (const m of src.matchAll(recv)) {
    const r = m[1].replace(/\s+/g, '')
    let plugin: string | 'own' | null = null
    if (r === 'getConfig()' || own.has(r)) plugin = 'own'
    else if (cross.has(r)) plugin = cross.get(r)!
    if (!plugin) continue
    // `bridge.getConfig()` is the app config (CapConfig), not this plugin's block.
    if (r === 'getConfig()' && /\b(bridge|getBridge\(\))\s*[?!]?\.\s*$/.test(src.slice(Math.max(0, m.index! - 30), m.index!))) continue
    const open = m.index! + m[0].length - 1
    addArg(plugin, open, m.index!, m[2])
  }
  // Objective-C: [[self getConfig] getString:@"k" …]
  for (const m of src.matchAll(/\[\s*\[\s*self\s+getConfig\s*\]\s+(getString|getBoolean|getInt|getArray|getObject)\s*:\s*@"([A-Za-z_][A-Za-z0-9_]*)"/g)) {
    reads.push({ plugin: 'own', key: m[2], line: lineOf(src, m.index!) })
  }
  return { ids, reads, dynamic, crossDynamic }
}

/** JSDoc text per property, from .d.ts files (`/** … *\/ key?: type`). */
function docsIn(text: string): Array<[string, string]> {
  const out: Array<[string, string]> = []
  for (const m of text.matchAll(/\/\*\*([\s\S]*?)\*\/\s*(?:readonly\s+)?["']?([A-Za-z_][A-Za-z0-9_]*)["']?\??\s*:/g)) {
    const doc = m[1].replace(/^\s*\*\s?/gm, '').replace(/\s+/g, ' ').trim()
    out.push([m[2], doc.slice(0, 600)])
  }
  return out
}

const CORE_PACKAGES = new Set(['@capacitor/android', '@capacitor/ios'])

/** The facts for one package version from its files. */
export function pluginFacts(name: string, version: string, files: readonly PackageFile[]): PluginFacts {
  const isCore = CORE_PACKAGES.has(name)
  const platforms: Partial<Record<Platform, PlatformFacts>> = {}
  for (const platform of PLATFORMS) {
    const sources = files.filter((f) => platformOfSource(f.path, name) === platform)
    if (sources.length === 0) continue
    const constants = new Map<string, Set<string>>()
    for (const f of sources) {
      for (const [k, v] of constantsIn(stripCComments(f.text))) {
        const set = constants.get(k) ?? new Set<string>()
        for (const x of v) set.add(x)
        constants.set(k, set)
      }
    }
    const scans = sources.map((f) => ({ file: f.path, scan: scanSource(f.text, platform, constants, isCore) }))
    const ids = [...new Set(scans.flatMap((s) => s.scan.ids))]
    const reads: ConfigRead[] = []
    const dynamic: PlatformFacts['dynamic'] = []
    for (const { file, scan } of scans) {
      // An own read belongs to the plugin declared in the same file; in a helper
      // file, to every plugin of the package (more reads = fewer findings).
      const owners = scan.ids.length ? scan.ids : ids
      for (const r of scan.reads) {
        if (r.plugin === 'own') for (const id of owners) reads.push({ plugin: id, key: r.key, file, line: r.line })
        else reads.push({ plugin: r.plugin, key: r.key, file, line: r.line })
      }
      // Capacitor's own Plugin / CAPPlugin define getConfigValue and getConfigJSON; that is the API, not a read.
      if (!isCore) for (const d of scan.dynamic) dynamic.push({ file, ...d })
    }
    const literals = new Set<string>()
    for (const f of sources) {
      for (const m of stripCComments(f.text).matchAll(/"([A-Za-z_][A-Za-z0-9_]{1,63})"/g)) {
        if (literals.size >= MAX_LITERALS) break
        literals.add(m[1])
      }
    }
    platforms[platform] = { ids, reads, dynamic, crossDynamic: scans.some((s) => s.scan.crossDynamic), literals: [...literals], sourceFiles: sources.length }
  }
  const docs: Record<string, string> = {}
  for (const f of files.filter((x) => DTS.test(x.path))) {
    for (const [k, d] of docsIn(f.text)) docs[k] = docs[k] ? `${docs[k]} | ${d}`.slice(0, 1200) : d
  }
  const words = new Set<string>()
  for (const f of files.filter((x) => JS.test(x.path) && !DTS.test(x.path))) {
    for (const m of f.text.matchAll(/[A-Za-z_][A-Za-z0-9_]{2,63}/g)) {
      if (words.size >= MAX_JS_WORDS) break
      words.add(m[0])
    }
  }
  return { name, version, factsVersion: PLUGIN_FACTS_VERSION, platforms, docs, jsWords: [...words] }
}
