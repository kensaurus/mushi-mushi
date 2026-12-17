/**
 * FILE: apps/admin/src/lib/sentryIssueLink.ts
 * PURPOSE: Where "Open in Sentry" goes. Links the server made come first. The
 *          address that came with a report was chosen by whoever sent it, with
 *          the app's public key: it counts only on sentry.io.
 */
import type { ReportSentryLink } from '../components/report-detail/types'

function httpsUrl(raw: unknown): URL | null {
  if (typeof raw !== 'string') return null
  try {
    const url = new URL(raw)
    return url.protocol === 'https:' && !url.username && !url.password ? url : null
  } catch {
    return null
  }
}

export function sentryIssueLink(stored: string | null | undefined, links: readonly ReportSentryLink[], fromSender: unknown): string | null {
  const own = [stored, ...links.map((l) => l.external_url)].filter((u): u is string => typeof u === 'string' && u !== '')
  if (own[0]) return own[0]
  const url = httpsUrl(fromSender)
  return url && (url.host === 'sentry.io' || url.host.endsWith('.sentry.io')) ? url.href : null
}
