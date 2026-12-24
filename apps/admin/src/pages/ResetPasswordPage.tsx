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
import { Link, Navigate } from 'react-router-dom'
import { Input, Btn, Card, PageHelpBanner, Loading } from '../components/ui'
import { ContainedBlock, InlineProof, SignalChip } from '../components/report-detail/ReportSurface'
import { detectRecoveryFromUrl, readLinkProblem, type LinkProblem } from '../lib/authRedirect'
import { emailFormatProblem } from '../lib/loginSubmit'
import { readRememberedLoginEmail } from '../lib/rememberedLogin'
import { hardNavigate } from '../lib/appPath'
import { CHIP_TONE } from '../lib/chipTone'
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

/** The request never got an answer. Every other refusal can depend on the account, so it is not told. */
const NO_ANSWER = /fetch|network|load failed/i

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
    if (result.error && NO_ANSWER.test(result.error)) {
      setError('Cannot reach the server. Check your connection and try again.')
    } else {
      setAskedFor(address)
    }
  }

  return (
    <div className="min-h-screen flex items-center justify-center bg-surface-root p-4">
      <div className="w-full max-w-sm space-y-4">
        <p className="text-center text-lg font-semibold text-fg">Mushi Mushi</p>
        <Card className="p-5 space-y-4">
          {askedFor ? (
            <div role="status" className="space-y-2">
              <p className="text-sm text-fg">
                If an account uses <strong>{askedFor}</strong>, look in its inbox for a new reset link.
              </p>
              <p className="text-xs text-fg-muted">Nothing there after a few minutes? Look in spam, then ask again.</p>
            </div>
          ) : (
            <>
              <div role="alert" className="space-y-1">
                <h1 className="text-sm font-semibold text-fg">{LINK_PROBLEM_TEXT[problem]}</h1>
                <p className="text-xs text-fg-muted">Your password has not changed. Send yourself a new link to set it.</p>
              </div>
              <form onSubmit={send} className="space-y-3">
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
                <Btn kind="send" type="submit" variant="primary" loading={sending} disabled={sending} className="w-full justify-center">
                  Send a new link
                </Btn>
              </form>
            </>
          )}
          <Link to="/login" className="inline-block text-xs underline underline-offset-2">Back to sign in</Link>
        </Card>
      </div>
    </div>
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
    return (
      <div className="min-h-screen flex items-center justify-center bg-surface-root p-4">
        <Loading text="Verifying reset link…" />
      </div>
    )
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

  return (
    <div className="min-h-screen flex items-center justify-center bg-surface-root p-4">
      <div className="w-full max-w-sm">
        <div className="text-center mb-6">
          <h1 className="text-xl font-bold">
            <span className="text-brand">mushi</span>mushi
          </h1>
          <SignalChip tone="neutral" className="mt-1.5">admin console</SignalChip>
        </div>

        {!done && (
          <div className="mb-3">
            <PageHelpBanner
              title="About this page"
              whatIsIt="Set a new password for your admin account. You're seeing this because you opened the password recovery link from your email."
              useCases={[
                'Choose a strong password (minimum 6 characters)',
                'Confirm the password to catch typos before submitting',
              ]}
              howToUse="Once you submit, you'll be signed in automatically and taken to the dashboard. The recovery link can only be used once."
            />
          </div>
        )}

        {done ? (
          <div className="bg-surface border border-edge rounded-md p-5 space-y-3">
            <div className="flex items-center justify-center">
              <span className={`inline-flex items-center justify-center w-10 h-10 rounded-full ${CHIP_TONE.ok}`}>
                <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" />
                </svg>
              </span>
            </div>
            <h2 className="text-sm font-semibold text-center">Password updated</h2>
            <ContainedBlock tone="muted">
              <InlineProof className="border-0 bg-transparent px-0 py-0 text-xs text-center">
                Your password has been changed successfully. You're now signed in.
              </InlineProof>
            </ContainedBlock>
            <div className="pt-1">
              <Btn kind="open"
                type="button"
                onClick={() => hardNavigate('/dashboard', { replace: true })}
                className="w-full justify-center"
              >
                Go to Dashboard
              </Btn>
            </div>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-3 bg-surface border border-edge rounded-md p-5">
            <h2 className="text-sm font-semibold text-center">Set a new password</h2>
            <ContainedBlock tone="muted" className="mb-1">
              <InlineProof className="border-0 bg-transparent px-0 py-0 text-xs text-center">
                Choose a new password for your account.
              </InlineProof>
            </ContainedBlock>

            {stepOwed ? (
              <div className="space-y-1" data-testid="reset-second-step">
                <p className="text-xs text-fg-secondary">Your account has two-step sign-in, so confirm it's you first.</p>
                <TwoStepCodePrompt
                  factorId={secondStep.appIds}
                  onDone={() => {
                    setError('')
                    secondStep.again()
                  }}
                />
              </div>
            ) : null}

            <Input
              label="New password"
              id="new-password"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
              minLength={6}
              placeholder="••••••••"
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
              placeholder="••••••••"
              autoComplete="new-password"
            />

            {error && (
              <ContainedBlock tone="warn">
                <p className="text-xs text-danger">{error}</p>
              </ContainedBlock>
            )}

            <Btn kind="save" type="submit" disabled={loading || stepOwed} className="w-full justify-center">
              {loading ? 'Updating...' : 'Update password'}
            </Btn>
          </form>
        )}
      </div>
    </div>
  )
}
