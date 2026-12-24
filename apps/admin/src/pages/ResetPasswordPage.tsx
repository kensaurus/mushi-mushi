/**
 * FILE: apps/admin/src/pages/ResetPasswordPage.tsx
 * PURPOSE: Password reset form shown after clicking the recovery link in email.
 *          Displayed when Supabase fires a PASSWORD_RECOVERY auth event.
 *          A recovery link signs in one-step, and Supabase Auth takes a new
 *          password from such a session only after the second step when the
 *          account has an authenticator app (ADR 0093). So the page asks for
 *          the code first; a code from any of the person's apps is accepted.
 *          A link that no longer works says so here and offers a new one.
 */

import { useEffect, useState, type FormEvent } from 'react'
import { useAuth } from '../lib/auth'
import { Navigate } from 'react-router-dom'
import { EntryPage, EntryWaiting } from '../components/entry/EntryPage'
import { MailOnItsWay } from '../components/MailOnItsWay'
import { Input, Btn, Callout } from '../components/ui'
import { detectRecoveryFromUrl, readLinkProblem, type LinkProblem } from '../lib/authRedirect'
import { emailFormatProblem, mailRequestError } from '../lib/loginSubmit'
import { readRememberedLoginEmail } from '../lib/rememberedLogin'
import { hardNavigate } from '../lib/appPath'
import { readTwoStepStatus } from '../lib/mfa'
import { TwoStepCodePrompt } from '../components/security/TwoStepSetup'

/** Supabase Auth's refusal of a new password from a one-step session of an account with a factor. */
const NEEDS_SECOND_STEP = /insufficient_aal|AAL2 session is required/i

/**
 * The authenticator apps to ask a code from before the password can change: none when the session is
 * two-step already, the account has no app, or the read fails (then Supabase Auth decides, and its
 * refusal asks again). `again` reads once more.
 */
function useResetSecondStep(signedIn: boolean): { appIds: string[]; again: () => void } {
  const [appIds, setAppIds] = useState<string[]>([])
  const [round, setRound] = useState(0)
  useEffect(() => {
    if (!signedIn) return
    let cancelled = false
    void readTwoStepStatus().then(
      (s) => !cancelled && setAppIds(s.sessionIsTwoStep ? [] : s.factorIds),
      () => !cancelled && setAppIds([]),
    )
    return () => {
      cancelled = true
    }
  }, [signedIn, round])
  return { appIds, again: () => setRound((n) => n + 1) }
}

const LINK_PROBLEM_TEXT: Record<LinkProblem, string> = {
  expired: 'This reset link has expired or was already used.',
  failed: 'This reset link did not work.',
}

/** A reset link that no longer works: why, and a new one. Whether an account exists stays unsaid. */
function ResetLinkProblem({ problem }: { problem: LinkProblem }) {
  const { resetPassword } = useAuth()
  const [email, setEmail] = useState(() => readRememberedLoginEmail() ?? '')
  const [error, setError] = useState('')
  const [sending, setSending] = useState(false)
  const [askedFor, setAskedFor] = useState<string | null>(null)

  const send = async (e: FormEvent) => {
    e.preventDefault()
    const address = email.trim()
    const wrong = address ? emailFormatProblem(address) : 'Enter the email address of your account.'
    setError(wrong ?? '')
    if (wrong) return
    setSending(true)
    const result = await resetPassword(address)
    setSending(false)
    const failed = mailRequestError(result.error)
    if (failed) setError(failed)
    else setAskedFor(address)
  }

  if (askedFor) {
    return (
      <EntryPage
        announce="status"
        title="Check your inbox"
        lead={<MailOnItsWay email={askedFor} link="a new reset link" />}
        actions={<Btn kind="open" to="/login" variant="ghost">Back to sign in</Btn>}
      />
    )
  }

  return (
    <EntryPage announce="alert" title={LINK_PROBLEM_TEXT[problem]} lead="Send yourself a new link to set your password.">
      <form onSubmit={send} className="space-y-4">
        <Input
          label="Email"
          id="reset-email"
          type="email"
          autoComplete="email"
          placeholder="you@example.com"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          error={error || undefined}
        />
        <Btn kind="send" type="submit" variant="primary" loading={sending} disabled={sending} className="w-full">
          Send a new link
        </Btn>
      </form>
      <Btn kind="open" to="/login" variant="link" size="sm" className="self-start">Back to sign in</Btn>
    </EntryPage>
  )
}

