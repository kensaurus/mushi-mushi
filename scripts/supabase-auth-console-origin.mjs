#!/usr/bin/env node
/**
 * FILE: scripts/supabase-auth-console-origin.mjs
 * PURPOSE: The Supabase Auth side of moving the console to its own origin,
 *          https://mushi.kensaur.us (ADR 0091), as an idempotent
 *          Management API change. Plans by default; changes nothing unless
 *          asked.
 *
 * Two steps, run at different points of the release (ADR 0091, Consequences):
 *
 *   --apply      BEFORE the console deploy: add https://mushi.kensaur.us/** to
 *                the redirect list, so sign-in links and OAuth can return to
 *                the new origin. Nothing is removed; the old address keeps
 *                working while people are forwarded.
 *   --finalize   AFTER the new origin serves the console: site_url becomes
 *                https://mushi.kensaur.us and the old console entries
 *                (https://kensaur.us/mushi-mushi/**) leave the redirect list,
 *                so no sign-in link can land on the shared origin again.
 *
 * localhost entries are reported, never changed: removing them stops local
 * console development against the hosted project, which is an owner call.
 *
 * Usage (PowerShell or bash; reads only the token from the environment):
 *   SUPABASE_ACCESS_TOKEN=… node scripts/supabase-auth-console-origin.mjs [--apply | --finalize] [--project-ref <ref>]
 * The ref defaults to Mushi Cloud's project. Only site_url and
 * uri_allow_list are read back or printed; the rest of the auth config
 * (SMTP and provider secrets) is never logged.
 */

import { fileURLToPath } from 'node:url'

export const CONSOLE_ORIGIN = 'https://mushi.kensaur.us'
export const CONSOLE_REDIRECT = `${CONSOLE_ORIGIN}/**`
export const DEFAULT_PROJECT_REF = 'dxptnwrhwsqckaftyymj'
/** Redirect entries that pointed sign-in at the console's old, shared address. */
export const LEGACY_CONSOLE_PATTERNS = [
  /^https:\/\/(www\.)?kensaur\.us\/mushi-mushi(\/admin)?\/?(\*\*)?$/,
  /^https:\/\/(www\.)?kensaur\.us\/mushi-mushi\/admin\/.*$/,
]

const isLegacy = (entry) => LEGACY_CONSOLE_PATTERNS.some((re) => re.test(entry))
const isLocal = (entry) => /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/.test(entry)

/** Supabase stores the redirect list as one comma-separated string. */
export function parseAllowList(raw) {
  return (raw ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
}

/**
 * The auth settings each step wants, from the live ones.
 * Returns the PATCH body (only the fields that change) and plain-word notes.
 */
export function planAuthChange(live, step) {
  const list = parseAllowList(live.uri_allow_list)
  const notes = []
  let next = [...list]

  if (!next.includes(CONSOLE_REDIRECT)) {
    next.push(CONSOLE_REDIRECT)
    notes.push(`add ${CONSOLE_REDIRECT} to the redirect list`)
  }

  const patch = {}
  if (step === 'finalize') {
    const legacy = next.filter(isLegacy)
    if (legacy.length) {
      next = next.filter((e) => !isLegacy(e))
      notes.push(`remove the old console entries: ${legacy.join(', ')}`)
    }
    if ((live.site_url ?? '').replace(/\/+$/, '') !== CONSOLE_ORIGIN) {
      patch.site_url = CONSOLE_ORIGIN
      notes.push(`site_url ${live.site_url || '(empty)'} -> ${CONSOLE_ORIGIN}`)
    }
  }

  if (next.join(',') !== list.join(',')) patch.uri_allow_list = next.join(',')

  const local = next.filter(isLocal)
  const info = local.length
    ? [`kept (owner decision): ${local.length} localhost entr${local.length === 1 ? 'y' : 'ies'} for local console development: ${local.join(', ')}`]
    : []
  return { patch, notes, info }
}

async function api(ref, token, init) {
  const res = await fetch(`https://api.supabase.com/v1/projects/${ref}/config/auth`, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
  })
  if (!res.ok) throw new Error(`Management API ${init?.method ?? 'GET'} config/auth: HTTP ${res.status} ${(await res.text()).slice(0, 300)}`)
  const j = await res.json()
  return { site_url: j.site_url ?? '', uri_allow_list: j.uri_allow_list ?? '' }
}

async function main() {
  const args = process.argv.slice(2)
  const refAt = args.indexOf('--project-ref')
  const ref = (refAt !== -1 && args[refAt + 1]) || DEFAULT_PROJECT_REF
  const token = process.env.SUPABASE_ACCESS_TOKEN
  if (!token) {
    console.error('Set SUPABASE_ACCESS_TOKEN (a Supabase personal access token with access to the project).')
    process.exit(2)
  }
  const finalize = args.includes('--finalize')
  const write = finalize || args.includes('--apply')
  const step = finalize ? 'finalize' : 'apply'

  const live = await api(ref, token)
  console.log(`project ${ref}`)
  console.log(`  site_url        ${live.site_url}`)
  console.log(`  redirect list   ${parseAllowList(live.uri_allow_list).join('\n                  ') || '(empty)'}`)

  for (const s of ['apply', 'finalize']) {
    const { notes, info } = planAuthChange(live, s)
    console.log(`\n--${s}${s === 'apply' ? ' (before the console deploy)' : ' (after mushi.kensaur.us serves the console)'}:`)
    for (const n of notes) console.log(`  TODO  ${n}`)
    if (!notes.length) console.log('  ok    nothing to change')
    for (const n of info) console.log(`  note  ${n}`)
  }

  if (!write) {
    console.log('\nPlan only. Run with --apply, later --finalize, to make the changes.')
    return
  }
  const { patch } = planAuthChange(live, step)
  if (!Object.keys(patch).length) {
    console.log(`\n--${step}: nothing to change.`)
    return
  }
  const after = await api(ref, token, { method: 'PATCH', body: JSON.stringify(patch) })
  const again = planAuthChange(after, step)
  console.log(`\n--${step} done. site_url ${after.site_url}; ${parseAllowList(after.uri_allow_list).length} redirect entries.`)
  if (Object.keys(again.patch).length) {
    console.error(`still differs after PATCH: ${again.notes.join('; ')}`)
    process.exit(1)
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((e) => {
    console.error(e.message)
    process.exit(1)
  })
}
