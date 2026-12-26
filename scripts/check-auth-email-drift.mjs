#!/usr/bin/env node
/**
 * Compares the live project's auth email setup with the repo, and fails on drift.
 *
 * Why: the hosted project's auth settings are changed through the Management API, not by
 * config.toml, and no workflow deployed the email templates. When site_url moved to
 * https://mushi.kensaur.us (2026-12-03), the live confirmation template still built
 * "{{ .SiteURL }}admin/auth/confirm", so every sign-up link pointed at a host that does not
 * exist. This check catches that class of drift on every edge deploy and nightly.
 *
 * Checks, against GET /v1/projects/{ref}/config/auth:
 *   - live site_url equals config.toml's [auth] site_url;
 *   - each [auth.email.template.*] in config.toml: live subject and body equal the repo's
 *     (line endings and trailing whitespace ignored);
 *   - the live lifetime of a link equals [auth.email] otp_expiry, because the mails state it;
 *   - every {{ .SiteURL }} link in each LIVE template, rendered with the live site_url, stays
 *     on that origin; the confirmation link opens /auth/confirm.
 *
 * Prints template names, short hashes and pass/fail only. The config/auth response holds
 * provider secrets, so nothing from it is ever printed.
 *
 * Usage:
 *   SUPABASE_ACCESS_TOKEN=… SUPABASE_PROJECT_REF=… node scripts/check-auth-email-drift.mjs
 *   … --apply             write the repo's subjects and bodies to the live project (never
 *                         site_url or the lifetime of a link), then check again
 *   … --templates-dir <d> read template bodies from <d> (by file name) instead of the repo
 */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { basename, dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const serverDir = resolve(root, 'packages/server')
const configPath = resolve(serverDir, 'supabase/config.toml')

const args = process.argv.slice(2)
const apply = args.includes('--apply')
const dirArg = args.indexOf('--templates-dir')
const templatesDir = dirArg >= 0 ? resolve(args[dirArg + 1] ?? '') : null

/** config.toml template name → the Management API's key suffix. */
const API_NAME = { confirmation: 'confirmation', recovery: 'recovery', invite: 'invite', magic_link: 'magic_link', email_change: 'email_change', reauthentication: 'reauthentication' }

function readRepo() {
  const toml = readFileSync(configPath, 'utf8')
  const authSection = toml.split(/^\[auth\]\s*$/m)[1]?.split(/^\[/m)[0] ?? ''
  const siteUrl = authSection.match(/^site_url\s*=\s*"([^"]*)"/m)?.[1]
  if (!siteUrl) throw new Error('config.toml: no [auth] site_url')
  const otpExpiry = Number(toml.match(/^otp_expiry\s*=\s*(\d+)/m)?.[1])
  if (!otpExpiry) throw new Error('config.toml: no [auth.email] otp_expiry')
  const templates = []
  for (const m of toml.matchAll(/^\[auth\.email\.template\.([a-z_]+)\]\s*$([\s\S]*?)(?=^\[|(?![\s\S]))/gm)) {
    const [, name, body] = m
    const subject = body.match(/^subject\s*=\s*"([^"]*)"/m)?.[1]
    const contentPath = body.match(/^content_path\s*=\s*"([^"]*)"/m)?.[1]
    if (!API_NAME[name] || subject === undefined || !contentPath) throw new Error(`config.toml: template ${name} needs subject and content_path`)
    const file = templatesDir ? resolve(templatesDir, basename(contentPath)) : resolve(serverDir, contentPath)
    templates.push({ name, subject, content: readFileSync(file, 'utf8') })
  }
  if (!templates.length) throw new Error('config.toml: no [auth.email.template.*] sections')
  return { siteUrl, otpExpiry, templates }
}

const norm = (s) => String(s ?? '').replace(/\r\n/g, '\n').trimEnd()
const hash = (s) => createHash('sha256').update(norm(s)).digest('hex').slice(0, 12)
const contentKey = (name) => `mailer_templates_${API_NAME[name]}_content`
const subjectKey = (name) => `mailer_subjects_${API_NAME[name]}`

