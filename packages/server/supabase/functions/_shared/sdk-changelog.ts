/**
 * FILE: packages/server/supabase/functions/_shared/sdk-changelog.ts
 * PURPOSE: The "What changed" section of an SDK upgrade PR, read from each
 *          bumped package's CHANGELOG.md (Changesets format).
 *
 * OVERVIEW:
 * - Upgrade PRs listed only version pairs. A React Native bump from 0.24 to
 *   0.26 added required client methods (`loadMyReports`, `setDiagnosticsProvider`);
 *   a host that implements the client type for web failed typecheck, and the
 *   PR said nothing about it.
 * - Entries that may need code changes lead: every Major change, and Minor
 *   changes below 1.0 (semver allows a 0.x minor to change the API).
 * - A changelog that cannot be read is named under "Not checked"; the note
 *   never pretends a package had no changes.
 *
 * Deno-compatible, no Node APIs.
 */

import { isNewerSemver } from './sdk-upgrade-plan.ts'

/** Package → its folder in the public SDK repo. */
export const SDK_CHANGELOG_DIRS: Readonly<Record<string, string>> = {
  'mushi-mushi': 'packages/launcher',
  '@mushi-mushi/core': 'packages/core',
  '@mushi-mushi/web': 'packages/web',
  '@mushi-mushi/react': 'packages/react',
  '@mushi-mushi/vue': 'packages/vue',
  '@mushi-mushi/svelte': 'packages/svelte',
  '@mushi-mushi/angular': 'packages/angular',
  '@mushi-mushi/react-native': 'packages/react-native',
  '@mushi-mushi/capacitor': 'packages/capacitor',
  '@mushi-mushi/cli': 'packages/cli',
  '@mushi-mushi/mcp': 'packages/mcp',
  '@mushi-mushi/node': 'packages/node',
}

const RAW_BASE = 'https://raw.githubusercontent.com/kensaurus/mushi-mushi/master'
const BLOB_BASE = 'https://github.com/kensaurus/mushi-mushi/blob/master'
const ITEM_MAX = 320

export type ChangeKind = 'Major' | 'Minor' | 'Patch'

export interface ChangelogRelease {
  version: string
  changes: Array<{ kind: ChangeKind; text: string }>
}

