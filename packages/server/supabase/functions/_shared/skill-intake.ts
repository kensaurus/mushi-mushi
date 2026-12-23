/**
 * FILE: packages/server/supabase/functions/_shared/skill-intake.ts
 * PURPOSE: Two checks before skill-sync stores a skill (ADR 0154).
 *
 *   - A skill's text becomes an agent's instructions, and the text starts the
 *     skill's scripts. So the AI scan reads SKILL.md, the scripts in its folder
 *     and the scripts it names elsewhere in the repo. A fact with high severity
 *     keeps the new version out, and the source's sync message says why.
 *   - Mushi Mushi's own GitHub token can read repos the app's team cannot. A
 *     private repo is read only when the app's own GitHub connection can read it.
 */
import { aiPathKind, AI_RULES, scanAiFiles, type AiFinding, type AiRuleId } from './ai-scan/core.ts'

/** Most a skill may ship and still be checked. Our pack's largest skill has 11 scripts and 58 KB, a public one 90 and 588 KB. */
export const SKILL_SCRIPT_LIMITS = { files: 200, bytes: 2 * 1024 * 1024, perSync: 2000 }

/** An entry of GitHub's repo tree. */
export interface RepoEntry {
  path: string
  type: string
  sha: string
  mode?: string
  size?: number
}

const baseName = (path: string) => path.slice(path.lastIndexOf('/') + 1)
const hasExtension = (path: string) => baseName(path).includes('.')
/** The path the scan sees: always a skill's script, whatever folder or name the file has. */
const scanPath = (extension: string) => `.claude/skills/x/script${extension}`
const extensionOf = (path: string) => (hasExtension(path) ? path.slice(path.lastIndexOf('.')) : '')
const isScript = (path: string) => aiPathKind(scanPath(extensionOf(path))) === 'skill_code'

/** Repo-relative path without `.` and `..`, or null when it leaves the repo. */
function resolvePath(path: string): string | null {
  const out: string[] = []
  for (const part of path.split('/')) {
    if (part === '' || part === '.') continue
    if (part !== '..') out.push(part)
    else if (out.pop() === undefined) return null
  }
  return out.join('/')
}

