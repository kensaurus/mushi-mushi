/**
 * FILE: apps/admin/src/lib/format.ts
 * PURPOSE: Tiny string-formatting helpers shared across the admin UI. Keep
 *          this file dependency-free and pure so it can be reused inside any
 *          component or hook without setup.
 */

/**
 * Pluralize a noun based on a count. Works with both regular ("report" →
 * "reports") and irregular ("attempt" → "attempts") plurals — pass the plural
 * form explicitly when it isn't `${single}s`.
 *
 * Examples:
 *   pluralize(1, 'report')          // 'report'
 *   pluralize(0, 'report')          // 'reports'
 *   pluralize(2, 'attempt')         // 'attempts'
 *   pluralize(1, 'fix', 'fixes')    // 'fix'
 *   pluralize(2, 'fix', 'fixes')    // 'fixes'
 */
export function pluralize(count: number, single: string, plural?: string): string {
  if (count === 1) return single
  return plural ?? `${single}s`
}

/** Pluralize and prefix with the count: `2 reports`, `1 fix`. */
export function pluralizeWithCount(count: number, single: string, plural?: string): string {
  return `${count} ${pluralize(count, single, plural)}`
}

/**
 * Format a USD amount with adaptive precision so a $0.0001 Haiku ping still
 * surfaces but a $42 month reads cleanly. Used by every LLM-cost surface in
 * the admin (Billing, Prompt Lab, Health) so all three pages render the same
 * shape.
 *
 * Buckets:
 *   null/undefined → '—'
 *   exactly 0      → '$0.00'
 *   <$0.0001       → '<$0.0001' (avoid scientific notation for tiny pings)
 *   <$0.01         → 4 decimals  ('$0.0042')
 *   <$1            → 3 decimals  ('$0.123')
 *   else           → 2 decimals  ('$42.00')
 */
export function formatLlmCost(usd: number | null | undefined): string {
  if (usd == null) return '—'
  if (usd === 0) return '$0.00'
  if (usd < 0.0001) return '<$0.0001'
  if (usd < 0.01) return `$${usd.toFixed(4)}`
  if (usd < 1) return `$${usd.toFixed(3)}`
  return `$${usd.toFixed(2)}`
}

/**
 * A whole number typed into a form field, within [min, max], or null.
 * Numeric inputs used to store `parseInt(value)` directly, so a cleared
 * field became NaN and was sent as `null`.
 */
export function parseBoundedInt(raw: string, min: number, max: number): number | null {
  if (!/^\s*-?\d+\s*$/.test(raw)) return null
  const n = Number(raw)
  return Number.isSafeInteger(n) && n >= min && n <= max ? n : null
}

/**
 * ISO timestamp for a `datetime-local` value the user entered as UTC
 * (`YYYY-MM-DDTHH:mm`, optional seconds), or null when it is not one.
 * `new Date(value)` would parse it as local time.
 */
export function utcInputToIso(value: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(value)) return null
  const d = new Date(`${value}${value.length === 16 ? ':00' : ''}Z`)
  return Number.isNaN(d.getTime()) ? null : d.toISOString()
}

/** A tracker id at the start of a title: "BL-014:", "[ABC-12]", "GH-7 —". */
// A separator is required ("UTF-8 encoding breaks" keeps its first word): a colon, a bar, a spaced dash, or brackets.
// "Backlog item BL-014: …" (the backlog import's titles) leads with the id too (re-check 2026-12-01, N11).
const LEADING_TRACKER_ID = /^\s*(?:Backlog item\s+)?(?:\[([A-Z][A-Z0-9]{0,9}-\d{1,6})\]\s*[:|]?|([A-Z][A-Z0-9]{0,9}-\d{1,6})(?:\s*[:|]|\s+[-–—]))\s*(\S[\s\S]*)$/

/**
 * A title and the tracker id that led it: "BL-014: e2e specs time out" is
 * { title: "e2e specs time out", id: "BL-014" }. The one place the console
 * splits them (re-check 2026-12-01, N11): <TitleWithId> shows the title and
 * the id as small secondary text; plain-text places use `trackerIdLast`.
 */