/** Origins and paths of every {{ .SiteURL }} link in a template, rendered with siteUrl. */
function siteLinks(html, siteUrl) {
  return [...String(html ?? '').matchAll(/href="(\{\{\s*\.SiteURL\s*\}\}[^"]*)"/g)].map((m) => {
    const raw = m[1].replace(/\{\{\s*\.SiteURL\s*\}\}/, siteUrl).replace(/\{\{[^}]*\}\}/g, 'x').replace(/&amp;/g, '&')
    try {
      const u = new URL(raw)
      return { origin: u.origin, path: u.pathname }
    } catch {
      return { origin: 'unparsable', path: '' }
    }
  })
}

async function api(method, body) {
  const token = process.env.SUPABASE_ACCESS_TOKEN
  const ref = process.env.SUPABASE_PROJECT_REF
  if (!token || !ref) {
    console.error('::error::SUPABASE_ACCESS_TOKEN and SUPABASE_PROJECT_REF must be set.')
    process.exit(2)
  }
  const res = await fetch(`https://api.supabase.com/v1/projects/${ref}/config/auth`, {
    method,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  })
  if (!res.ok) {
    console.error(`::error::config/auth ${method} returned HTTP ${res.status}`)
    process.exit(2)
  }
  return res.json()
}

function check(repo, live) {
  const problems = []
  if (live.site_url !== repo.siteUrl) problems.push('site_url: live differs from config.toml')
  if (live.mailer_otp_exp !== repo.otpExpiry) problems.push(`link lifetime: live differs from otp_expiry in config.toml (${repo.otpExpiry} s), and the mails state it`)
  let siteOrigin = null
  try {
    siteOrigin = new URL(live.site_url).origin
  } catch {
    problems.push('site_url: live value is not a URL')
  }
  for (const t of repo.templates) {
    const liveBody = live[contentKey(t.name)]
    const bodyOk = hash(liveBody) === hash(t.content)
    const subjectOk = norm(live[subjectKey(t.name)]) === norm(t.subject)
    if (!bodyOk) problems.push(`${t.name}: body (live ${hash(liveBody)} vs repo ${hash(t.content)})`)
    if (!subjectOk) problems.push(`${t.name}: subject`)
    const links = siteOrigin ? siteLinks(liveBody, live.site_url) : []
    const offHost = links.filter((l) => l.origin !== siteOrigin).length
    if (offHost) problems.push(`${t.name}: ${offHost} live link(s) leave the site_url origin`)
    if (t.name === 'confirmation' && siteOrigin && !links.some((l) => l.origin === siteOrigin && l.path === '/auth/confirm')) {
      problems.push('confirmation: no live link opens /auth/confirm on the site_url origin')
    }
    console.log(`${t.name.padEnd(13)} body ${bodyOk ? 'ok   ' : 'DRIFT'} subject ${subjectOk ? 'ok   ' : 'DRIFT'} links ${links.length - offHost}/${links.length} on host`)
  }
  return problems
}

const repo = readRepo()
let live = await api('GET')
let problems = check(repo, live)

if (problems.length && apply) {
  const patch = {}
  for (const t of repo.templates) {
    if (hash(live[contentKey(t.name)]) !== hash(t.content)) patch[contentKey(t.name)] = t.content
    if (norm(live[subjectKey(t.name)]) !== norm(t.subject)) patch[subjectKey(t.name)] = t.subject
  }
  if (Object.keys(patch).length) {
    await api('PATCH', patch)
    console.log(`applied: ${Object.keys(patch).join(', ')}`)
  }
  live = await api('GET')
  problems = check(repo, live)
}

if (problems.length) {
  for (const p of problems) console.error(`::error::auth email drift: ${p}`)
  console.error(
    'Fix: make the repo right, then run `node scripts/check-auth-email-drift.mjs --apply` with ' +
      'SUPABASE_ACCESS_TOKEN and SUPABASE_PROJECT_REF set (it never changes site_url or the link lifetime; change those ' +
      'in the dashboard or with PATCH config/auth, together with config.toml).',
  )
  process.exit(1)
}
console.log('auth email setup matches the repo')
