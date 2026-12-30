// SPDX-License-Identifier: MIT
/**
 * Which browser profile a command opens. `--profile-dir` reuses a cached,
 * signed-in profile (for example one playwright-cli keeps under
 * ~/.playwright-cli-profiles/<app>), so a run never opens a fresh browser that
 * needs a new sign-in. Such a profile was made by Google Chrome, so it opens
 * with the installed Chrome unless `--channel chromium` says otherwise.
 * The path is never shown to a coding agent (ADR 0006).
 */

import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { InvalidArgumentError } from 'commander'

export type BrowserChannel = 'chrome' | 'chromium'

export interface ProfileFlags {
  /** false with `--no-profile`: look at the app signed out. */
  profile?: boolean
  profileDir?: string
  channel?: string
}

/** @internal Exported for tests only. Pure: the profile and browser build `--profile-dir` names, or null. */
export function cachedProfile(o: ProfileFlags, home: string = homedir()): { profileDir: string; channel: BrowserChannel } | null {
  if (!o.profileDir?.trim()) return null
  const raw = o.profileDir.trim()
  const dir = raw === '~' ? home : /^~[\\/]/.test(raw) ? resolve(home, raw.slice(2)) : resolve(raw)
  return { profileDir: dir, channel: o.channel === 'chromium' ? 'chromium' : 'chrome' }
}

/** Pure: a `--channel` value, checked. */
export function parseChannel(v: string): BrowserChannel {
  if (v !== 'chrome' && v !== 'chromium') throw new InvalidArgumentError('Use chrome or chromium.')
  return v
}

/** The folder `login` keeps an address's session in: one per origin, outside every repo, never named to an agent. */
export function profileDirFor(url: string): string {
  const origin = new URL(url).origin
  const base = process.env.LOCALAPPDATA ?? join(homedir(), '.cache')
  return join(base, 'mushi', 'ux-profiles', createHash('sha1').update(origin).digest('hex').slice(0, 12))
}

/**
 * The signed-in browser a command on `url` uses: `--profile-dir`, else the session `login`
 * saved for this address, else null (signed out). A `--profile-dir` that is not there is refused:
 * the browser would make an empty, signed-out profile at the mistyped place.
 */
export function signedInProfile(url: string, o: ProfileFlags): { profileDir: string; channel: BrowserChannel; saved: boolean } | null {
  const given = cachedProfile(o)
  if (given) {
    if (!existsSync(given.profileDir)) {
      throw new Error(`There is no browser profile at ${given.profileDir}. Check --profile-dir, or leave it out and sign in with \`mushi-ux login --url ${new URL(url).origin}\`.`)
    }
    return { ...given, saved: false }
  }
  if (o.profile === false) return null
  const dir = profileDirFor(url)
  return existsSync(dir) ? { profileDir: dir, channel: 'chromium', saved: true } : null
}

/**
 * For `scorecard`, `explore` and `audit --review`, which send what they see to a model: signed out, unless
 * `--profile-dir` or `--signed-in` asks for more. `say` is the line the terminal shows.
 */
export function sendingProfile(url: string, o: ProfileFlags & { signedIn?: boolean }): { browser: ReturnType<typeof signedInProfile>; say: string | null } {
  const browser = signedInProfile(url, { ...o, profile: o.signedIn === true })
  if (browser) return { browser, say: browser.saved ? `Using the sign-in you saved for ${new URL(url).origin}.` : null }
  const { origin } = new URL(url)
  if (existsSync(profileDirFor(url))) {
    return { browser, say: `Looking at ${origin} signed out. You saved a sign-in for it: add --signed-in to use it. Pictures and words of those pages then leave this computer.` }
  }
  if (o.signedIn) throw new Error(`There is no saved sign-in for ${origin}. Make it first: \`mushi-ux login --url ${origin}\`.`)
  return { browser, say: `Looking at ${origin} signed out. To check the pages behind a sign-in: mushi-ux login --url ${origin}, then the same command with --signed-in.` }
}

/** The session `--login-url` names; an address nobody signed in to is refused, else the run would see the app signed out. */
export function loginProfile(url: string): string {
  const dir = profileDirFor(url)
  if (!existsSync(dir)) throw new Error(`There is no saved sign-in for ${new URL(url).origin}. Make it first: \`mushi-ux login --url ${url}\`.`)
  return dir
}
