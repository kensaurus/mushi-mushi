/**
 * FILE: apps/admin/src/components/MailOnItsWay.tsx
 * PURPOSE: The one answer after a link was asked for by mail: the same words for every address.
 *          What stays an error is decided in `mailRequestError` (lib/loginSubmit.ts).
 */
import type { ReactNode } from 'react'

export function MailOnItsWay({ email, link, hint }: {
  email: string
  /** What was asked for, with its article: "a reset link". */
  link: string
  hint?: ReactNode
}) {
  return (
    <>
      <p className="text-sm text-fg">
        If an account uses <strong className="wrap-anywhere">{email}</strong>, {link} is on its way.
      </p>
      <p className="text-xs text-fg-muted">{hint ?? 'Nothing there after a few minutes? Look in spam, then ask again.'}</p>
    </>
  )
}
