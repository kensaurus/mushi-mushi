/**
 * FILE: packages/server/supabase/functions/api/routes/production-check.ts
 * PURPOSE: The free Production Check (docs site /check), served by api-repo.
 *
 *   POST /v1/public/production-check      { url, email?, src? } → 202 { id, status }
 *   GET  /v1/public/production-check      { available }: may the site offer the check right now
 *   GET  /v1/public/production-check/:id  the report (never the email, IP hash or src)
 *
 * `available` is true only while a check could really run: Mushi's own Firecrawl
 * key resolves, and the newest check of the last day was not stopped by that
 * account (out of credits, a refused key). The docs site offers the check only
 * after a yes (ADR 0150), so a visitor never presses a button that is switched off.
 *
 * What it checks is in `_shared/production-check.ts`: public pages only, on
 * Mushi's own Firecrawl key (the self project's key from `resolveFirecrawl`,
 * never a visitor's; no key = 503). Caps, in the order they are spent:
 *   1. the address must be public (`checkPublicUrl` + DNS), re-checked on
 *      every redirect inside the check;
 *   2. one check per origin per 24 h: a repeat gets the earlier report and
 *      spends nothing (`production_check_begin` claims the origin under a
 *      lock, so two POSTs at once cannot both run);
 *   3. 5 new checks per IP per hour and 100 per day overall
 *      (`scoped_rate_limit_claim`; the IP only as an HMAC; fail closed);
 *   4. 4 Firecrawl credits per check (home page + 3 pages), 25 s overall.
 * The check runs after the response; the page polls the GET. With an email,
 * one plain-text email with the report link goes out and the address is
 * cleared. Events: production_check_started / production_check_finished.
 *
 * A site no page of which could be read is a failed check, never a pass
 * (ADR 0056): stored as status 'failed' with a short `error` and
 * `summary.unreachable.reason`; the GET adds `failure: 'unreachable'` and
 * `advice` (what to try), the email says "we could not reach", and the event
 * carries outcome 'failed' with failure 'unreachable' and the reason. Reports
 * stored before this rule ("done" with no page read and no findings) read the
 * same way.
 *
 * A check Mushi Mushi's own Firecrawl account stopped (out of credits, a refused
 * key, its rate limit) did not run: nothing about the site was learned, so it is
 * never a failed check (North Star G5, completion review 2026-12-14). Stored as
 * 'failed' (the column allows running, done, failed) with the sentence
 * PRODUCTION_CHECK_DID_NOT_RUN, which rows stored before carry too; the GET says
 * `failure: 'did_not_run'` and the event outcome 'did_not_run'.
 */

import type { Hono } from 'npm:hono@4'
import type { Variables } from '../types.ts'
import { mailServer } from '../../_shared/instance-mode.ts'
import { DEFAULT_PUBLIC_ORIGIN, publicOrigin } from '../../_shared/public-origin.ts'
import { limitBody } from '../../_shared/body-limit.ts'
import { getServiceClient } from '../../_shared/db.ts'
import { log } from '../../_shared/logger.ts'
import { errorForLog } from '../../_shared/log-error.ts'
import { runInBackground } from '../../_shared/background.ts'
import { resolveFirecrawl } from '../../_shared/firecrawl.ts'
import { emitProductEvent } from '../../_shared/product-events.ts'
import { sendTransactionalEmail } from '../../_shared/email.ts'
import type { EmailDoc } from '../../_shared/email-layout.ts'
import { renderDocOnKit } from '../../_shared/email-doc-kit.ts'
import { hmacSha256Hex } from '../../_shared/connectors/jwt.ts'
import { clientIpOf, verifiedClientIp } from '../../_shared/edge-proxy.ts'
import { checkPublicUrl, resolvesPublic, runtimeResolver, sameAddressVariants, UNREACHABLE_ADDRESS } from '../../_shared/public-url-guard.ts'
import { UNREACHABLE_TEXT, runProductionCheck, severityCounts, type CheckResult, type UnreachableReason } from '../../_shared/production-check.ts'

const plog = log.child('production-check')

/** The stored error of a check the checker's own Firecrawl account stopped: the check did not run. */
export const PRODUCTION_CHECK_DID_NOT_RUN = 'The checker is out of capacity right now. Try again tomorrow.'

