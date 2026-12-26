#!/usr/bin/env node
/**
 * FILE: scripts/check-owned-domains.mjs
 * PURPOSE: An address or an allow-list entry must name a domain we own, one
 *          nobody can register, or a listed outside one with its reason.
 *          Whoever registers an unowned domain gets its mail and its redirects.
 *
 *   1. Email addresses in shipped code, config, scripts and workflows.
 *   2. Email addresses at a look-alike of our names, anywhere (tests and docs too).
 *   3. https hosts on a line about redirects, CORS, CSP or an allow-list.
 *   4. A mailbox at kensaur.us that nobody reads, in code, pages, templates and docs. The product
 *      inbox is kensaurus@gmail.com (docs/adr/0015, apps/admin/src/lib/supportContact.ts).
 *
 * Runs with `pnpm check:site-urls` (CI). No dependencies and no network.
 */
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const OURS = ['kensaur.us']
const RESERVED = /(^|\.)(example\.(com|org|net)|localhost)$|\.(test|invalid|example|localhost|local|internal)$/
/** Outside domains used on purpose. Each needs a reason. */
export const OUTSIDE = {
  'gmail.com': 'The public support address, kensaurus@gmail.com, and placeholders.',
  'github.com': 'git@github.com remotes and GitHub noreply addresses.',
  'users.noreply.github.com': 'GitHub bot commit addresses.',
  'supabase.co': 'Our Supabase project hosts and customers\' own.',
  'sentry.io': 'Sentry DSNs (key@host), not mailboxes.',
  'gserviceaccount.com': 'Google service accounts, not mailboxes.',
  'slack.com': 'The Slack sign-in URL our redirect_uri is sent to.',
  'smithery.run': 'The Smithery OAuth callback, probed by verify-hosted-mcp.mjs.',
}
/** Mailboxes at our own domain that may be printed. They only send; nobody reads mail to them. */
export const SENDERS = {
  mushi: 'The sender of our own mail (RESEND_FROM_EMAIL).',
  noreply: 'The address the Sentry plugin gives for a person without one.',
}
const LOOKALIKE = /^(.*\.)?(mushi-?mushi|kensaurus|glot-?it|glot|yen-?yen|solo-?boss)\.[a-z.]{2,}$/
const EMAIL = /[a-z0-9._%+-]+@((?:[a-z0-9-]+\.)+[a-z]{2,})\b/gi
const HOST = /https:\/\/((?:[a-z0-9-]+\.)+[a-z]{2,})\b/gi
const LIST_LINE = /redirect_?ur[il]s?\b|uri_allow_list|allowed_?(origins?|hosts?|redirects?)|access-control-allow-origin|cors_?origins?/i
/** Records of the past, and the decision that names the unread address. */
const RECORD = /^docs\/(adr|execplans)\/|(^|\/)CHANGELOG\.md$/
const TEST_FILE = /(^|\/)(__tests__|tests?|fixtures|__stubs__|e2e[^/]*)\/|\.(test|spec|stories)\.|^examples\//
const PROSE = /\.(md|mdx|txt)$/
const SKIP = /(^|\/)(CHANGELOG\.md|pnpm-lock\.yaml|deno\.lock)$|^docs\/archive\/|^apps\/docs\/public\/|^deploy\/helm\/migrations\/|^scripts\/check-owned-domains/

const under = (host, domain) => host === domain || host.endsWith(`.${domain}`)
export const isAllowed = (host) =>
  OURS.some((d) => under(host, d)) || RESERVED.test(host) || Object.keys(OUTSIDE).some((d) => under(host, d))

/** Findings for one file: [{ line, host, why }]. */
export function scan(file, text) {
  const out = []
  if (SKIP.test(file)) return out
  const shipped = !TEST_FILE.test(file) && !PROSE.test(file)
  text.split('\n').forEach((row, i) => {
    if (row.length > 5000 || /owned-domains: ok/.test(row)) return
    for (const m of row.matchAll(EMAIL)) {
      const host = m[1].toLowerCase()
      const box = m[0].slice(0, m[0].indexOf('@')).toLowerCase()
      if (host === 'kensaur.us' && !Object.hasOwn(SENDERS, box) && !TEST_FILE.test(file) && !RECORD.test(file)) {
        out.push({ line: i + 1, host: m[0].toLowerCase(), why: 'a mailbox nobody reads; the inbox is kensaurus@gmail.com (ADR 0015)' })
      }
      // `pkg@4.6.1.patch` is a version, and `https://user:pw@host` is a URL, not an address.
      if (isAllowed(host) || /^[\d.]+\.patch$/.test(host) || /:\/\/[^\s'"`]*$/.test(row.slice(0, m.index))) continue
      if (LOOKALIKE.test(host)) out.push({ line: i + 1, host, why: 'address at a look-alike of our name' })
      else if (shipped) out.push({ line: i + 1, host, why: 'address at a domain that is not on the list' })
    }
    if (!shipped || !LIST_LINE.test(row)) return
    for (const m of row.matchAll(HOST)) {
      const host = m[1].toLowerCase()
      if (!isAllowed(host)) out.push({ line: i + 1, host, why: 'allow-list or redirect host that is not on the list' })
    }
  })
  return out
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const files = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8', maxBuffer: 64 << 20 }).split('\0')
    .filter((f) => /\.(m?[jt]sx?|cjs|json|ya?ml|toml|sql|html|sh|py|mdx?|txt|env\.example|conf)$/.test(f) || /\.env\.example$/.test(f))
  const found = files.flatMap((f) => {
    try {
      return scan(f, readFileSync(f, 'utf8')).map((x) => ({ f, ...x }))
    } catch (err) {
      if (err.code === 'ENOENT') return []
      throw err
    }
  })
  for (const x of found) console.error(`${x.f}:${x.line} ${x.host}: ${x.why}`)
  if (found.length) {
    console.error(`\n✗ check-owned-domains: ${found.length} finding(s). Use a kensaur.us or example.com address, or list the domain with a reason in OUTSIDE.`)
    process.exit(1)
  }
  console.log(`✓ check-owned-domains: ${files.length} files, every address and allow-list host is ours, reserved or listed.`)
}
