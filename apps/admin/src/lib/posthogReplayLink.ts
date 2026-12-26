/**
 * FILE: apps/admin/src/lib/posthogReplayLink.ts
 * PURPOSE: The PostHog replay link an app sent with a report, under any metadata key (the docs use
 *          `posthogReplay`). Whoever sends a report picks its metadata, so only the exact form that
 *          PostHog's `get_session_replay_url()` gives, on posthog.com over https, becomes a link.
 */
const REPLAY_LINK =
  /^https:\/\/\w+\.posthog\.com\/project\/phc_\w+\/replay\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}(?:\?t=\d+)?$/i

export function posthogReplayLink(metadata: Record<string, unknown> | null | undefined): string | null {
  const found = Object.values(metadata ?? {}).find((v) => typeof v === 'string' && REPLAY_LINK.test(v))
  return (found as string | undefined) ?? null
}
