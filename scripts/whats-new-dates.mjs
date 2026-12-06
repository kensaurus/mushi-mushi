// What's new dates (apps/admin/public/changelog.json), checked by `pnpm changelog:check`.
//
// An entry's `date` is the day its release shipped, so it is never after today (anywhere on
// Earth), and the feed is newest first. The console's unread dot compares dates:
// one entry dated in the future hides every later entry from people who opened
// the panel (2026-12-06: 31 entries carried migration-version dates, 12-07..12-11).

/**
 * The latest calendar date anywhere on Earth (UTC+14) as YYYY-MM-DD. An author in Tokyo who
 * writes today's local date before 09:00 is not failed; a date one day later than that is.
 */
export function latestToday(now = new Date()) {
  return new Date(now.getTime() + 14 * 3600 * 1000).toISOString().slice(0, 10)
}

/**
 * Problems with the feed's dates, one line per entry; empty when none.
 * @param {Array<{ id?: string, date?: string }>} entries the feed, in file order
 * @param {string} today YYYY-MM-DD, normally latestToday()
 */
export function whatsNewDateProblems(entries, today) {
  const out = []
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i]
    const id = e.id ?? `entry ${i}`
    if (typeof e.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(e.date)) {
      out.push(`${id}: date "${e.date}" is not YYYY-MM-DD`)
      continue
    }
    if (e.date > today) out.push(`${id}: dated ${e.date}, after today (${today}); use the day its release shipped`)
    const prev = entries[i - 1]
    if (prev && typeof prev.date === 'string' && e.date > prev.date) {
      out.push(`${id}: dated ${e.date}, newer than the entry above it (${prev.id} ${prev.date}); keep newest first`)
    }
  }
  return out
}
