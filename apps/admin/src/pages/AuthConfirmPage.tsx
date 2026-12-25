/**
 * FILE: apps/admin/src/pages/AuthConfirmPage.tsx
 * PURPOSE: /auth/confirm — the confirmation email's link lands here on the
 *          console's own domain, verifies the token hash, and opens setup
 *          (or the invite / deep link the sign-up came from). An expired or
 *          used link explains itself and offers sign-in or a new link.
 */

import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { EntryPage, EntryWaiting } from '../components/entry/EntryPage'
import { MailOnItsWay } from '../components/MailOnItsWay'
import { Btn, Input } from '../components/ui'
import { supabase } from '../lib/supabase'
import { authRedirectUrl } from '../lib/authRedirect'
import { confirmErrorMessage, confirmLandingPath, readConfirmParams } from '../lib/authConfirm'
import { emailFormatProblem, mailRequestError } from '../lib/loginSubmit'
import { noteMailFailure } from '../lib/mailFailure'

type State =
  | { kind: 'verifying' }
  | { kind: 'failed'; message: string }
  | { kind: 'resent'; email: string }

export function AuthConfirmPage() {
  const { search } = useLocation()
  const navigate = useNavigate()
  const [state, setState] = useState<State>({ kind: 'verifying' })
  const [email, setEmail] = useState('')
  const [sending, setSending] = useState(false)
  const [resendError, setResendError] = useState<string | null>(null)
  const ran = useRef(false)
  // Where the sign-up was headed (an invite, a deep link). A failed link keeps it: the new email and
  // both ways to sign in lead there too, not to setup.
  const params = useMemo(() => readConfirmParams(search), [search])
  const landing = confirmLandingPath(params.redirectTo, window.location.origin, import.meta.env.BASE_URL)
  const loginTo = landing === '/onboarding' ? '/login' : `/login?next=${encodeURIComponent(landing)}`

  useEffect(() => {
    // A token hash works once: never verify twice (StrictMode, re-render).
    if (ran.current) return
    ran.current = true
    const { tokenHash, type } = params
    void (async () => {
      // Only Supabase decides: a missing or bad token fails verification and
      // falls through to the session check, never a branch on the URL.
      const { error } = await supabase.auth.verifyOtp({ token_hash: tokenHash ?? '', type })
      if (!error) return navigate(landing, { replace: true })
      // Opened twice (email scanners pre-open links): already signed in is fine.
      const { data } = await supabase.auth.getSession()
      if (data.session) return navigate(landing, { replace: true })
      setState({ kind: 'failed', message: confirmErrorMessage(error.message) })
    })()
  }, [params, landing, navigate])

  const resend = async (e: FormEvent) => {
    e.preventDefault()
    const problem = emailFormatProblem(email)
    if (problem || !email.trim()) return setResendError(problem ?? 'Enter the email you signed up with.')
    setSending(true)
    setResendError(null)
    const { error } = await supabase.auth.resend({
      type: 'signup',
      email: email.trim(),
      options: { emailRedirectTo: authRedirectUrl(landing) },
    })
    setSending(false)
    noteMailFailure('confirmation', error)
    const failed = mailRequestError(error?.message)
    if (failed) return setResendError(failed)
    setState({ kind: 'resent', email: email.trim() })
  }

  if (state.kind === 'verifying') return <EntryWaiting text="Confirming your email…" />

  if (state.kind === 'resent') {
    return (
      <EntryPage
        announce="status"
        title="Check your inbox"
        lead={<MailOnItsWay email={state.email} link="a new link" />}
        actions={<Btn kind="open" to={loginTo} variant="ghost">Already confirmed? Sign in</Btn>}
      />
    )
  }

  return (
    <EntryPage announce="alert" title="We could not confirm your email" lead={state.message}>
      <Btn kind="open" to={loginTo} variant="primary" className="w-full">Sign in</Btn>
      <form onSubmit={resend} className="space-y-3 border-t border-rule-subtle pt-4">
        <Input
          label="Send a new link to"
          id="resend-email"
          type="email"
          autoComplete="email"
          placeholder="you@example.com"
          value={email}
          onChange={(ev) => setEmail(ev.target.value)}
          error={resendError ?? undefined}
        />
        <Btn kind="send" type="submit" variant="ghost" loading={sending} disabled={sending} className="w-full">Send a new link</Btn>
      </form>
    </EntryPage>
  )
}