export const CHECKS_PER_IP_PER_HOUR = 5
export const CHECKS_PER_DAY = 100
/** A running check older than this is treated as failed (its isolate died). */
export const RUNNING_STALE_MS = 2 * 60_000
const reportPage = () => `${publicOrigin()}/mushi-mushi/docs/check`
const SIGNUP_FROM_EMAIL = 'https://mushi.kensaur.us/signup?src=check-email'
/** Findings shown in the email itself; the rest are in the report. */
export const EMAIL_MAX_FINDINGS = 5
/** Fixed actor for the global daily budget in scoped_rate_limits. */
const GLOBAL_ACTOR = '00000000-0000-4000-8000-0000000c4ec0'
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const EMAIL_RE = /^[^\s@<>()[\]\\,;:"]{1,64}@[a-z0-9.-]{1,190}\.[a-z]{2,24}$/i

type Db = ReturnType<typeof getServiceClient>

/**
 * Sign-up from the report email, with the report attached (`?check=`): the new
 * account opens on this site's findings (apps/admin/src/lib/claimedCheck.ts).
 */
function signupFromEmail(id: string): string {
  return `${SIGNUP_FROM_EMAIL}&check=${encodeURIComponent(id)}`
}

export function reportUrl(id: string): string {
  return `${reportPage()}?id=${id}`
}

/** Does this server have a report page a mail can link to? A self-hosted one does once MUSHI_PUBLIC_ORIGIN names its address. */
const hasReportPage = () => mailServer() === 'hosted' || publicOrigin() !== DEFAULT_PUBLIC_ORIGIN

/** The last part of a report mail: sign up on Mushi Mushi Cloud. A self-hosted server's mail has none. */
const signupBlocks = (id: string, text: string): EmailDoc['blocks'] =>
  mailServer() === 'hosted' ? [{ kind: 'p', text }, { kind: 'link', label: 'Set up Mushi Mushi', url: signupFromEmail(id) }] : []

/** The button to the full report, where there is one. */
const reportButton = (id: string): EmailDoc['blocks'] => (hasReportPage() ? [{ kind: 'button', label: 'Open the full report', url: reportUrl(id) }] : [])

/**
 * The visitor's IP: the one `api` signed when it forwarded the request
 * (`edge-proxy.ts`; this function's own Cloudflare header may be `api`'s
 * address), else Cloudflare's header, else the rightmost X-Forwarded-For hop.
 */
export async function callerIp(header: (name: string) => string | undefined, secret: string | undefined): Promise<string> {
  return (await verifiedClientIp(header, secret)) ?? clientIpOf(header) ?? 'unknown'
}

/** HMAC of the IP: stored and used as the rate-limit actor; the IP itself never is. */
export async function hashIp(ip: string, secret: string): Promise<string> {
  return hmacSha256Hex(secret, `production-check-ip:${ip}`)
}

function actorFromHash(hash: string): string {
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-${hash.slice(12, 16)}-${hash.slice(16, 20)}-${hash.slice(20, 32)}`
}

/** 'ok', 'limited', or 'error' (the claim itself failed; callers fail closed). */
async function claim(db: Db, actor: string, scope: string, max: number, window: string): Promise<'ok' | 'limited' | 'error'> {
  const { error } = await db.rpc('scoped_rate_limit_claim', { p_user_id: actor, p_scope: scope, p_max_per_window: max, p_window: window })
  if (!error) return 'ok'
  if ((error.message ?? '').includes('rate_limit_exceeded')) return 'limited'
  plog.warn('rate limit claim failed; refusing the check', { scope, err: errorForLog(error) })
  return 'error'
}

/** Mushi's own project and its Firecrawl key, or null: then no check can run. */
async function checkerKey(db: Db) {
  const projectId = Deno.env.get('MUSHI_SELF_PROJECT_ID') ?? ''
  const firecrawl = projectId ? await resolveFirecrawl(db, projectId) : null
  return firecrawl ? { projectId, firecrawl } : null
}

/** Could a check run right now? Anything unclear is a no. */
async function checkAvailable(db: Db): Promise<boolean> {
  try {
    if (!(await checkerKey(db))) return false
    const { data, error } = await db
      .from('production_checks')
      .select('error')
      .gt('created_at', new Date(Date.now() - 24 * 3_600_000).toISOString())
      .order('created_at', { ascending: false })
      .limit(1)
    if (error) throw error
    return (data?.[0] as { error?: string | null } | undefined)?.error !== PRODUCTION_CHECK_DID_NOT_RUN
  } catch (err) {
    plog.warn('could not tell whether the check is available; answering no', { err: errorForLog(err) })
    return false
  }
}

/** How long one answer about availability is kept, here and in the browser. */
const AVAILABLE_TTL_S = 300

function isFresh(row: { status: string; created_at: string }, now: number): boolean {
  if (row.status === 'done') return true
  return row.status === 'running' && now - Date.parse(row.created_at) < RUNNING_STALE_MS
}

function cleanSrc(v: unknown): string | null {
  return typeof v === 'string' && /^[A-Za-z0-9._:-]{1,64}$/.test(v) ? v : null
}

const SEVERITY_RANK = { high: 0, medium: 1, low: 2 } as const

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`
}

const UNREACHABLE_REASONS = new Set<string>(Object.keys(UNREACHABLE_TEXT))

/**
 * Why a stored or fresh result read no page at all, or null when it read one.
 * A result with no page and no finding is unreachable even without the
 * reason (reports stored before 2026-11-11 ended "done" that way).
 */
export function unreachableOf(findings: unknown, summary: unknown): UnreachableReason | null {
  const s = summary && typeof summary === 'object' ? (summary as { pages?: unknown; unreachable?: { reason?: unknown } }) : null
  const reason = s?.unreachable?.reason
  if (typeof reason === 'string') return UNREACHABLE_REASONS.has(reason) ? (reason as UnreachableReason) : 'no_answer'
  if (Array.isArray(s?.pages) && s.pages.length === 0 && (!Array.isArray(findings) || findings.length === 0)) return 'no_answer'
  return null
}

/** What passed, in plain words, for a report with nothing to fix. */
function passedChecks(summary: CheckResult['summary']): string[] {
  const out: string[] = []
  const ok = summary.pages.filter((p) => p.status !== null && p.status < 400).length
  if (summary.pages.length) out.push(`${plural(ok, 'page', 'pages')} of ${summary.pages.length} opened without an error`)
  if (summary.linksChecked) out.push(`${plural(summary.linksChecked, 'link', 'links')} checked, none broken`)
  if (summary.imagesChecked) out.push(`${plural(summary.imagesChecked, 'image', 'images')} checked, all load`)
  if (summary.https === 'ok') out.push('http:// sends visitors to https://')
  const headers = Object.values(summary.headers)
  if (headers.length && headers.every(Boolean)) out.push(`All ${headers.length} security headers are sent`)
  if (summary.scriptsChecked && summary.scriptsWithSourceMaps === 0) out.push('No source maps published')
  return out
}

/** The pasted address pre-filled on the check page, so "check again" is one press. */
export function rerunUrl(url: string): string {
  return `${reportPage()}?url=${encodeURIComponent(url)}`
}

/**
 * The KENSAURUS email kit (yen-yen ADR 0100) as kind `transactional`, with no
 * "More from KENSAURUS" row: the visitor asked for this one report, and its
 * address is deleted once it is sent.
 */
function onKit(doc: EmailDoc, subject: string, campaign: string): { subject: string; text: string; html: string } {
  const mail = renderDocOnKit(doc, { subject, campaign, crossLinks: false })
  return { subject: mail.subject, text: mail.text, html: mail.html }
}

/** The email for a site no page of which could be read: a failed check, said plainly. */
export function buildUnreachableEmail(host: string, id: string, url: string, reason: UnreachableReason): { subject: string; text: string; html: string } {
  const t = UNREACHABLE_TEXT[reason]
  const doc: EmailDoc = {
    preheader: 'This is not a pass: the check could not open your site.',
    heading: `We could not reach ${host}`,
    blocks: [
      {
        kind: 'p',
        text: `Mushi Mushi tried to open ${host} the way a first-time visitor would, and could not. ${t.error} ${
          t.certain ? 'This is not a pass: if we could not open it, your visitors most likely cannot either.' : 'This is not a pass, but it may only have been slow at that moment, so check again before you change anything.'
        }`,
      },
      { kind: 'p', text: `What to try: ${t.tryThis}` },
      ...(hasReportPage()
        ? [{ kind: 'button' as const, label: 'Check again', url: rerunUrl(url) }, { kind: 'link' as const, label: 'Open the report', url: reportUrl(id) }]
        : []),
    ],
    footer: [
      'You asked for this email on the Mushi Mushi Production Check page. It is the only one you will get about this check: your address is not on any mailing list, and it was deleted after this email was sent.',
    ],
  }
  return onKit(doc, `We could not reach ${host} (Production Check)`, 'production-check-unreachable')
}

/**
 * The one report email: the findings themselves (worst first, at most
 * EMAIL_MAX_FINDINGS), or what passed, then one button to the full report.
 * Without a report page to link to, all findings are in the mail.
 */
export function buildReportEmail(
  host: string,
  id: string,
  result: Pick<CheckResult, 'findings'> & { summary?: CheckResult['summary'] },
): { subject: string; text: string; html: string } {
  const c = severityCounts(result.findings)
  const n = result.findings.length
  const shown = [...result.findings]
    .sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity])
    .slice(0, hasReportPage() ? EMAIL_MAX_FINDINGS : undefined)
  const counts = [c.high && `${c.high} to fix first`, c.medium && `${c.medium} to fix soon`, c.low && `${c.low} nice to fix`]
    .filter(Boolean)
    .join(', ')
  const doc: EmailDoc = n
    ? {
        preheader: `${counts}. Each one comes with how to fix it.`,
        heading: `${plural(n, 'thing', 'things')} to fix on ${host}`,
        blocks: [
          { kind: 'p', text: `Mushi Mushi read the public pages of ${host} the way a first-time visitor sees them: ${counts}.` },
          {
            kind: 'findings',
            rows: shown.map((f) => ({ severity: f.severity, title: f.title, detail: f.prompt ? `Paste into Lovable, Bolt or your AI editor: ${f.prompt}` : `How to fix: ${f.fix}` })),
            ...(n > shown.length ? { more: `And ${n - shown.length} more in the full report.` } : {}),
          },
          ...reportButton(id),
          ...signupBlocks(id, 'This check only sees what a first visitor sees. For the bugs your users run into later, you can put a Mushi Mushi report button in your app. They tap it, and you read what probably broke and how to fix it. It is free for three apps:'),
        ],
        footer: [
          'You asked for this email on the Mushi Mushi Production Check page. It is the only one you will get about this check: your address is not on any mailing list, and it was deleted after this email was sent.',
        ],
      }
    : {
        preheader: `Nothing to fix on the pages Mushi Mushi could read.`,
        heading: `${host} passed the Production Check`,
        blocks: [
          { kind: 'p', text: `Mushi Mushi read the public pages of ${host} the way a first-time visitor sees them and found nothing to fix.` },
          ...(result.summary ? [{ kind: 'checks' as const, items: passedChecks(result.summary) }] : []),
          ...reportButton(id),
          ...signupBlocks(id, 'This check only sees what a first visitor sees, not what happens after someone signs in. For that, you can put a Mushi Mushi report button in your app. Your users tap it, and you read what probably broke and how to fix it. It is free for three apps:'),
        ],
        footer: [
          'You asked for this email on the Mushi Mushi Production Check page. It is the only one you will get about this check: your address is not on any mailing list, and it was deleted after this email was sent.',
        ],
      }
  return onKit(
    doc,
    n ? `${host}: ${plural(n, 'thing', 'things')} to fix (Production Check)` : `${host} passed the Production Check`,
    n ? 'production-check-findings' : 'production-check-passed',
  )
}

