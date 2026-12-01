/**
 * FILE: apps/admin/src/components/TitleWithId.tsx
 * PURPOSE: A bug title with its plain words first and a leading tracker id
 *          ("BL-014: e2e specs …") as small secondary text after it
 *          (re-check 2026-12-01, N11: internal ids led the titles). The split
 *          is `splitTrackerId` in lib/format.ts, shared with the plain-text
 *          `trackerIdLast`.
 */

import { splitTrackerId } from '../lib/format'

export function TitleWithId({ text }: { text: string }) {
  const { title, id } = splitTrackerId(text)
  return (
    <>
      {title}
      {id ? (
        <span className="ml-1.5 whitespace-nowrap text-2xs font-normal text-fg-muted" data-testid="title-tracker-id">
          {id}
        </span>
      ) : null}
    </>
  )
}
