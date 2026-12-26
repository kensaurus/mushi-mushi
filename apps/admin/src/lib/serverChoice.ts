/**
 * FILE: apps/admin/src/lib/serverChoice.ts
 * PURPOSE: The hosted app on a home screen asks once which server a person uses, and opens their own one at
 *          its own address (docs/execplans/console-on-the-phone.md). A server takes console calls from its own
 *          address only, so this app never talks to it: no key, no password and no check goes through here.
 *          What stays on the phone is the address.
 */
import { isCloudMode } from './env'
import { isStandalone } from './standalone'

const KEY = 'mushi:server'

const NUMBERS = /^(\d+)\.(\d+)\.\d+\.\d+$/

/** Only this device or its own network can reach it, so plain http may be all it has. @internal Exported for tests. */
export function isPrivateHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$|\.$/g, '')
  if (host.includes(':')) return host === '::1' || /^f[cd][0-9a-f]{2}:/.test(host) || /^fe[89ab][0-9a-f]:/.test(host)
  const n = NUMBERS.exec(host)
  if (n) {
    const [a, b] = [Number(n[1]), Number(n[2])]
    return a === 10 || a === 127 || (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
  }
  // A bare name (nas) and these endings never lead to the open internet.
  return !host.includes('.') || /\.(localhost|local|internal|home\.arpa)$/.test(host)
}

export type TypedServer = { address: string; problem?: undefined } | { address?: undefined; problem: string }

/** What was typed, as the full address that will open, or why it does not. */
export function typedServerAddress(typed: string): TypedServer {
  const text = typed.trim()
  if (!text) return { problem: 'Type the address of your server.' }
  const named = /^[a-z][a-z0-9+.-]*:\/\//i.test(text)
  let url: URL
  try {
    url = new URL(named ? text : `https://${text}`)
    if (!named && isPrivateHost(url.hostname)) url = new URL(`http://${text}`)
  } catch {
    return { problem: 'That is not an address. It looks like https://bugs.example.com.' }
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return { problem: 'The address has to begin with https://.' }
  if (url.username || url.password) return { problem: 'Leave out the name and password. You sign in on your server.' }
  if (url.protocol === 'http:' && !isPrivateHost(url.hostname)) {
    return { problem: 'http:// is open to others on the way, so it only works inside your own network. Use https://.' }
  }
  // What follows ? or # can hold a sign-in link's secret. It is not part of a server's address.
  return { address: url.origin + (url.pathname === '/' ? '' : url.pathname.replace(/\/+$/, '')) }
}

/** The address chosen before; this app's own origin when it was ours. Null: never asked. */
export function readServerChoice(): string | null {
  try {
    const kept = window.localStorage.getItem(KEY)
    return kept ? (typedServerAddress(kept).address ?? null) : null
  } catch {
    return null
  }
}

export function keepServerChoice(address: string): void {
  try {
    window.localStorage.setItem(KEY, address)
  } catch {
    // Storage is off: the question comes again next time.
  }
}

/** A console built for one server has nothing to ask, and in a browser the address bar is the answer. */
export function mayUseOwnServer(): boolean {
  return isCloudMode() && isStandalone()
}