export interface RunDeps {
  run?: typeof runProductionCheck
  send?: typeof sendTransactionalEmail
  emit?: typeof emitProductEvent
  selfProjectId: string
}

/** One report email; true only when the provider accepted it. */
async function sendReportEmail(
  to: string,
  url: string,
  id: string,
  result: Pick<CheckResult, 'findings'> & { summary?: CheckResult['summary'] },
  send: typeof sendTransactionalEmail = sendTransactionalEmail,
): Promise<boolean> {
  const unreachable = unreachableOf(result.findings, result.summary)
  const mail = unreachable ? buildUnreachableEmail(addressLabel(url), id, url, unreachable) : buildReportEmail(addressLabel(url), id, result)
  const sent = await send({ to, subject: mail.subject, text: mail.text, html: mail.html, tags: { kind: 'production_check' } })
  if (!sent.ok) plog.warn('report email not sent', { checkId: id, reason: sent.reason })
  return sent.ok
}

/** Run one check and store its outcome; then the email, then the event. */
export async function runAndStore(
  db: Db,
  row: { id: string; url: string; email: string | null; src: string | null },
  firecrawlKey: string | { key: string; baseUrl?: string },
  deps: RunDeps,
): Promise<void> {
  const cred = typeof firecrawlKey === 'string' ? { key: firecrawlKey } : firecrawlKey
  const run = deps.run ?? runProductionCheck
  let result: CheckResult | null = null
  let failure: string | null = null
  let didNotRun = false
  try {
    result = await run(row.url, { firecrawlKey: cred.key, ...(cred.baseUrl ? { firecrawlBaseUrl: cred.baseUrl } : {}), resolver: runtimeResolver() })
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    plog.warn('production check failed', { checkId: row.id, err: errorForLog(err) })
    didNotRun = /FIRECRAWL_(NO_CREDITS|AUTH_FAILED|RATE_LIMITED|HTTP_40[123]|HTTP_429)/.test(msg)
    failure = didNotRun ? PRODUCTION_CHECK_DID_NOT_RUN : 'The check could not finish. Try again in a few minutes.'
  }
  const finishedAt = new Date().toISOString()
  // No page read at all: a failed check that says why, never an empty pass.
  const unreachable = result ? unreachableOf(result.findings, result.summary) : null
  if (result && unreachable) result = { findings: [], summary: { ...result.summary, unreachable: { reason: unreachable } } }
  const { error } = await db
    .from('production_checks')
    .update(
      result && !unreachable
        ? { status: 'done', findings: result.findings, summary: result.summary, finished_at: finishedAt }
        : result && unreachable
          ? { status: 'failed', error: UNREACHABLE_TEXT[unreachable].error, findings: [], summary: result.summary, finished_at: finishedAt }
          : { status: 'failed', error: failure, finished_at: finishedAt },
    )
    .eq('id', row.id)
  if (error) plog.warn('could not store the check', { checkId: row.id, err: errorForLog(error) })

  let emailed = false
  if (result && row.email) {
    emailed = await sendReportEmail(row.email, row.url, row.id, result, deps.send)
  }
  if (row.email) {
    // One email only: the address is not kept after the attempt.
    await db.from('production_checks').update({ email: null, email_sent_at: emailed ? new Date().toISOString() : null }).eq('id', row.id)
  }

  const counts = result ? severityCounts(result.findings) : { high: 0, medium: 0, low: 0 }
  await (deps.emit ?? emitProductEvent)(db, {
    eventName: 'production_check_finished',
    surface: 'server',
    dedupKey: `production_check_finished:${row.id}`,
    properties: {
      project_id: deps.selfProjectId,
      outcome: result && !unreachable ? 'done' : didNotRun ? 'did_not_run' : 'failed',
      // Why a check failed: the site could not be reached (with the reason),
      // or the check itself broke (crashed). One the checker's own Firecrawl
      // stopped did not run (out of capacity).
      ...(unreachable ? { failure: 'unreachable', reason: unreachable } : result ? {} : { failure: didNotRun ? 'did_not_run' : 'error' }),
      // false when Firecrawl could not render the home page (the report then
      // rests on the plain fetch only), so a broken key or API shows in the funnel.
      rendered: result ? result.summary.rendered : false,
      high: counts.high,
      medium: counts.medium,
      low: counts.low,
      src: row.src,
    },
  })
}

