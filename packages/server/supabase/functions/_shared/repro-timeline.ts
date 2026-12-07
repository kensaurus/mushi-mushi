/**
 * FILE: packages/server/supabase/functions/_shared/repro-timeline.ts
 * PURPOSE: ADR 0129 §5: a report's recorded path (repro_timeline) as short steps a Playwright guard
 *          can follow. Kept apart from bug-guards.ts so the fix packet (api) loads only this. Pure.
 */

// ─────────────────────────────────────────────────────────────────────────────
// UI bugs: the recorded path, as steps a Playwright guard can follow
// ─────────────────────────────────────────────────────────────────────────────

function pathOnly(url: unknown): string | null {
  if (typeof url !== 'string' || !url.trim()) return null
  const s = url.trim()
  try {
    const u = new URL(s, 'https://app.invalid')
    const hash = u.hash && u.hash.startsWith('#/') ? u.hash.replace(/\?.*$/, '') : ''
    return `${u.pathname}${hash}`.slice(0, 120)
  } catch {
    return s.replace(/[?#].*$/, '').slice(0, 120)
  }
}

function oneLine(text: unknown, max: number): string {
  return String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, max)
}

/**
 * The report's `repro_timeline` (web SDK capture/timeline.ts) as short steps: pages opened, what was
 * clicked, and requests that failed. Paths only (no query values, no host), click text cut to 50
 * characters. The steps are the reporter's session, so callers keep them inside the untrusted fence.
 */
export function timelineSteps(timeline: unknown, max = 25): string[] {
  if (!Array.isArray(timeline)) return []
  const out: string[] = []
  let lastRoute: string | null = null
  for (const e of timeline as Array<{ kind?: unknown; payload?: Record<string, unknown> | null }>) {
    const p = e?.payload ?? {}
    if (e?.kind === 'route') {
      const route = pathOnly(p.route ?? p.href)
      if (route && route !== lastRoute) out.push(`Open ${route}`)
      lastRoute = route ?? lastRoute
    } else if (e?.kind === 'click') {
      const text = oneLine(p.text, 50)
      const tag = oneLine(p.tag, 12) || 'element'
      out.push(text ? `Click the ${tag} "${text}"` : `Click a ${tag}`)
    } else if (e?.kind === 'request') {
      const status = typeof p.status === 'number' ? p.status : null
      if ((status !== null && status >= 400) || p.error) {
        const path = pathOnly(p.url)
        if (path) out.push(`${oneLine(p.method, 8).toUpperCase() || 'GET'} ${path} failed${status ? ` (${status})` : ''}`)
      }
    }
  }
  return out.slice(-max)
}