export function ResetPasswordPage() {
  const { isPasswordRecovery, updatePassword, session, loading: authLoading } = useAuth()
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [done, setDone] = useState(false)
  // Snapshot the URL on first render. supabase-js will strip the recovery
  // hash/query within a tick of mounting, so checking on every render is too
  // late. With this snapshot we keep the form mounted even if the auth
  // provider's PASSWORD_RECOVERY event arrives a beat after first render.
  const [recoveryFromUrl] = useState(detectRecoveryFromUrl)
  const [linkProblem] = useState(readLinkProblem)
  const secondStep = useResetSecondStep(Boolean(session))
  const stepOwed = secondStep.appIds.length > 0

  if (linkProblem && !isPasswordRecovery) return <ResetLinkProblem problem={linkProblem} />

  // Auth state isn't ready yet — show a spinner instead of bouncing to /login.
  // The previous code redirected during this tick, which destroyed the URL
  // hash containing the recovery token and broke the entire flow.
  if (authLoading && !done) {
    return <EntryWaiting text="Checking your reset link…" />
  }

  // Only redirect once we're sure: auth has loaded, the URL has no recovery
  // signal, supabase didn't fire PASSWORD_RECOVERY, and the user isn't in the
  // middle of a successful submit. If a session exists, send them home; if
  // not, send them to /login so they can request a new reset link.
  if (!isPasswordRecovery && !recoveryFromUrl && !done) {
    return <Navigate to={session ? '/' : '/login'} replace />
  }

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault()
    setError('')

    if (password !== confirm) {
      setError('Passwords do not match.')
      return
    }
    if (password.length < 6) {
      setError('Password must be at least 6 characters.')
      return
    }

    setLoading(true)
    const result = await updatePassword(password)
    if (result.error && NEEDS_SECOND_STEP.test(result.error)) {
      setError('Enter the code from your authenticator app first, then set the new password.')
      secondStep.again()
    } else if (result.error) {
      setError(result.error)
    } else {
      setDone(true)
    }
    setLoading(false)
  }

  if (done) {
    return (
      <EntryPage
        announce="status"
        title="Password updated"
        lead="Your new password works from now on. You are signed in."
        actions={
          <Btn kind="open" type="button" variant="primary" onClick={() => hardNavigate('/dashboard', { replace: true })}>
            Go to the console
          </Btn>
        }
      />
    )
  }

  return (
    <EntryPage title="Set a new password" lead="Type it twice. You stay signed in afterwards.">
      {/* Its own form, so it stands before the password form and not inside it. */}
      {stepOwed ? (
        <div className="space-y-1 border-b border-rule-subtle pb-4" data-testid="reset-second-step">
          <p className="text-sm text-fg">Your account has two-step sign-in, so confirm it's you first.</p>
          <TwoStepCodePrompt
            factorId={secondStep.appIds}
            onDone={() => {
              setError('')
              secondStep.again()
            }}
          />
        </div>
      ) : null}

      <form onSubmit={handleSubmit} className="space-y-4">
        <Input
          label="New password"
          id="new-password"
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          required
          minLength={6}
          placeholder="At least 6 characters"
          autoComplete="new-password"
          autoFocus={!stepOwed}
        />

        <Input
          label="Confirm password"
          id="confirm-password"
          type="password"
          value={confirm}
          onChange={(e) => setConfirm(e.target.value)}
          required
          minLength={6}
          placeholder="The same again"
          autoComplete="new-password"
        />

        {error && <Callout tone="danger" role="alert"><p className="text-sm text-fg">{error}</p></Callout>}

        <Btn kind="save" type="submit" variant="primary" disabled={loading || stepOwed} className="w-full">
          {loading ? 'Updating...' : 'Update password'}
        </Btn>
      </form>
    </EntryPage>
  )
}
