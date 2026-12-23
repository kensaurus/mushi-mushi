// SPDX-License-Identifier: MIT
/**
 * FILE: packages/ux/src/link-targets.ts
 * PURPOSE: The address behind each link a capture lists, as a fingerprint (ADR 0152). Two captures
 *          of one page then tell a renamed link (same address, new words) from one that is gone.
 *          Never the address itself: it can carry a token. The fingerprint is keyed with a random key
 *          the two captures share and nobody keeps, so a guessed address cannot be looked up in it.
 */
import { createHmac } from 'node:crypto'

interface LinkTarget {
  /** The link's words, as `controls` lists them. */
  label: string
  /** Keyed fingerprint of its address: comparable only with the capture that shares its key. */
  to: string
}

const MAX_LINKS = 200

/** Pure: `[words, address]` pairs read in the page (address '' = a button or a placeholder) to links. Words a button shows too are left out. */
export function linkTargets(pairs: ReadonlyArray<readonly [string, string]> | undefined, key: string): LinkTarget[] {
  const buttons = new Set((pairs ?? []).filter(([, address]) => !address).map(([label]) => label))
  const out = new Map<string, LinkTarget>()
  for (const [label, address] of pairs ?? []) {
    if (buttons.has(label)) continue
    const to = createHmac('sha256', key).update(address).digest('hex').slice(0, 16)
    out.set(`${to} ${label}`, { label, to })
  }
  return [...out.values()].slice(0, MAX_LINKS)
}