/** Everything in a text that could be a file path. A leading variable or `~` is dropped. */
function pathsIn(text: string): string[] {
  const plain = text.replace(/\$\{[^}\n]*\}|\$\w+|%\w+%|~/g, '').replace(/\\/g, '/')
  return [...new Set(plain.match(/[^\s"'`()<>|;&,=:*{}[\]]+/g) ?? [])].map((p) => p.replace(/^\/+|\.+$/g, '')).filter((p) => p !== '' && p.length <= 300)
}

/** Whether a stored text can start a script: it names the bad one, or any other, which may load it. */
export function canStartScripts(text: string, bad: string): boolean {
  return text.includes(baseName(bad)) || pathsIn(text).some((p) => isScript(p) || /(^|\/)scripts\//.test(p))
}

const insideSkills = (path: string) => /(?:^|\/)(skills(?:-cursor)?\/(?!.*\/skills\/).+)$/.exec(path)?.[1]

/** The scripts of every skill in a repo, from one pass over its tree. */
export function skillScriptIndex(tree: readonly RepoEntry[], skillPaths: readonly string[]) {
  const folders = new Map(skillPaths.map((p) => [p.slice(0, p.lastIndexOf('/')), [] as RepoEntry[]]))
  /** Files a text can name as a script, and their names: most words of a text match none. */
  const byPath = new Map<string, RepoEntry>()
  const names = new Set<string>()
  const bySkillsPath = new Map<string, RepoEntry>()
  for (const e of tree) {
    if (e.type === 'tree') continue
    if (isScript(e.path) || !hasExtension(e.path)) {
      byPath.set(e.path, e)
      names.add(baseName(e.path))
      const tail = insideSkills(e.path)
      if (tail) bySkillsPath.set(tail, e)
    }
    for (let i = e.path.indexOf('/'); i > 0; i = e.path.indexOf('/', i + 1)) folders.get(e.path.slice(0, i))?.push(e)
  }
  const isLink = (e: RepoEntry) => e.type === 'commit' || e.mode === '120000'
  /** A link to texts or a licence is common and starts nothing. */
  const mayHoldScripts = (path: string) => isScript(path) || /(^|\/)(scripts|bin)(\/|$)/.test(path)

  /** The scripts to read for one skill, and links in their place that the check does not follow. */
  return (skillPath: string, text: string): { scripts: RepoEntry[]; links: RepoEntry[] } => {
    const folder = skillPath.slice(0, skillPath.lastIndexOf('/'))
    const own = (folders.get(folder) ?? []).filter(
      (e) => isLink(e) || isScript(e.path) || (!hasExtension(e.path) && e.mode === '100755'),
    )
    const named = pathsIn(text).filter((p) => names.has(baseName(p))).flatMap((p) => {
      const tail = insideSkills(p)
      return [byPath.get(resolvePath(`${folder}/${p}`) ?? ''), byPath.get(resolvePath(p) ?? ''), tail ? bySkillsPath.get(tail) : undefined]
    })
    const all = new Set([...own, ...named.filter((e) => e !== undefined)])
    return {
      // An empty file runs nothing, and GitHub returns no content for it.
      scripts: [...all].filter((e) => !isLink(e) && e.size !== 0),
      links: [...all].filter((e) => isLink(e) && mayHoldScripts(e.path.startsWith(`${folder}/`) ? e.path.slice(folder.length + 1) : e.path)),
    }
  }
}

/** The first finding that is a fact with high severity. A guess never keeps a skill out. */
function sureFinding(files: Array<{ path: string; text: string }>): AiFinding | null {
  return scanAiFiles(files).findings.find((f) => f.severity === 'high' && !AI_RULES[f.ruleId].guess) ?? null
}

/** What a finding says about a file, after "Line 8" or a script's name. */
const SAYS: Partial<Record<AiRuleId, string>> = {
  hidden_unicode: 'has hidden characters that a person cannot see',
  remote_code_exec: 'tells the agent to run a downloaded script',
  credential_exfil: 'tells the agent to read credentials and send them out',
  skill_packed_code: 'unpacks hidden code and runs it',
  llm_key_in_client: 'uses a model key where everybody can read it',
  llm_key_in_source: 'has a model key in it',
}
const says = (f: AiFinding) => SAYS[f.ruleId] ?? `was found by the scan: ${AI_RULES[f.ruleId].title}`

/** Why a new version is kept out: a sentence, what to do, and the script that is the reason, if one is. */
export interface KeptOut {
  why: string
  todo: string
  script: string | null
}

/** Why this SKILL.md is not stored, or null. */
export function skillTextHold(text: string): KeptOut | null {
  const hit = sureFinding([{ path: '.claude/skills/x/SKILL.md', text }])
  return hit && { why: `Line ${hit.line} ${says(hit)}.`, todo: 'Check the change in the repo. Once that line is gone, sync again.', script: null }
}

/** Why a skill with this script is not stored, or null. A file without an extension is read as each kind of script. */
export function skillScriptHold(path: string, text: string): KeptOut | null {
  const name = path.length > 120 ? `…${path.slice(-119)}` : path
  const todo = 'Check who changed it. Once it is clean, sync again.'
  // Compiled code, or text in an encoding the rules cannot read.
  if (text.includes('\0')) return { why: `${name} is not plain text, so it cannot be checked.`, todo, script: path }
  const kinds = hasExtension(path) ? [extensionOf(path)] : ['.sh', '.py', '.js']
  const hit = sureFinding(kinds.map((k) => ({ path: scanPath(k), text })))
  return hit && { why: `${name} ${says(hit)} (line ${hit.line}).`, todo, script: path }
}

/** Why a skill is not stored before any script is read: a link, or more than the check reads. */
export function skillSizeHold(found: { scripts: readonly RepoEntry[]; links: readonly RepoEntry[] }): KeptOut | null {
  if (found.links.length > 0) {
    return { why: `${found.links[0].path} is a link, and the check does not follow links.`, todo: 'Put the file itself there, then sync again.', script: found.links[0].path }
  }
  const bytes = found.scripts.reduce((n, e) => n + (e.size ?? 0), 0)
  if (found.scripts.length <= SKILL_SCRIPT_LIMITS.files && bytes <= SKILL_SCRIPT_LIMITS.bytes) return null
  return {
    why: `Its scripts are over the limit of the check: ${found.scripts.length} ${found.scripts.length === 1 ? 'file' : 'files'} with ${Math.ceil(bytes / 1024)} KB. The limit is ${SKILL_SCRIPT_LIMITS.files} files and ${SKILL_SCRIPT_LIMITS.bytes / 1024} KB per skill.`,
    todo: 'Make the skill smaller, then sync again.',
    script: found.scripts[0].path,
  }
}

/** What agents get while the new version is kept out. */
export type KeptOutState = 'old_in_use' | 'paused' | 'never_stored'
const ENDINGS: Record<KeptOutState, string> = {
  old_in_use: 'The version from before is still in use.',
  paused: 'Agents do not get this skill for now, because the version from before can start its scripts too.',
  never_stored: 'The skill is not in your catalog.',
}

/** Thrown when the check keeps a version out, so it is never mistaken for a file that could not be read. */
export class SkillKeptOut extends Error {
  readonly hold: KeptOut
  /** Hash of the version, to tell a skill whose text did not change. */
  readonly contentHash: string
  constructor(hold: KeptOut, contentHash: string) {
    super(hold.why)
    this.hold = hold
    this.contentHash = contentHash
  }
}

/** The notice on the source, for somebody who has never seen the check. */
export function keptOutNotice(slug: string, hold: KeptOut, state: KeptOutState): string {
  const what = state === 'never_stored' ? 'the skill' : 'the new version of the skill'
  return `Mushi Mushi kept out ${what} "${slug}". ${hold.why} ${ENDINGS[state]} ${hold.todo}`
}

type RepoRead = (token: string | null) => Promise<{ status: number; private?: boolean }>

/**
 * The GitHub token this sync reads the repo with: Mushi Mushi's for a public
 * repo, the app's own for any other. Throws when the repo is private and the
 * app's own connection cannot read it.
 */
export async function skillRepoToken(input: {
  platformToken: string | null
  read: RepoRead
  /** The app's own GitHub token, never Mushi Mushi's. */
  appToken: () => Promise<string | null>
}): Promise<string | null> {
  const seen = await input.read(input.platformToken)
  if (seen.status === 200 && seen.private === false) return input.platformToken
  const own = await input.appToken()
  if (own && (await input.read(own)).status === 200) return own
  if (seen.status === 200) {
    throw new Error('This repo is private. Connect GitHub for this app with access to it, then sync again.')
  }
  // Not found or refused: the commit lookup that follows reports it in GitHub's own words.
  return input.platformToken
}
