/**
 * FILE: apps/admin/src/components/MailOnItsWay.tsx
 * PURPOSE: The one answer after a link was asked for by mail: the same words for every address.
 *          What stays an error is decided in `mailRequestError` (lib/loginSubmit.ts).
 */
import type { ReactNode } from 'react'
import { isCloudMode } from '../lib/env'

/** Without a mail server the sign-in server reports success and sends nothing, so the page cannot know. */
const SELF_HOSTED_HINT = 'Nothing there? Look in spam. This server may not send mail: ask the person who runs it.'

export function MailOnItsWay({ email, link, hint }: {
  email: string
  /** What was asked for, with its article: "a reset link". */
  link: string
  hint?: ReactNode
}) {
  return (
    <div className="space-y-1.5">
      <p className="text-sm text-fg">
        If an account uses <strong className="wrap-anywhere">{email}</strong>, {link} is on its way.
      </p>
      <p className="text-sm text-fg-secondary">{isCloudMode() ? (hint ?? 'Nothing there after a few minutes? Look in spam, then ask again.') : SELF_HOSTED_HINT}</p>
    </div>
  )
}