export function splitTrackerId(text: string): { title: string; id: string | null } {
  const m = LEADING_TRACKER_ID.exec(text)
  if (!m) return { title: text, id: null }
  return { title: m[3]!.trim(), id: m[1] ?? m[2] ?? null }
}

/**
 * The plain sentence first, a leading tracker id moved to the end, for display
 * only: "BL-014: e2e specs time out" reads "e2e specs time out (BL-014)"
 * (live walk 2026-12-01: internal ids led the bug titles).
 */
export function trackerIdLast(text: string): string {
  const { title, id } = splitTrackerId(text)
  return id ? `${title} (${id})` : text
}

const SHORT_MONTH = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const

/**
 * The console's one date format (re-check 2026-12-01, N7): "1 Dec", "1 Dec
 * 22:07" with the time, and "18 Apr 2025" when the year is not this one.
 * Screens' `screensDate` reads the same. Local time unless `timeZone: 'UTC'`.
 * Empty for a missing or unreadable date.
 */
export function consoleDate(
  iso: string | number | Date | null | undefined,
  opts: { time?: boolean; now?: Date; timeZone?: 'UTC' } = {},
): string {
  if (iso == null || iso === '') return ''
  const d = iso instanceof Date ? iso : new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const utc = opts.timeZone === 'UTC'
  const now = opts.now ?? new Date()
  const year = utc ? d.getUTCFullYear() : d.getFullYear()
  const nowYear = utc ? now.getUTCFullYear() : now.getFullYear()
  const day = `${utc ? d.getUTCDate() : d.getDate()} ${SHORT_MONTH[utc ? d.getUTCMonth() : d.getMonth()]}${year === nowYear ? '' : ` ${year}`}`
  if (!opts.time) return day
  const hh = String(utc ? d.getUTCHours() : d.getHours()).padStart(2, '0')
  const mm = String(utc ? d.getUTCMinutes() : d.getMinutes()).padStart(2, '0')
  return `${day} ${hh}:${mm}`
}

const SHORT_WEEKDAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const

/**
 * The time of day in the console's format, beside `consoleDate`: "22:07", or "22:07:05" with
 * seconds. Never the browser's locale (r-review 2026-12-18, U5: a Japanese browser printed
 * 「12月17日」 inside English sentences). Local time unless `timeZone: 'UTC'`. Empty when unreadable.
 */
export function consoleClock(
  iso: string | number | Date | null | undefined,
  opts: { seconds?: boolean; timeZone?: 'UTC' } = {},
): string {
  if (iso == null || iso === '') return ''
  const d = iso instanceof Date ? iso : new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const utc = opts.timeZone === 'UTC'
  const parts = utc ? [d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds()] : [d.getHours(), d.getMinutes(), d.getSeconds()]
  return parts.slice(0, opts.seconds ? 3 : 2).map((n) => String(n).padStart(2, '0')).join(':')
}

/** The day of the week in English, "Mon", for day columns. Local time unless `timeZone: 'UTC'`. */
export function consoleWeekday(iso: string | number | Date | null | undefined, opts: { timeZone?: 'UTC' } = {}): string {
  if (iso == null || iso === '') return ''
  const d = iso instanceof Date ? iso : new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return SHORT_WEEKDAY[opts.timeZone === 'UTC' ? d.getUTCDay() : d.getDay()]!
}

/**
 * Server text with ISO timestamps in the console's format: the server doctor said "(last sweep
 * 2026-12-10T02:19:29.515+00:00)" (walk r8 #34). Formatted here, in the viewer's time zone,
 * rather than in the server line (the `api` function is at its upload budget).
 */
export function withConsoleDates(text: string, opts: { now?: Date } = {}): string {
  return text.replace(/\b\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:?\d\d)?/g, (iso) => consoleDate(iso, { time: true, now: opts.now }) || iso)
}

