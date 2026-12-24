/**
 * FILE: apps/admin/src/components/security/SignOutFailedHost.tsx
 * PURPOSE: Root-mounted. Says it once, for every sign-out button, when the
 *          browser kept the session: the person is still signed in here.
 */
import { useEffect } from 'react'
import { SIGN_OUT_FAILED_EVENT } from '../../lib/endSession'
import { useToast } from '../../lib/toast'

export function SignOutFailedHost() {
  const { error } = useToast()
  useEffect(() => {
    const say = () =>
      error('You are still signed in on this device', "Your browser kept the session. Try again, or clear this site's data in the browser settings.")
    window.addEventListener(SIGN_OUT_FAILED_EVENT, say)
    return () => window.removeEventListener(SIGN_OUT_FAILED_EVENT, say)
  }, [error])
  return null
}
