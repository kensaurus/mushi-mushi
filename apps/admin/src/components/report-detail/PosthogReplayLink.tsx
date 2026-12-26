/**
 * FILE: apps/admin/src/components/report-detail/PosthogReplayLink.tsx
 * PURPOSE: Opens the PostHog replay an app linked to its report (lib/posthogReplayLink.ts).
 *          The link proves no recording: PostHog also gives one for a session it did not keep.
 */
import { IconExternalLink } from '../icons'

export function PosthogReplayLink({ href }: { href: string }) {
  return (
    <p className="text-sm text-fg-secondary" data-testid="posthog-replay">
      <a href={href} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 text-fg underline underline-offset-2">
        Open the replay in PostHog
        <IconExternalLink className="size-3.5" />
      </a>{' '}
      It may not be available: PostHog keeps only the sessions it recorded.
    </p>
  )
}
