/**
 * FILE: apps/admin/src/pages/LoginPage.tsx
 * PURPOSE: Authentication page with dual UX:
 *   - Cloud mode: clean branded login, no infrastructure details
 *   - Self-hosted mode: connection context, health indicator, diagnostics
 */

import { useState, useEffect, useMemo, type FormEvent } from 'react'
import { useAuth } from '../lib/auth'
import { Navigate, useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { Input, SelectField, Btn, Tooltip, HelpBanner } from '../components/ui'
import { isCloudMode, RESOLVED_SUPABASE_URL } from '../lib/env'
import { nextPathFromLoginState, type LinkProblem } from '../lib/authRedirect'
import { signupLandingPath } from '../lib/firstRun'
import { adoptLinkedAppScope } from '../lib/projectScope'
import {
  classifyAuthError as classifyAuthErrorText,
  emailFormatProblem,
  loginActionFor,
  mailRequestError,
  type LoginFormMode,
  type LoginTrack,
} from '../lib/loginSubmit'
import {
  forgetRememberedLoginEmail,
  readRememberedLoginEmail,
  rememberLoginEmail,
} from '../lib/rememberedLogin'
import { LOGIN_HERO } from '../lib/public-copy-shared'
import { docsUrl, getDocsBase } from '../lib/docsUrl'
import { canUsePasskeys } from '../lib/passkeys'
import { startSsoSignIn } from '../lib/ssoSignIn'
import { useEnabledAuthProviders } from '../lib/authProviders'
import { CHIP_TONE } from '../lib/chipTone'
import {
  SIGNUP_SOURCE_OPTIONS,
  readSignupMetaFromSearch,
  type SignupMeta,
  type SignupSource,
} from '../lib/signupAttribution'
import { Mascot } from '../components/mascot/Mascot'
import { MailOnItsWay } from '../components/MailOnItsWay'
import { TermsNotice } from '../components/TermsNotice'
import { HelpNote } from '../components/ui/HelpNote'
import { loginGuide } from '../lib/fieldGuide'

type HealthStatus = 'checking' | 'ok' | 'error' | 'unknown'
type FormMode = LoginFormMode
type SuccessState = null | 'signup-confirm' | 'reset-sent' | 'magic-sent'

const cloud = isCloudMode()

/** A link from a mail, or a provider's page, brought the person here without signing them in. */
const LINK_PROBLEM_TEXT: Record<LinkProblem, string> = {
  expired: 'The link in that mail has expired or was already used. Sign in here, or send yourself a new link.',
  failed: 'That sign-in did not go through. Try again, or sign in another way.',
}

function getSupabaseHost(): string {
  const url = import.meta.env.VITE_SUPABASE_URL ?? ''
  try { return new URL(url).host } catch { return url || 'not configured' }
}

function classifyAuthError(raw: string): string {
  return classifyAuthErrorText(raw, { cloud })
}

/** Readable without an account, in this tab: the way back is the browser's own. */
const EXPLORE_LINKS = [
  { label: 'See a sample diagnosis', href: docsUrl('/demo/diagnosis') },
  { label: 'Docs', href: docsUrl() },
  { label: 'What is Mushi Mushi?', href: getDocsBase().replace(/\/docs\/?$/, '/') },
] as const

/** A phone's keyboard opened on arrival and scrolled the heading out of view; a mouse user still starts typing at once. */
const startsWithFocus = (): boolean => typeof window !== 'undefined' && window.matchMedia?.('(pointer: fine)').matches === true

export function LoginPage() {
  const [focusFirstField] = useState(startsWithFocus)
  const { session, linkProblem, signIn, signInWithMagicLink, signInAsTester, signInWithGitHub, signInWithGoogle, signInWithPasskey, signUp, resetPassword } = useAuth()
  const location = useLocation()
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const initialRememberedEmail = readRememberedLoginEmail()
  const [rememberedEmail, setRememberedEmail] = useState<string | null>(initialRememberedEmail)
  const [email, setEmail] = useState(initialRememberedEmail ?? '')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const initialTrack: LoginTrack = searchParams.get('as') === 'tester' ? 'tester' : 'console'
  // Bare /signup (linked from docs/pricing.mdx) lands directly on the signup
  // form instead of the default password/magic-link tabs.
  const isSignupRoute = location.pathname === '/signup'
  const initialMode: FormMode = isSignupRoute ? 'signup' : initialTrack === 'tester' ? 'magic' : 'login'
  const [mode, setMode] = useState<FormMode>(initialMode)
  const [success, setSuccess] = useState<SuccessState>(null)
  const [rememberEmail, setRememberEmail] = useState(!isSignupRoute)
  const [health, setHealth] = useState<HealthStatus>(cloud ? 'ok' : 'checking')
  const [passkeyAvailable, setPasskeyAvailable] = useState(false)
  // Signup attribution — optional self-reported source plus `?src=` / `?ref=`
  // campaign / growth-loop tags carried on the URL. Persisted on the auth
  // user (see lib/signupAttribution.ts) so /growth can split the funnel.
  const [signupSource, setSignupSource] = useState<SignupSource | ''>('')
  const [signupSourceDetail, setSignupSourceDetail] = useState('')
  const urlAttribution = useMemo(() => readSignupMetaFromSearch(searchParams), [searchParams])
  const buildSignupMeta = (): SignupMeta => ({
    ...urlAttribution,
    ...(signupSource ? { signup_source: signupSource } : {}),
    ...(signupSource === 'other' && signupSourceDetail.trim()
      ? { signup_source_detail: signupSourceDetail.trim() }
      : {}),
  })
  // Only offer providers the backend has actually enabled. Prevents the raw
  // GoTrue "provider is not enabled" JSON page (supabase-js hard-redirects to
  // /authorize before any client-side error can fire). See authProviders.ts.
  const { providers: authProviders, loading: authProvidersLoading } = useEnabledAuthProviders()
  // Detect ?as=tester URL param (linked from marketplace "Join to test" CTA)
  const [track] = useState<LoginTrack>(initialTrack)

  const supabaseHost = getSupabaseHost()
  // Fresh signups land on the wizard (first action = send a test report);
  // returning users go to Home (/dashboard), as `/` does. An explicit
  // `?next=` / router state still wins for both.
  const defaultNextPath = track === 'tester' ? '/tester' : mode === 'signup' ? '/onboarding' : '/dashboard'
  const requestedNextPath = nextPathFromLoginState(location.state, searchParams.get('next'), defaultNextPath)
  // A sign-up confirms its email and returns here: a generic landing (Bugs,
  // Home) becomes setup, an invite or deep link is kept (lib/firstRun.ts).
  const nextPath = mode === 'signup' && track !== 'tester' ? signupLandingPath(requestedNextPath) : requestedNextPath

  useEffect(() => {
    if (cloud) return

    const supabaseUrl = RESOLVED_SUPABASE_URL
    if (!supabaseUrl) { setHealth('unknown'); return }

    const controller = new AbortController()
    const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY ?? ''
    fetch(`${supabaseUrl}/auth/v1/health`, {
      signal: controller.signal,
      headers: anonKey ? { apikey: anonKey } : {},
    })
      .then((res) => setHealth(res.ok || res.status === 401 ? 'ok' : 'error'))
      .catch(() => setHealth('error'))
    return () => controller.abort()
  }, [])

  useEffect(() => {
    setPasskeyAvailable(canUsePasskeys())
  }, [])

  if (session) {
    // A deep link that waited for sign-in (`next=/reports?project=<id>`) names
    // one app: open that app, not the stored All apps choice.
    adoptLinkedAppScope(new URL(nextPath, 'https://console.invalid').search)
    return <Navigate to={nextPath} replace />
  }

  const switchMode = (next: FormMode) => {
    setMode(next)
    // The address follows the form, so a sign-up link can be shared and a
    // reload keeps the form the person was on. The query (next, src) stays.
    const path = next === 'signup' ? '/signup' : '/login'
    if (location.pathname !== path) {
      navigate({ pathname: path, search: location.search }, { replace: true, state: location.state })
    }
    setError('')
    setSuccess(null)
    if (next === 'signup') setRememberEmail(false)
    if (next === 'login') setRememberEmail(true)
  }

  const clearRememberedEmail = () => {
    forgetRememberedLoginEmail()
    setRememberedEmail(null)
    setEmail('')
    setRememberEmail(false)
    setPassword('')
  }

  const persistEmailChoice = () => {
    if (rememberEmail) {
      const remembered = rememberLoginEmail(email)
      setRememberedEmail(remembered)
    } else {
      forgetRememberedLoginEmail()
      setRememberedEmail(null)
    }
  }

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault()
    setError('')
    setSuccess(null)
    const emailProblem = emailFormatProblem(email)
    if (emailProblem) {
      setError(emailProblem)
      return
    }
    setLoading(true)

    try {
      const action = loginActionFor(mode, track)
      if (action === 'reset') {
        const result = await resetPassword(email)
        const failed = mailRequestError(result.error)
        if (failed) {
          setError(failed)
        } else {
          persistEmailChoice()
          setSuccess('reset-sent')
        }
      } else if (action === 'email-link' || action === 'tester-email-link') {
        // The link returns to `nextPath` (an invite, a deep link, /tester…).
        // Only the tester link may create an account; see authRequestOptions.
        const result =
          action === 'tester-email-link'
            ? await signInAsTester(email, { next: nextPath })
            : await signInWithMagicLink(email, { next: nextPath })
        // The tester link goes to every address; the console link only to an account's.
        const failed = action === 'email-link' ? mailRequestError(result.error) : result.error && classifyAuthError(result.error)
        if (failed) {
          setError(failed)
        } else {
          persistEmailChoice()
          setSuccess('magic-sent')
        }
      } else if (action === 'signup' || action === 'tester-signup') {
        const result = await signUp(email, password, buildSignupMeta(), {
          next: nextPath,
          ...(action === 'tester-signup' ? { intent: 'tester' as const } : {}),
        })
        if (result.error) {
          setError(classifyAuthError(result.error))
        } else if (result.needsConfirmation) {
          persistEmailChoice()
          setSuccess('signup-confirm')
        }
      } else {
        const result = await signIn(email, password)
        if (result.error) {
          setError(classifyAuthError(result.error))
        } else {
          persistEmailChoice()
        }
      }
    } catch {
      setError(
        cloud
          ? 'Cannot reach the server. Please try again later.'
          : 'Cannot reach the authentication server. Is your Supabase URL correct?',
      )
    }
    setLoading(false)
  }

  const handlePasskeySignIn = async () => {
    setError('')
    setSuccess(null)
    setLoading(true)
    const result = await signInWithPasskey()
    if (result.error) setError(classifyAuthError(result.error))
    setLoading(false)
  }

  // Single sign-on (ADR 0093): the email's domain picks the team's provider.
  const handleSsoSignIn = async () => {
    setError('')
    setSuccess(null)
    setLoading(true)
    const result = await startSsoSignIn(email, nextPath)
    if (result.error) {
      setError(result.error)
      setLoading(false)
    }
  }

  // GitHub is the emphasised sign-up button only where Google is not offered.
  const githubLeads = mode === 'signup' && !authProviders.google

  const healthDot = {
    checking: 'bg-fg-faint animate-pulse',
    ok: 'bg-ok',
    error: 'bg-danger',
    unknown: 'bg-warn',
  }[health]

  const healthLabel = {
    checking: 'Checking connection…',
    ok: 'Connected',
    error: 'Cannot reach server',
    unknown: 'Not configured',
  }[health]

  return (
    // "safe": on a phone the form is taller than the screen, and plain centring puts its top where no scroll reaches.
    <div className="min-h-full flex items-center-safe justify-center overflow-y-auto bg-surface-root p-4">
      <div className="w-full max-w-sm">
        <div className="text-center mb-6">
          {/* The product's name as it is written everywhere else, and no
              "admin console" under it: a founder signing up is not an admin of
              anything yet (re-audit 2026-11-11). */}
          <h1 className="text-xl font-bold">
            <span className="text-brand">Mushi</span> Mushi
          </h1>
          <p className="text-xs text-fg-muted mt-3 leading-relaxed max-w-xs mx-auto">
            {cloud ? LOGIN_HERO.cloudTagline : LOGIN_HERO.selfHostTagline}
          </p>
          {cloud && mode === 'signup' && track !== 'tester' && !success && (
            <p className="text-xs text-fg-secondary mt-2 leading-relaxed max-w-xs mx-auto" data-testid="signup-next">
              {LOGIN_HERO.signupNext}
            </p>
          )}
          {track === 'tester' && (mode === 'signup' || mode === 'magic') && !success && (
            <HelpNote className="mt-2 mx-auto" data-testid="tester-region">
              New testers: Bounties is not open to people who live in the EU or EEA for now, because of new EU rules on
              platform work.
            </HelpNote>
          )}
        </div>

        {/* The field guide greets a first visit and says what this form does.
            Gone once a success message replaces the form. */}
        {!success && <Mascot {...loginGuide(mode, track)} size="md" className="mb-5" data-testid="login-guide" />}

        {/* Success: signup confirmation */}
        {success === 'signup-confirm' && (
          <div className="bg-surface border border-edge rounded-md p-5 space-y-3">
            <div className="flex items-center justify-center">
              <span className={`inline-flex items-center justify-center w-10 h-10 rounded-full ${CHIP_TONE.ok}`}>
                <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" />
                </svg>
              </span>
            </div>
            <h2 className="text-sm font-semibold text-center">Check your email</h2>
            <HelpNote>
              We sent a confirmation link to <strong className="text-fg">{email}</strong>.
              Open the link in it to confirm your address. You are signed in then, and go straight on.
            </HelpNote>
            <p className="text-xs text-fg-faint text-center">
              Didn't receive it? Check your spam folder or{' '}
              <Btn kind="open"
                type="button"
                variant="linkAccent"
                size="sm"
                onClick={() => { switchMode('signup'); setEmail(email) }}
                className="text-2xs"
              >
                try again
              </Btn>.
            </p>
            <div className="pt-1">
              <Btn kind="open"
                type="button"
                onClick={() => switchMode('login')}
                className="w-full justify-center"
              >
                Back to sign in
              </Btn>
            </div>
          </div>
        )}

        {/* Success: password reset email sent */}
        {success === 'reset-sent' && (
          <div className="bg-surface border border-edge rounded-md p-5 space-y-3">
            <div className="flex items-center justify-center">
              <span className={`inline-flex items-center justify-center w-10 h-10 rounded-full ${CHIP_TONE.ok}`}>
                <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" />
                </svg>
              </span>
            </div>
            <h2 className="text-sm font-semibold text-center">Check your inbox</h2>
            <div className="space-y-2 text-center">
              <MailOnItsWay email={email} link="a reset link" />
            </div>
            <div className="pt-1">
              <Btn kind="open"
                type="button"
                onClick={() => switchMode('login')}
                className="w-full justify-center"
              >
                Back to sign in
              </Btn>
            </div>
          </div>
        )}

        {success === 'magic-sent' && (
          <div className="overflow-hidden bg-surface border border-brand/30 rounded-md p-5 space-y-4 shadow-raised">
            <div className="relative flex items-center justify-center">
              <span className="absolute h-16 w-16 rounded-full bg-brand/15 blur-xl" aria-hidden="true" />
              <span className={`relative inline-flex h-11 w-11 items-center justify-center rounded-full ${CHIP_TONE.brand}`}>
                @
              </span>
            </div>
            <div className="space-y-1 text-center">
              <h2 className="text-sm font-semibold">Check your inbox</h2>
              {track === 'tester' ? (
                <HelpNote>
                  We sent a sign-in link to <strong className="text-fg">{email}</strong>. Open the link in
                  it: you are signed in then, on the page you came for.
                </HelpNote>
              ) : (
                <MailOnItsWay email={email} link="a sign-in link" hint="No mail after a minute? Check the address, or create an account." />
              )}
            </div>
            <div className="rounded-sm border border-edge-subtle bg-surface-raised/50 px-3 py-2">
              <HelpNote>
                Tip: if the link opens a new tab, every other signed-out tab will sync automatically once the session is
                active.
              </HelpNote>
            </div>
            <div className="flex flex-wrap gap-2">
              <Btn kind="open"
                type="button"
                variant="ghost"
                onClick={() => {
                  setSuccess(null)
                  setMode('magic')
                }}
                className="flex-1 justify-center"
              >
                Send again
              </Btn>
              {track !== 'tester' && (
                <Btn kind="open" type="button" variant="ghost" onClick={() => switchMode('signup')} className="flex-1 justify-center">
                  Create an account
                </Btn>
              )}
              <Btn kind="open" type="button" onClick={() => switchMode('login')} className="flex-1 justify-center">
                Use password
              </Btn>
            </div>
          </div>
        )}

        {!success && linkProblem && (
          <div role="alert" className="mb-3 space-y-2 rounded-md border border-warn/30 bg-warn-muted/10 px-3 py-2">
            <p className="text-xs text-fg">{LINK_PROBLEM_TEXT[linkProblem]}</p>
            {linkProblem === 'expired' && mode === 'login' && (
              <Btn kind="open" type="button" variant="ghost" size="sm" onClick={() => switchMode('magic')}>
                Get a new link
              </Btn>
            )}
          </div>
        )}

        {/* Main form (login / signup / forgot) */}
        {!success && (
          <form onSubmit={handleSubmit} className="space-y-3 bg-surface border border-edge rounded-md p-5">
            {!cloud && (
              <div className="flex items-center justify-between pb-2 border-b border-edge-subtle">
                <Tooltip content={`Supabase: ${supabaseHost}`} side="bottom">
                  <span className="text-2xs text-fg-faint truncate max-w-48 cursor-default">
                    {supabaseHost}
                  </span>
                </Tooltip>
                <Tooltip content={healthLabel} side="bottom">
                  <span className="flex items-center gap-1.5 text-2xs text-fg-faint cursor-default">
                    <span className={`inline-block w-1.5 h-1.5 rounded-full ${healthDot}`} />
                    {healthLabel}
                  </span>
                </Tooltip>
              </div>
            )}

            {mode === 'login' || mode === 'magic' ? (
              <div className="grid grid-cols-2 rounded-md border border-edge-subtle bg-surface-root/40 p-1">
                <Btn
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => switchMode('login')}
                  className={`rounded-sm !border-transparent px-2 py-1.5 text-2xs font-medium shadow-none motion-safe:transition-opacity ${mode === 'login' ? 'bg-surface-raised text-fg shadow-card' : 'text-fg-faint hover:text-fg-muted'}`}
                >
                  Password
                </Btn>
                <Btn
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => switchMode('magic')}
                  className={`rounded-sm !border-transparent px-2 py-1.5 text-2xs font-medium shadow-none motion-safe:transition-opacity ${mode === 'magic' ? 'bg-surface-raised text-fg shadow-card' : 'text-fg-faint hover:text-fg-muted'}`}
                >
                  Email link
                </Btn>
              </div>
            ) : null}

            {/* Above every way to create an account, so it is read first. */}
            {cloud && mode === 'signup' && <TermsNotice mode="signup" />}

            {/* OAuth sign-in — only render providers the backend has enabled
                (fetched from GoTrue /settings). While that resolves we withhold
                the buttons so we never flash a provider we're about to hide.
                Google first when both show: a no-code founder has a Google
                account and may have no GitHub one (re-audit 2026-11-11).
                GitHub stays, second. Email/password sits under the "or"
                divider. */}
            {(mode === 'login' || mode === 'signup') &&
              !authProvidersLoading &&
              (authProviders.github || authProviders.google) && (
              <div className="space-y-2">
                {authProviders.google && (
                  <Btn
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={loading}
                    onClick={() => void signInWithGoogle(buildSignupMeta(), { next: nextPath })}
                    className="w-full justify-center gap-2 rounded-md bg-surface px-3 py-2.5 text-xs font-medium text-fg hover:bg-surface-raised"
                  >
                    {/* mushi-mushi-allowlist: Google "G" logo official brand colors (#4285F4/#34A853/#FBBC05/#EA4335) — mandated by Google branding guidelines, cannot be tokenized */}
                    <svg className="h-4 w-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                      <path d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" fill="#4285F4"/>
                      <path d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" fill="#34A853"/>
                      <path d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l3.66-2.84z" fill="#FBBC05"/>
                      <path d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" fill="#EA4335"/>
                    </svg>
                    Continue with Google
                  </Btn>
                )}
                {authProviders.github && (
                  <Btn
                    type="button"
                    variant={githubLeads ? 'primary' : 'ghost'}
                    size="sm"
                    disabled={loading}
                    onClick={() => void signInWithGitHub(buildSignupMeta(), { next: nextPath })}
                    className={
                      githubLeads
                        ? 'w-full justify-center gap-2 rounded-md px-3 py-2.5 text-xs font-semibold'
                        : 'w-full justify-center gap-2 rounded-md bg-surface px-3 py-2.5 text-xs font-medium text-fg hover:bg-surface-raised'
                    }
                  >
                    <svg className="h-4 w-4 shrink-0" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                      <path d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61-.546-1.387-1.333-1.756-1.333-1.756-1.089-.745.083-.729.083-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12" />
                    </svg>
                    Continue with GitHub
                  </Btn>
                )}
                {cloud && mode === 'login' && <TermsNotice mode="login" />}
                <div className="relative flex items-center gap-2">
                  <div className="h-px flex-1 bg-edge-subtle" />
                  <span className="text-2xs text-fg-faint">or</span>
                  <div className="h-px flex-1 bg-edge-subtle" />
                </div>
              </div>
            )}

            {mode === 'login' && !authProvidersLoading && authProviders.passkeys && (
              <Btn
                type="button"
                variant="ghost"
                size="sm"
                onClick={handlePasskeySignIn}
                disabled={loading || !passkeyAvailable}
                // mushi-mushi-allowlist: Btn ghost supplies the border width
                className="group w-full justify-between rounded-md border-brand/30 bg-brand/10 px-3 py-2.5 text-left text-xs text-fg hover:border-brand/60 hover:bg-brand/15"
              >
                <span>
                  <span className="block font-semibold">Continue with passkey</span>
                  <span className="block text-2xs text-fg-muted">
                    {passkeyAvailable ? 'Touch ID, Windows Hello, or security key' : 'Use email link or password on this browser'}
                  </span>
                </span>
                <span className="text-brand motion-safe:transition-transform group-hover:translate-x-0.5" aria-hidden="true">
                  -&gt;
                </span>
              </Btn>
            )}

            <p className="text-xs text-fg-muted text-center">
              {mode === 'forgot'
                ? 'Enter your email to receive a password reset link'
                : mode === 'magic'
                  ? 'Email yourself a secure one-click sign-in link'
                : mode === 'signup'
                  ? 'Create your account'
                  : cloud
                    ? 'Sign in to your account'
                    : 'Sign in with your Supabase project account'}
            </p>

            {mode === 'login' && rememberedEmail && (
              <div className="rounded-sm border border-edge-subtle bg-surface-raised/40 px-3 py-2">
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-xs text-fg-secondary font-semibold">Last used email</p>
                    <p className="truncate text-xs font-medium text-fg-secondary">{rememberedEmail}</p>
                  </div>
                  <Btn kind="quiet"
                    type="button"
                    variant="link"
                    size="sm"
                    onClick={clearRememberedEmail}
                    className="shrink-0 text-2xs"
                  >
                    Not you?
                  </Btn>
                </div>
              </div>
            )}

            <Input
              label="Email"
              id="email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
              placeholder="you@example.com"
              autoComplete="email"
              validate={(value) => {
                const message = emailFormatProblem(value)
                return message ? { message } : null
              }}
              autoFocus={!rememberedEmail && focusFirstField}
            />

            {mode !== 'forgot' && mode !== 'magic' && (
              <Input
                label="Password"
                id="password"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                minLength={6}
                placeholder={mode === 'signup' ? 'At least 6 characters' : 'Your password'}
                autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
                autoFocus={mode === 'login' && Boolean(rememberedEmail) && focusFirstField}
              />
            )}

            {mode === 'signup' && (
              <>
                <SelectField
                  label="How did you hear about us? (optional)"
                  id="signup-source"
                  name="signup_source"
                  value={signupSource}
                  onChange={(e) => setSignupSource(e.target.value as SignupSource | '')}
                  autoComplete="off"
                >
                  <option value="">Skip this</option>
                  {SIGNUP_SOURCE_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </SelectField>
                {signupSource === 'other' && (
                  <Input
                    label="Where was that?"
                    id="signup-source-detail"
                    type="text"
                    value={signupSourceDetail}
                    onChange={(e) => setSignupSourceDetail(e.target.value)}
                    maxLength={120}
                    placeholder="A newsletter, a talk, a Discord…"
                    autoComplete="off"
                  />
                )}
              </>
            )}

            {mode !== 'signup' && (
              <label className="inline-flex items-center gap-2 text-2xs text-fg-muted">
                <input
                  type="checkbox"
                  checked={rememberEmail}
                  onChange={(e) => setRememberEmail(e.target.checked)}
                  className="h-3.5 w-3.5 rounded-sm border-edge bg-surface-raised accent-brand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
                />
                Remember this email on this device
              </label>
            )}

            {error && (
              <div className="rounded-sm border border-danger/30 bg-danger-muted/10 px-3 py-2">
                <p className="text-xs text-danger">{error}</p>
              </div>
            )}

            {!cloud && health === 'error' && !error && (
              <HelpBanner tone="warn">
                <p className="text-xs text-warn">
                  Cannot connect to <code className="text-2xs bg-surface-raised px-1 rounded">{supabaseHost}</code>.
                  Verify your <code className="text-2xs bg-surface-raised px-1 rounded">VITE_SUPABASE_URL</code> and
                  make sure the Supabase project is running.
                </p>
              </HelpBanner>
            )}

            <Btn kind="save" glyph="key" variant={githubLeads ? 'ghost' : 'primary'} type="submit" disabled={loading} className="w-full justify-center">
              {loading
                ? 'Please wait...'
                : mode === 'forgot'
                  ? 'Send reset link'
                  : mode === 'magic'
                    ? 'Send sign-in link'
                  : mode === 'signup'
                    ? 'Create account'
                    : 'Sign in'}
            </Btn>

            {/* Secondary ways in are links under the one solid button (ADR 0099), not two more boxes. */}
            {mode === 'login' && (
              <div className="flex flex-wrap items-center justify-center gap-x-4">
                <Btn kind="open"
                  type="button"
                  variant="link"
                  size="sm"
                  onClick={() => switchMode('forgot')}
                  className="text-xs"
                >
                  Forgot your password?
                </Btn>
                {track !== 'tester' && (
                  <Btn kind="save" glyph="key"
                    type="button"
                    variant="link"
                    size="sm"
                    onClick={() => void handleSsoSignIn()}
                    disabled={loading}
                    className="text-xs"
                    data-testid="login-sso"
                  >
                    Sign in with SSO
                  </Btn>
                )}
              </div>
            )}

            <p className="text-center text-xs text-fg-faint">
              {mode === 'forgot' ? (
                <>
                  Remember your password?{' '}
                  <Btn kind="open" type="button" variant="linkAccent" size="sm" onClick={() => switchMode('login')} className="text-2xs">
                    Sign in
                  </Btn>
                </>
              ) : mode === 'magic' ? (
                <>
                  Prefer a password?{' '}
                  <Btn kind="open" type="button" variant="linkAccent" size="sm" onClick={() => switchMode('login')} className="text-2xs">
                    Use password
                  </Btn>
                </>
              ) : mode === 'login' ? (
                <>
                  Don't have an account?{' '}
                  <Btn kind="open" type="button" variant="linkAccent" size="sm" onClick={() => switchMode('signup')} className="text-2xs">
                    Sign up
                  </Btn>
                </>
              ) : (
                <>
                  Already have an account?{' '}
                  <Btn kind="open" type="button" variant="linkAccent" size="sm" onClick={() => switchMode('login')} className="text-2xs">
                    Sign in
                  </Btn>
                </>
              )}
            </p>

            {mode === 'signup' && (
              <p className="text-center text-xs text-fg-faint">
                {cloud
                  ? LOGIN_HERO.signupReassurance
                  : (
                    <>
                      This creates an account on your Supabase project.
                      You can also create users from the{' '}
                      <a
                        href="https://supabase.com/dashboard"
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-accent-foreground hover:text-accent underline"
                      >
                        Supabase dashboard
                      </a>.
                    </>
                  )}
              </p>
            )}
          </form>
        )}

        {/* Someone who followed a shared link lands here knowing nothing: let them look before signing up. */}
        {cloud && !success && (
          <nav aria-label="About Mushi Mushi" className="mt-6 flex flex-wrap items-center justify-center gap-x-4 border-t border-rule-subtle pt-2" data-testid="login-explore">
            {EXPLORE_LINKS.map((l) => (
              <a key={l.href} href={l.href} className="inline-flex min-h-10 items-center text-xs text-link hover:underline">
                {l.label}
              </a>
            ))}
          </nav>
        )}
      </div>
    </div>
  )
}