/**
 * Text with IPv4 addresses (and their ports) as "[address]", the words the server stores since r9
 * (_shared/known-issues.ts). A search stored before the scrub read "error sending request from
 * 10.32.49.242 for (104.18.38.10:443)" (walk r8 #40); one scrubbed by hand then read "from  for
 * ():" (walk r9 #40), so that emptied form gets its placeholders back.
 */
export function withoutAddresses(text: string): string {
  return text
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d{1,5})?\b/g, '[address]')
    .replace(/\bfrom\s+for\s*\(\s*\)/g, 'from [address] for ([address])')
}

/**
 * A run of times in the console's format: one time "11 Dec 09:01"; a run within a day
 * "11 Dec 09:00–09:01"; across days "10 Dec – 11 Dec". The activity log printed the browser's
 * locale ("12/11/2026, 9:01:45 AM") beside "11 Dec 09:00" elsewhere (walk r8 #42).
 */
export function consoleTimeSpan(oldest: string, newest: string, opts: { now?: Date } = {}): string {
  const a = new Date(oldest)
  const b = new Date(newest)
  if (Number.isNaN(a.getTime()) || Number.isNaN(b.getTime())) return consoleDate(newest, { time: true, now: opts.now })
  if (a.getTime() === b.getTime()) return consoleDate(newest, { time: true, now: opts.now })
  const dayA = consoleDate(a, { now: opts.now })
  const dayB = consoleDate(b, { now: opts.now })
  if (dayA !== dayB) return `${dayA} – ${dayB}`
  const hm = (d: Date) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  // Entries within one minute (five audit rows in one second) read as one time, not "13:53–13:53".
  return hm(a) === hm(b) ? `${dayB} ${hm(b)}` : `${dayB} ${hm(a)}–${hm(b)}`
}

/**
 * A report's headline: the part before " — " when the classifier wrote "what — more detail"
 * ("The GET /api/calendar request failed… — The request produced a PrismaClientKnownRequestError…"
 * said one fact twice in every row, 2026-11-16). The whole text stays the tooltip. A short
 * first part (under 20 characters) is not a headline, so the text is kept whole.
 */
export function reportHeadline(raw: string): string {
  const text = trackerIdLast(raw)
  const at = text.indexOf(' — ')
  if (at < 20) return packageFirst(text)
  return packageFirst(text.slice(0, at).replace(/[.;:,]\s*$/, ''))
}

const SECURITY_HOLE = /^Known security (holes?) in (.+): upgrade to (\S+)$/

/**
 * The daily dependency check titles every bug "Known security hole in ws 7.5.14: upgrade to
 * 7.5.16" (server vuln-watch.ts), so a cut list showed eight rows that began alike and ended
 * before the version (console walk, 2027-01-01). For display the package and what to do lead:
 * "ws 7.5.14 → 7.5.16: known security hole". Any other title is left as it is.
 */
export function packageFirst(title: string): string {
  const m = SECURITY_HOLE.exec(title)
  return m ? `${m[2]} → ${m[3]}: known security ${m[1]}` : title
}

/**
 * Round numbers with four or more decimals for reading: "15.341893476 GB"
 * reads "15.34 GB" (owner's walkthrough, 2026-11-17: alarm reports carried
 * CloudWatch's raw values). Under 1, three significant digits, never a bare 0.
 * Whole numbers, short decimals and versions (1.2.3) are left as they are.
 * Mirrors the server's `roundLongDecimals` (_shared/cloudwatch-ingest.ts),
 * which rounds new alarm reports at intake; this covers older ones.
 */
export function roundLongDecimals(text: string): string {
  return text.replace(/(?<![\w.])(-?\d+)\.(\d{4,})(?![\w.])/g, (match, whole: string) => {
    const n = Number(match)
    if (!Number.isFinite(n)) return match
    const fixed = Math.abs(n) < 1 && n !== 0 ? String(Number(n.toPrecision(3))) : n.toFixed(Math.abs(n) >= 100 ? 1 : 2)
    const trimmed = fixed.includes('e') ? fixed : fixed.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '')
    return trimmed === '' || trimmed === '-' ? whole : trimmed
  })
}
