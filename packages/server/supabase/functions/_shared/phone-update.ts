/**
 * FILE: packages/server/supabase/functions/_shared/phone-update.ts
 * PURPOSE: When a fix is in a phone app. A phone app keeps the code it was installed with until a
 *          store release or a live update (OTA) reaches it, so the web deploy that fix-live.ts reads
 *          says nothing about it.
 *
 * REGRESSION: until 24 Dec 2026 a person who reported a bug from a phone app was told "A fix is now
 * in the app" as soon as the website had been deployed.
 *
 * The signal is an ops event the app's release workflow already can send (POST /v1/ops/events,
 * docs: integrations/ops-hub "Tell reporters when a phone update is out"):
 *   kind `deploy.succeeded`, a fact `Platform` that names iOS and/or Android, and as `url` the
 *   GitHub Actions run that published it. The run's commit (ci_jobs) says what the update contains.
 *   An app that publishes in another way sends the commit itself, as a fact `Commit`.
 *
 * Pure, and without fix-live.ts (api uploads this file): `firstUpdateWith` there finds the first
 * update that contains a fix.
 */

export type PhonePlatform = 'ios' | 'android'

const LOOPBACK: ReadonlySet<string> = new Set(['localhost', '127.0.0.1'])

/**
 * The phone app a report came from, or null for a website and for everything that does not say
 * (an import, a report sent by a script). `environment.native` is no proof: a website built from
 * the same code as its Capacitor app carries it too.
 */
export function reportPhonePlatform(environment: unknown): PhonePlatform | null {
  const env = (environment ?? {}) as { platform?: unknown; url?: unknown; userAgent?: unknown }
  // The native SDKs send exactly these; a browser sends "iPhone" or "Linux aarch64".
  if (env.platform === 'ios' || env.platform === 'ios-native') return 'ios'
  if (env.platform === 'android') return 'android'
  if (typeof env.url !== 'string') return null
  let url: URL
  try {
    url = new URL(env.url)
  } catch {
    return null
  }
  if (url.protocol === 'capacitor:' || url.protocol === 'ionic:') return 'ios'
  // Capacitor on Android serves the app from https://localhost. With a port it is a dev server, and a
  // desktop browser there has a website open.
  if (/^https?:$/.test(url.protocol) && LOOPBACK.has(url.hostname) && !url.port) {
    const browser = String(env.userAgent ?? '')
    if (/iPhone|iPad|iPod/.test(browser)) return 'ios'
    return !browser || /Android/i.test(browser) ? 'android' : null
  }
  return null
}

/** One ops event, as the sweep reads it. */
export interface PhoneUpdateEvent {
  project_id: string | null
  facts: unknown
  url: string | null
  occurred_at: string
}

export interface PhoneUpdate {
  projectId: string
  at: string
  /** The GitHub Actions run; null when the event names its commit instead. */
  runId: string | null
  platforms: PhonePlatform[]
  /** The commit that went out; for a run, null until ci_jobs has it. */
  commit: string | null
}

const RUN_URL = /^https:\/\/github\.com\/[^/\s]+\/[^/\s]+\/actions\/runs\/(\d+)/
const COMMIT = /^([0-9a-f]{7,40})\b/i

/** The phone updates among `deploy.succeeded` events: production, for every install, with the run that published them or its commit. */
export function phoneUpdates(events: readonly PhoneUpdateEvent[]): PhoneUpdate[] {
  const out: PhoneUpdate[] = []
  for (const e of events) {
    if (!e.project_id || !Array.isArray(e.facts)) continue
    const fact = (label: string) => {
      const f = (e.facts as Array<{ label?: unknown; value?: unknown } | null>).find((x) => String(x?.label ?? '').toLowerCase() === label)
      return f ? String(f.value ?? '') : null
    }
    const runId = RUN_URL.exec(e.url ?? '')?.[1] ?? null
    const commit = runId ? null : COMMIT.exec((fact('commit') ?? '').trim())?.[1]?.toLowerCase() ?? null
    if (!runId && !commit) continue
    const platform = fact('platform') ?? ''
    const platforms: PhonePlatform[] = [...(/\bios\b/i.test(platform) ? (['ios'] as const) : []), ...(/\bandroid\b/i.test(platform) ? (['android'] as const) : [])]
    if (platforms.length === 0) continue
    const channel = fact('channel')
    if (channel && channel.trim().toLowerCase() !== 'production') continue
    // "20% of installs first": most people do not have it yet.
    const percent = /(\d+(?:\.\d+)?)\s*%/.exec(fact('rollout') ?? '')
    if (percent && Number(percent[1]) < 100) continue
    out.push({ projectId: e.project_id, at: e.occurred_at, runId, platforms, commit })
  }
  return out.sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
}

/** The updates of one app for one phone platform that came after the fix shipped, oldest first. */
export function updatesAfter(updates: readonly PhoneUpdate[], projectId: string, platform: PhonePlatform, shippedAt: string | null): PhoneUpdate[] {
  const shipped = Date.parse(shippedAt ?? '')
  return updates.filter((u) => u.projectId === projectId && u.platforms.includes(platform) && Date.parse(u.at) >= shipped)
}