/** One plain line from a changeset entry: no commit hash, no markdown emphasis, capped. */
function entryText(lines: string[]): string {
  const text = lines
    .join(' ')
    .replace(/^-\s+/, '')
    .replace(/^[0-9a-f]{7,40}:\s*/i, '')
    .replace(/^-\s+/, '')
    .replace(/\*\*/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  return text.length > ITEM_MAX ? `${text.slice(0, ITEM_MAX - 1).trimEnd()}…` : text
}

/** Parse a Changesets CHANGELOG.md into releases, newest first as written. */
export function parseChangesetChangelog(md: string): ChangelogRelease[] {
  const releases: ChangelogRelease[] = []
  let release: ChangelogRelease | null = null
  let kind: ChangeKind | null = null
  // The entry (or sub-bullet) being read, and whether a blank line closed its paragraph.
  let item: string[] | null = null
  let closed = false
  const flush = () => {
    if (release && kind && item) {
      const text = entryText(item)
      // "Updated dependencies" and its `@scope/pkg@1.2.3` lines are not changes to read.
      const depLine = /^Updated dependencies/i.test(text) || /^@?[\w./-]+@\d+\.\d+\.\d+\S*$/.test(text)
      if (text && !depLine) release.changes.push({ kind, text })
    }
    item = null
    closed = false
  }
  for (const line of md.split(/\r?\n/)) {
    const ver = /^##\s+v?(\d+\.\d+\.\d+(?:-[\w.]+)?)\s*$/.exec(line)
    if (ver) {
      flush()
      release = { version: ver[1], changes: [] }
      releases.push(release)
      kind = null
      continue
    }
    const sec = /^###\s+(Major|Minor|Patch) Changes\s*$/.exec(line)
    if (sec) {
      flush()
      kind = sec[1] as ChangeKind
      continue
    }
    // A top-level entry, or a sub-bullet inside one: each names its own change
    // (a release's sub-bullets often list the new API members).
    if (/^(\s{2,4})?- /.test(line)) {
      flush()
      item = [line.trim()]
      continue
    }
    if (!item) continue
    if (line.trim() === '') closed = true
    else if (!closed) item.push(line.trim())
  }
  flush()
  return releases
}

/** Releases newer than `from` and up to `to`, newest first. */
export function releasesBetween(releases: ChangelogRelease[], from: string, to: string): ChangelogRelease[] {
  return releases.filter((r) => isNewerSemver(r.version, from) && !isNewerSemver(r.version, to))
}

/** True when this change may need code changes in the host: Major, or Minor below 1.0. */
export function mayNeedCodeChange(kind: ChangeKind, version: string): boolean {
  if (kind === 'Major') return true
  return kind === 'Minor' && version.startsWith('0.')
}

export interface PackageChanges {
  package: string
  from: string
  to: string
  /** null when the changelog could not be read. */
  releases: ChangelogRelease[] | null
}

/** The markdown section for the PR body. Empty string when nothing was bumped. */
export function buildChangesSection(items: PackageChanges[]): string {
  if (items.length === 0) return ''
  const lines: string[] = ['### What changed']
  const unread: string[] = []
  let anyApi = false
  for (const it of items) {
    if (!it.releases) {
      unread.push(`\`${it.package}\``)
      continue
    }
    const api: string[] = []
    let other = 0
    for (const r of it.releases) {
      for (const ch of r.changes) {
        if (mayNeedCodeChange(ch.kind, r.version)) api.push(`  - ${r.version} (${ch.kind.toLowerCase()}): ${ch.text}`)
        else other++
      }
    }
    const dir = SDK_CHANGELOG_DIRS[it.package]
    const link = dir ? ` ([changelog](${BLOB_BASE}/${dir}/CHANGELOG.md))` : ''
    lines.push('', `**\`${it.package}\` ${it.from} → ${it.to}**${link}`)
    if (api.length) {
      anyApi = true
      lines.push('- May need code changes:', ...api)
    } else {
      lines.push('- No API changes listed.')
    }
    if (other) lines.push(`- ${other} other fix${other === 1 ? '' : 'es'} and improvement${other === 1 ? '' : 's'}.`)
  }
  if (anyApi) {
    lines.push(
      '',
      '> Code that implements or wraps an SDK type (a web shim for the React Native client, a',
      '> mock in tests) must add any new members listed above before CI passes.',
    )
  }
  if (unread.length) lines.push('', `Not checked: the changelog for ${unread.join(', ')} could not be read.`)
  return lines.join('\n')
}

export type TextFetcher = (url: string) => Promise<string | null>

const defaultFetcher: TextFetcher = async (url) => {
  try {
    const ac = new AbortController()
    const timer = setTimeout(() => ac.abort(), 5000)
    const res = await fetch(url, { signal: ac.signal })
    clearTimeout(timer)
    return res.ok ? await res.text() : null
  } catch {
    return null
  }
}

/** Read each bumped package's changelog and build the section. Never throws. */
export async function fetchChangesSection(
  plan: Array<{ package: string; from: string; to: string }>,
  fetcher: TextFetcher = defaultFetcher,
): Promise<string> {
  const seen = new Set<string>()
  const unique = plan.filter((b) => (seen.has(b.package) ? false : (seen.add(b.package), true)))
  const items = await Promise.all(
    unique.map(async (b): Promise<PackageChanges> => {
      const dir = SDK_CHANGELOG_DIRS[b.package]
      const md = dir ? await fetcher(`${RAW_BASE}/${dir}/CHANGELOG.md`) : null
      return { ...b, releases: md ? releasesBetween(parseChangesetChangelog(md), b.from, b.to) : null }
    }),
  )
  return buildChangesSection(items)
}
