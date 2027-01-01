/**
 * FILE: packages/cli/src/count-visits.ts
 * PURPOSE: The setup question "Count visits?" (ADR 0156) and how its answer
 *          gets into the app's own settings: as `trackSessions` next to the
 *          project ID, in the snippet of every framework. Without an answer
 *          (`--yes`, no terminal, a cancelled question) a new app gets a no. A
 *          second run keeps what the first one, or the owner, wrote there.
 */
import { isServerFramework, type Framework, type FrameworkId } from './detect.js'
import { isNewerStableVersion } from './freshness.js'
import * as p from './prompts.js'

/** One setting of the init snippet: its name and its value as code. */
export type SnippetSetting = readonly [name: string, code: string]

const NATIVE: ReadonlySet<FrameworkId> = new Set(['expo', 'react-native'])

/**
 * The first React Native SDK that knows 'on-demand'. An older one would read it as "count". So could a -next build
 * of this same version: some were made before the word was there.
 */
const RN_ON_DEMAND_SINCE = '0.29.0'

/** Frameworks whose SDK counts visits by itself: not the server ones, and not the Capacitor plugin. */
export function countsVisits(framework: FrameworkId): boolean {
  return !isServerFramework(framework) && framework !== 'capacitor'
}

/** What a yes sends, in one line. The full list is docs: security/what-leaves-the-browser. */
function whatIsSent(framework: FrameworkId): string {
  const what = NATIVE.has(framework)
    ? 'a random ID, the screens opened and the system version'
    : 'a random ID, the pages opened, the site they came from, the browser type and load times'
  return `Yes sends this for everyone who uses your app, also without a report: ${what}. No sends none of it; you can record visits for a while later, from the console.`
}

/** @internal Exported for tests. Yes, no, or null for anything else. Nothing is preselected, so Enter alone is no answer. */
export function readYesNo(typed: string | undefined): boolean | null {
  const t = (typed ?? '').trim().toLowerCase()
  if (t === 'yes' || t === 'y') return true
  if (t === 'no' || t === 'n') return false
  return null
}

/** Ask once. Null when the question was cancelled: that is no answer, so the wizard writes a no. */
export async function askCountVisits(framework: FrameworkId): Promise<boolean | null> {
  p.log.info(whatIsSent(framework))
  const typed = await p.text({
    message: 'Count visits? Type yes or no.',
    validate: (value) => (readYesNo(value) === null ? 'Type yes or no.' : undefined),
  })
  return p.isCancel(typed) ? null : readYesNo(typed)
}

/**
 * The setting an answer becomes. No is 'on-demand': nothing is sent until the
 * owner starts a recording. An installed React Native SDK that does not know
 * the word yet gets a plain false.
 */
export function visitsSetting(count: boolean, framework: FrameworkId, installedVersion: string | null): SnippetSetting {
  if (count) return ['trackSessions', 'true']
  const old = NATIVE.has(framework) && installedVersion !== null &&
    (isNewerStableVersion(RN_ON_DEMAND_SINCE, installedVersion) || installedVersion.startsWith(`${RN_ON_DEMAND_SINCE}-`))
  return ['trackSessions', old ? 'false' : "'on-demand'"]
}

/** The framework's snippet with the settings next to the API key: as object fields, or as props in React Native. */
export function snippetWith(framework: Framework, settings: readonly SnippetSetting[] = [], ownServer = false): string {
  const snippet = framework.snippet(ownServer)
  if (settings.length === 0) return snippet
  const asField = settings.map(([name, code]) => `${name}: ${code}`)
  const placed = snippet
    .replace(/^([ \t]*)(?:apiKey: .+|\.\.\.mushi),$/m, (line, pad: string) => [line, ...asField.map((f) => `${pad}${f},`)].join('\n'))
    .replace(/^([ \t]*)apiKey=\{.+\}$/m, (line, pad: string) =>
      [line, ...settings.map(([name, code]) => `${pad}${name}={${code}}`)].join('\n'))
  // Remix writes its settings on one line.
  return placed === snippet ? snippet.replace(/(apiKey: [^,{}]+?) \}/, (_all, key: string) => `${key}, ${asField.join(', ')} }`) : placed
}

/**
 * The visit settings the code already has, as written: object fields, or props
 * in React Native. A refresh replaces the whole init block; without these it
 * would start counting again.
 */
export function visitSettingsIn(block: string): SnippetSetting[] {
  const code = block.replace(/(^|\s)\/\/.*$/gm, '')
  const kept: SnippetSetting[] = []
  const track = (/\btrackSessions=\{([^}]+)\}/.exec(code) ?? /\btrackSessions(?::\s*|=(?=["']))([^,\n}\s]+)/.exec(code))?.[1]?.trim()
  if (track) kept.push(['trackSessions', track])
  const analytics = /\banalytics[:=]\s*(?=\{)/.exec(code)
  const value = analytics && bracesFrom(code, analytics.index + analytics[0].length)
  if (value) kept.push(['analytics', value])
  return kept
}

function bracesFrom(code: string, start: number): string | null {
  let depth = 0
  for (let i = start; i < code.length; i++) {
    if (code[i] === '{') depth += 1
    else if (code[i] === '}' && --depth === 0) return code.slice(start, i + 1)
  }
  return null
}

/** What the wizard says about visits at the end. Null where the SDK counts none. */
export function visitsNote(framework: FrameworkId, settings: readonly SnippetSetting[] = []): string | null {
  if (!countsVisits(framework)) return null
  const track = settings.find(([name]) => name === 'trackSessions')?.[1]
  const analytics = settings.find(([name]) => name === 'analytics')?.[1]
  if (track === 'false' || (analytics && /\benabled:\s*false\b/.test(analytics))) {
    return 'Mushi Mushi counts no visits: your settings turn them off.'
  }
  if (track && /^['"]on-demand['"]$/.test(track)) {
    return 'Mushi Mushi counts no visits. To record some for a while, open the page "Where people get stuck" in the console and start "Record visits on demand".'
  }
  if (track === 'true') {
    return 'Mushi Mushi counts visits, as you chose. Say so in your privacy page. To stop, set trackSessions to false.'
  }
  return 'Mushi Mushi counts visits. Say so in your privacy page, or turn it off with analytics: { enabled: false } next to your project ID.'
}
