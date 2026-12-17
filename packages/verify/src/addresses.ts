// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2024–2026 kensaurus LLC — Mushi Mushi
/**
 * Where a verification run may go. The report's page, its steps and its
 * screenshot address all came from outside, so each is turned into an address
 * on the deployment under test (or, for the screenshot, on the project's own
 * storage) or is not opened at all.
 */

/** `path` with its query and hash, on the deployment. Set on the URL, not resolved: a path of `//host/x` stays a path. */
function onDeployment(from: URL, deploymentUrl: string): string {
  const url = new URL('/', deploymentUrl)
  url.pathname = from.pathname
  url.search = from.search
  url.hash = from.hash
  return url.href
}

/** The page the report was filed on, at the deployment (its path only, as the report may hold a visitor's query). */
export function reportPageOnDeployment(pageUrl: string, deploymentUrl: string): string {
  const path = new URL('/', deploymentUrl)
  path.pathname = new URL(pageUrl).pathname
  return path.href
}

/**
 * The longest step text looked at: a step is a sentence, and report text is
 * not trusted to be one. The longest stored step was 190 characters
 * (2026-12-17); at this length every pattern in parseStep ends in a few
 * milliseconds, whatever the text.
 */
export const MAX_STEP_CHARS = 300
/** The most steps one run replays: each opens pages and waits on them. */
export const MAX_STEPS = 30

/** `word` without the quotes and brackets around it, by index: no pattern for hostile text to backtrack on. */
function unwrap(word: string): string {
  let from = 0
  let to = word.length
  while (from < to && `"'\`(<`.includes(word[from]!)) from++
  while (to > from && `"'\`)>.,;`.includes(word[to - 1]!)) to--
  return word.slice(from, to)
}

/** The address in a step: "/cart", "the /cart page", "https://app.example/cart". Null when it names a page in words only. */
function addressIn(target: string): string | null {
  if (target.length > MAX_STEP_CHARS) return null
  for (const word of target.trim().split(/\s+/)) {
    const w = unwrap(word)
    if (/^(?:[/?#]|\.\.?\/)/.test(w) || /^[a-z][a-z0-9+.-]*:./i.test(w)) return w
  }
  return null
}

/**
 * Where a step goes. Only the deployment is opened: a path, a full address on
 * it, or one on the app the report came from (`pageUrl`), which is the same
 * page on the deployment. Anything else is skipped, with the reason.
 */
export function stepDestination(target: string, o: { deploymentUrl: string; pageUrl?: string }): { url: string } | { skipped: string } {
  const address = addressIn(target)
  if (!address) return { skipped: 'The step names no address to open.' }
  const deployment = new URL(o.deploymentUrl)
  let url: URL
  try {
    url = new URL(address, deployment)
  } catch {
    return { skipped: 'The address in the step is not valid.' }
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return { skipped: `Only web pages are opened, not ${url.protocol} addresses.` }
  if (url.username || url.password) return { skipped: 'An address with a user name in it is not opened.' }
  if (url.origin === deployment.origin || url.origin === originOf(o.pageUrl)) return { url: onDeployment(url, o.deploymentUrl) }
  return { skipped: `${url.origin} is not the app being verified (${deployment.origin}).` }
}

function originOf(url: string | undefined): string | null {
  try {
    return url ? new URL(url).origin : null
  } catch {
    return null
  }
}

/** Whether the report's stored screenshot sits on the project's own storage: the Supabase this run is configured with. */
export function isOwnStorage(screenshotUrl: string, supabaseUrl: string): boolean {
  const origin = originOf(screenshotUrl)
  return origin !== null && origin !== 'null' && origin === originOf(supabaseUrl)
}