/** Host plus path ("kensaur.us/glot-it"): apps under a path share a host. */
function addressLabel(url: string): string {
  const u = new URL(url)
  return `${u.host}${u.pathname.replace(/\/+$/, '')}`
}

export function registerProductionCheckRoutes(app: Hono<{ Variables: Variables }>) {
  app.post('/v1/public/production-check', limitBody('sdk'), async (c) => {
    const body = (await c.req.json().catch(() => null)) as { url?: unknown; email?: unknown; src?: unknown } | null
    const checked = checkPublicUrl(body?.url)
    if (!checked.ok) return c.json({ ok: false, error: { code: checked.code, message: checked.message } }, 400)
    const dnsOk = await resolvesPublic(checked.url.hostname, runtimeResolver(), (err) =>
      plog.warn('DNS lookup failed; hostname rules only', { err: errorForLog(err) }),
    )
    if (!dnsOk) {
      return c.json({ ok: false, error: { code: 'NOT_PUBLIC', message: UNREACHABLE_ADDRESS } }, 400)
    }
    let email: string | null = null
    if (typeof body?.email === 'string' && body.email.trim()) {
      email = body.email.trim().toLowerCase()
      if (email.length > 254 || !EMAIL_RE.test(email)) {
        return c.json({ ok: false, error: { code: 'INVALID_EMAIL', message: 'That email address does not look right. Leave it empty to skip the email.' } }, 400)
      }
    }
    const src = cleanSrc(body?.src)
    const origin = checked.origin
    const db = getServiceClient()

    // A report for this address from the last 24 h: hand it back, spend
    // nothing. Per address, not per origin: apps hosted under a path share an
    // origin (kensaur.us/glot-it, kensaur.us/yen-yen) and must not get each
    // other's report (production_check_begin applies the same rule).
    const sameAddress = sameAddressVariants(checked.url.href)
    const { data: recent, error: recentErr } = await db
      .from('production_checks')
      .select('id, status, created_at')
      .eq('origin', origin)
      .in('url', sameAddress)
      .gt('created_at', new Date(Date.now() - 24 * 3_600_000).toISOString())
      .order('created_at', { ascending: false })
      .limit(5)
    if (recentErr) {
      plog.warn('recent-check read failed', { err: errorForLog(recentErr) })
      return c.json({ ok: false, error: { code: 'UNAVAILABLE', message: 'The check is not available right now. Try again in a minute.' } }, 503)
    }
    const hit = (recent ?? []).find((r) => isFresh(r as { status: string; created_at: string }, Date.now())) as { id: string; status: string } | undefined

    // Keyed with a server secret every edge function has, so the stored hash
    // cannot be reversed by hashing the IPv4 space.
    const secret = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || undefined
    const visitorHash = async () => hashIp(await callerIp((n) => c.req.header(n), secret), secret ?? 'mushi-production-check')

    if (hit) {
      // The site was checked today: its report, and the email when asked for.
      // Sending spends the visitor's hourly budget, so a cached site cannot be
      // used to mail any number of addresses. A check still running has no
      // report to send yet (and its row must not take a second address).
      let emailed = false
      if (email && hit.status === 'done') {
        const spend = await claim(db, actorFromHash(await visitorHash()), 'production_check_ip', CHECKS_PER_IP_PER_HOUR, '1 hour')
        if (spend === 'ok') {
          const { data: done } = await db.from('production_checks').select('findings, summary').eq('id', hit.id).maybeSingle()
          if (done) {
            const row = done as { findings?: unknown; summary?: unknown }
            const findings = (row.findings ?? []) as CheckResult['findings']
            const summary = (row.summary && typeof row.summary === 'object' && Array.isArray((row.summary as CheckResult['summary']).pages)) ? row.summary as CheckResult['summary'] : undefined
            runInBackground(sendReportEmail(email, checked.url.href, hit.id, { findings, summary }), 'production-check-email')
            emailed = true
          }
        }
      }
      return c.json({ ok: true, data: { id: hit.id, status: hit.status, cached: true, emailed } })
    }

    const checker = await checkerKey(db)
    if (!checker) {
      return c.json({ ok: false, error: { code: 'CHECK_UNAVAILABLE', message: 'The Production Check is switched off right now. Try again later.' } }, 503)
    }
    const { projectId: selfProjectId, firecrawl } = checker

    const ipHash = await visitorHash()
    const perIp = await claim(db, actorFromHash(ipHash), 'production_check_ip', CHECKS_PER_IP_PER_HOUR, '1 hour')
    if (perIp !== 'ok') {
      c.header('Retry-After', perIp === 'limited' ? '3600' : '60')
      return c.json(
        { ok: false, error: { code: 'RATE_LIMITED', message: perIp === 'limited' ? `You can run ${CHECKS_PER_IP_PER_HOUR} checks an hour. Try again later.` : 'The check is not available right now. Try again in a minute.' } },
        perIp === 'limited' ? 429 : 503,
      )
    }
    const global = await claim(db, GLOBAL_ACTOR, 'production_check_global', CHECKS_PER_DAY, '1 day')
    if (global !== 'ok') {
      c.header('Retry-After', '3600')
      return c.json({ ok: false, error: { code: 'DAILY_LIMIT', message: 'Today\'s free checks are used up. Try again tomorrow.' } }, global === 'limited' ? 429 : 503)
    }

    const { data: begun, error: beginErr } = await db.rpc('production_check_begin', {
      p_origin: origin,
      p_url: checked.url.href,
      p_ip_hash: ipHash,
      p_email: email,
      p_src: src,
    })
    const row = (Array.isArray(begun) ? begun[0] : begun) as { check_id?: string; cached?: boolean } | null
    if (beginErr || !row?.check_id) {
      plog.warn('production_check_begin failed', { err: errorForLog(beginErr) })
      return c.json({ ok: false, error: { code: 'UNAVAILABLE', message: 'The check is not available right now. Try again in a minute.' } }, 503)
    }
    if (row.cached) return c.json({ ok: true, data: { id: row.check_id, status: 'running', cached: true, emailed: false } })

    void emitProductEvent(db, {
      eventName: 'production_check_started',
      surface: 'server',
      dedupKey: `production_check_started:${row.check_id}`,
      properties: { project_id: selfProjectId, src },
    })
    runInBackground(
      runAndStore(db, { id: row.check_id, url: checked.url.href, email, src }, { key: firecrawl.key, baseUrl: firecrawl.provider?.kind === 'firecrawl_compatible' ? firecrawl.provider.baseUrl : undefined }, { selfProjectId }),
      'production-check',
    )
    return c.json({ ok: true, data: { id: row.check_id, status: 'running', cached: false, emailed: email !== null } }, 202)
  })

  let asked: { at: number; available: boolean } | null = null
  app.get('/v1/public/production-check', async (c) => {
    if (!asked || Date.now() - asked.at > AVAILABLE_TTL_S * 1000) asked = { at: Date.now(), available: await checkAvailable(getServiceClient()) }
    c.header('Cache-Control', `public, max-age=${AVAILABLE_TTL_S}`)
    return c.json({ ok: true, data: { available: asked.available } })
  })

  app.get('/v1/public/production-check/:id', async (c) => {
    const id = c.req.param('id') ?? ''
    if (!UUID_RE.test(id)) return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'No such check.' } }, 404)
    const db = getServiceClient()
    const { data, error } = await db
      .from('production_checks')
      .select('id, url, status, findings, summary, error, created_at, finished_at')
      .eq('id', id)
      .maybeSingle()
    if (error) return c.json({ ok: false, error: { code: 'UNAVAILABLE', message: 'Could not load the report. Try again in a minute.' } }, 503)
    if (!data) return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'No such check. Reports are kept for 90 days.' } }, 404)
    // Named fields only: the email, IP hash and src never leave, whatever the select returns.
    const d = data as Record<string, unknown>
    const row = {
      id: d.id as string,
      url: d.url as string,
      status: d.status as string,
      findings: d.findings,
      summary: d.summary,
      error: (d.error as string | null) ?? null,
      created_at: d.created_at as string,
      finished_at: (d.finished_at as string | null) ?? null,
    }
    if (row.status === 'running' && Date.now() - Date.parse(row.created_at) >= RUNNING_STALE_MS) {
      row.status = 'failed'
      row.error = 'The check ran out of time. Try again in a few minutes.'
      await db.from('production_checks').update({ status: 'failed', error: row.error, finished_at: new Date().toISOString() }).eq('id', id).eq('status', 'running')
    }
    // Could not reach the site (also a report stored before 2026-11-11 as
    // "done" with no page read): a failed check, in the response only.
    const reason = row.status === 'running' ? null : unreachableOf(row.findings, row.summary)
    let failure: 'unreachable' | 'error' | 'did_not_run' | null = null
    let advice: string | null = null
    if (reason) {
      failure = 'unreachable'
      advice = UNREACHABLE_TEXT[reason].tryThis
      if (row.status === 'done') {
        row.status = 'failed'
        row.error = UNREACHABLE_TEXT[reason].error
        row.findings = []
        row.summary = { ...(row.summary as Record<string, unknown>), unreachable: { reason } }
      }
    } else if (row.status === 'failed') {
      // Out of capacity: the check did not run, and the page says so (never "failed").
      failure = row.error === PRODUCTION_CHECK_DID_NOT_RUN ? 'did_not_run' : 'error'
    }
    c.header('Cache-Control', row.status === 'running' ? 'no-store' : 'public, max-age=300')
    return c.json({ ok: true, data: { ...row, failure, advice } })
  })
}
