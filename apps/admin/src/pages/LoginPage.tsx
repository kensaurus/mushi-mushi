/**
 * FILE: apps/admin/src/pages/LoginPage.tsx
 * PURPOSE: Authentication page with dual UX:
 *   - Cloud mode: clean branded login, no infrastructure details
 *   - Self-hosted mode: connection context, health indicator, diagnostics
 */

import { useState, useEffect, useMemo, type FormEvent } from 'react'
import { useAuth } from '../lib/auth'
import { Navigate, useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { Input, SelectField, SegmentedControl, Checkbox, Callout, Btn } from '../components/ui'
import { IconKey } from '../components/icons'
import { EntryPage } from '../components/entry/EntryPage'
import { WhichServer } from '../components/entry/WhichServer'
import { MailOnItsWay } from '../components/MailOnItsWay'
import { noNetwork } from '../lib/connection'
import { isCloudMode, RESOLVED_SUPABASE_URL } from '../lib/env'
import { mayUseOwnServer, readServerChoice } from '../lib/serverChoice'
import { nextPathFromLoginState, type LinkProblem } from '../lib/authRedirect'
import { signupLandingPath } from '../lib/firstRun'
import { adoptLinkedAppScope } from '../lib/projectScope'
import {
  CONFIRMATION_EMAIL_FAILED_SELF_HOSTED,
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
import { usePhone } from '../lib/phone'
import { canUsePasskeys } from '../lib/passkeys'
import { startSsoSignIn } from '../lib/ssoSignIn'
import { useEnabledAuthProviders } from '../lib/authProviders'
import {
  SIGNUP_SOURCE_OPTIONS,
  readSignupMetaFromSearch,
  type SignupMeta,
  type SignupSource,
} from '../lib/signupAttribution'
import { Mascot } from '../components/mascot/Mascot'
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

const FORM_TITLE: Record<FormMode, string> = {
  login: 'Sign in to your account',
  magic: 'Sign in with an email link',
  signup: 'Create your account',
  forgot: 'Reset your password',
}

const SIGN_IN_WAYS: ReadonlyArray<{ id: FormMode; label: string }> = [
  { id: 'login', label: 'Password' },
  { id: 'magic', label: 'Email link' },
]

function getSupabaseHost(): string {
  // The address in use, which a container sets when it starts, not only the one the build was given.
  const url = RESOLVED_SUPABASE_URL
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
  const phone = usePhone()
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
  const { providers: authProviders, loading: authProvidersLoading, known: authProvidersKnown } = useEnabledAuthProviders()
  const signupClosed = !cloud && authProviders.signupClosed
  // Detect ?as=tester URL param (linked from marketplace "Join to test" CTA)
  const [track] = useState<LoginTrack>(initialTrack)

  // Asked when the app on the home screen is opened by itself. A link, a notice or an email used here
  // before says already that this is the right server; the sign-in page has the way back to the question.
  const [asksServer, setAsksServer] = useState(() => {
    if (!mayUseOwnServer() || track === 'tester' || linkProblem || location.pathname !== '/login') return false
    const wanted = nextPathFromLoginState(location.state, searchParams.get('next'), '/').split('?')[0]
    if (wanted !== '/' && wanted !== '/dashboard') return false
    const kept = readServerChoice()
    return kept ? kept !== window.location.origin : !initialRememberedEmail
  })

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
      // Leaving the page aborts the check: that says nothing about the server.
      .catch(() => { if (!controller.signal.aborted) setHealth(noNetwork() ? 'unknown' : 'error') })
    return () => controller.abort()
  }, [])

  useEffect(() => {
    setPasskeyAvailable(canUsePasskeys())
  }, [])

  if (session) {
    // A deep link that waited for sign-in (`next=/reports?project=<id>`) names
    // one app: open that app, not the stored All apps choice.
    const next = new URL(nextPath, 'https://console.invalid')
    adoptLinkedAppScope(next.search, next.pathname)
    return <Navigate to={nextPath} replace />
  }

  if (asksServer) return <WhichServer onOurs={() => setAsksServer(false)} />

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
  const githubLeads = mode === 'signup' && authProviders.github && !authProviders.google

  const offersPasskey = mode === 'login' && authProviders.passkeys
  const offersOtherWays =
    !authProvidersLoading && (((mode === 'login' || mode === 'signup') && (authProviders.google || authProviders.github)) || offersPasskey)

  const healthDot = {
    checking: 'bg-fg-faint motion-safe:animate-pulse',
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

  const backToSignIn = (
    <Btn kind="open" type="button" variant="ghost" onClick={() => switchMode('login')}>
      Back to sign in
    </Btn>
  )
  const sentTo = <strong className="font-semibold text-fg wrap-anywhere">{email}</strong>

  if (success === 'signup-confirm') {
    return (
      <EntryPage
        announce="status"
        title="Check your email"
        lead={<>We sent a confirmation link to {sentTo}. Open the link in it to confirm your address. You are signed in then, and go straight on.</>}
        actions={backToSignIn}
      >
        <p className="text-sm text-fg-secondary">
          Didn't receive it? Check your spam folder or{' '}
          <Btn kind="open" type="button" variant="linkAccent" size="sm" onClick={() => { switchMode('signup'); setEmail(email) }}>
            try again
          </Btn>.
        </p>
      </EntryPage>
    )
  }

  if (success === 'reset-sent') {
    return (
      <EntryPage
        announce="status"
        title="Check your inbox"
        lead={<MailOnItsWay email={email} link="a reset link" />}
        actions={backToSignIn}
      />
    )
  }

  if (success === 'magic-sent') {
    return (
      <EntryPage
        announce="status"
        title="Check your inbox"
        lead={
          track === 'tester' ? (
            <>We sent a sign-in link to {sentTo}. Open the link in it: you are signed in then, on the page you came for.</>
          ) : (
            <MailOnItsWay email={email} link="a sign-in link" hint="No mail after a minute? Check the address, or create an account." />
          )
        }
        actions={
          <>
            <Btn
              kind="send"
              type="button"
              variant="ghost"
              onClick={() => {
                setSuccess(null)
                setMode('magic')
              }}
            >
              Send again
            </Btn>
            {track !== 'tester' && !signupClosed && (
              <Btn kind="open" type="button" variant="ghost" onClick={() => switchMode('signup')}>
                Create an account
              </Btn>
            )}
            <Btn kind="open" type="button" variant="ghost" onClick={() => switchMode('login')}>
              Use password
            </Btn>
          </>
        }
      >
        <p className="text-sm text-fg-secondary">
          If it opens a new tab, this one follows on its own.
        </p>
      </EntryPage>
    )
  }

  if (signupClosed && mode === 'signup') {
    return <EntryPage title="This server takes no new sign-ups" lead="Ask the person who runs it for an account." actions={backToSignIn} data-testid="signup-closed" />
  }

  const guide = loginGuide(mode, track)
  // What a person must know before the form: over the panel, and on a phone under the heading.
  const notices = (
    <>
      {linkProblem && (
        <Callout tone="warn" role="alert">
          <p className="text-sm text-fg">{LINK_PROBLEM_TEXT[linkProblem]}</p>
          {linkProblem === 'expired' && mode === 'login' && (
            <Btn kind="open" type="button" variant="ghost" size="sm" onClick={() => switchMode('magic')} className="mt-2">
              Get a new link
            </Btn>
          )}
        </Callout>
      )}
      {track === 'tester' && (mode === 'signup' || mode === 'magic') && (
        <HelpNote className="sm:px-1" label="Do you live in the EU or EEA?" data-testid="tester-region">
          New testers: Bounties is not open to people who live in the EU or EEA for now, because of new EU rules on
          platform work.
        </HelpNote>
      )}
    </>
  )

  return (
    <EntryPage
      figure={phone && (mode === 'login' || mode === 'signup') ? <Mascot pose={guide.pose} size="sm" className="-my-2" data-testid="login-guide" /> : null}
      tagline={cloud ? LOGIN_HERO.cloudTagline : LOGIN_HERO.selfHostTagline}
      title={FORM_TITLE[mode]}
      lead={
        cloud && mode === 'signup' && track !== 'tester' ? (
          <span data-testid="signup-next">{LOGIN_HERO.signupNext}</span>
        ) : !cloud && mode === 'login' ? (
          authProvidersKnown && !authProviders.google && !authProviders.github
            ? 'Google and GitHub sign-in are not set up on this server. Use your email and password.'
            : 'Use your account on this server.'
        ) : undefined
      }
      above={
        <>
          {/* The field guide greets a first visit and says what this form does.
              Gone once a success message replaces the form. */}
          {phone ? null : <Mascot {...guide} size="sm" className="px-1" data-testid="login-guide" />}
          {phone ? null : notices}
        </>
      }
      foot={
        // Someone who followed a shared link lands here knowing nothing: let them look before signing up.
        cloud ? (
          <nav aria-label="About Mushi Mushi" className="flex flex-wrap items-center justify-center gap-x-4" data-testid="login-explore">
            {mayUseOwnServer() ? <Btn kind="open" type="button" variant="link" size="sm" onClick={() => setAsksServer(true)} className="text-sm max-sm:min-h-10" data-testid="login-own-server">My own server</Btn> : null}
            {EXPLORE_LINKS.map((l) => (
              <a key={l.href} href={l.href} className="inline-flex min-h-8 items-center rounded-sm text-sm text-link hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand max-sm:min-h-10">
                {l.label}
              </a>
            ))}
          </nav>
        ) : null
      }
    >
      {phone ? notices : null}
      <form onSubmit={handleSubmit} className="flex flex-col gap-3.5 max-sm:gap-2.5">
        {!cloud && (
          <div className="flex items-center justify-between gap-3 border-b border-rule-subtle pb-3 text-sm text-fg-secondary">
            <span className="min-w-0 truncate" title={`Supabase: ${supabaseHost}`}>{supabaseHost}</span>
            <span className="flex shrink-0 items-center gap-1.5">
              <span aria-hidden="true" className={`inline-block size-2 rounded-full ${healthDot}`} />
              {healthLabel}
            </span>
          </div>
        )}

        {mode === 'login' || mode === 'magic' ? (
          <SegmentedControl
            ariaLabel="How to sign in"
            value={mode}
            options={SIGN_IN_WAYS}
            onChange={switchMode}
          />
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
        {offersOtherWays && (
          <div className="flex flex-col gap-2 max-sm:gap-2.5">
            {/* On a phone the ways stand in one row under their short names, so that email and password fit too. */}
            <div className="flex flex-col gap-2 max-sm:flex-row max-sm:[&>*]:min-w-0 max-sm:[&>*]:flex-1 max-sm:[&>*]:px-1">
              {authProviders.google && (
                <Btn
                  type="button"
                  variant="ghost"
                  disabled={loading}
                  onClick={() => void signInWithGoogle(buildSignupMeta(), { next: nextPath })}
                  className="w-full"
                >
                  {/* mushi-mushi-allowlist: Google "G" logo official brand colors (#4285F4/#34A853/#FBBC05/#EA4335) — mandated by Google branding guidelines, cannot be tokenized */}
                  <svg className="h-4 w-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" fill="#4285F4"/>
                    <path d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" fill="#34A853"/>
                    <path d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l3.66-2.84z" fill="#FBBC05"/>
                    <path d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" fill="#EA4335"/>
                  </svg>
                  <span><span className="max-sm:sr-only">Continue with </span>Google</span>
                </Btn>
              )}
              {authProviders.github && (
                <Btn
                  type="button"
                  variant={githubLeads ? 'primary' : 'ghost'}
                  disabled={loading}
                  onClick={() => void signInWithGitHub(buildSignupMeta(), { next: nextPath })}
                  className="w-full"
                >
                  <svg className="h-4 w-4 shrink-0" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                    <path d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61-.546-1.387-1.333-1.756-1.333-1.756-1.089-.745.083-.729.083-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12" />
                  </svg>
                  <span><span className="max-sm:sr-only">Continue with </span>GitHub</span>
                </Btn>
              )}
              {offersPasskey && (
                <Btn type="button" variant="ghost" leadingIcon={<IconKey size={16} />} onClick={handlePasskeySignIn} disabled={loading || !passkeyAvailable} className="w-full">
                  <span><span className="max-sm:sr-only">Continue with </span><span className="inline-block max-sm:first-letter:uppercase">passkey</span></span>
                </Btn>
              )}
            </div>
            {offersPasskey && !passkeyAvailable && (
              <p className="text-center text-sm text-fg-secondary">This browser has no passkeys. Use the email link or your password.</p>
            )}
            {cloud && mode === 'login' && (authProviders.google || authProviders.github) && <TermsNotice mode="login" />}
            <div className="flex items-center gap-2 pt-1">
              <div className="h-px flex-1 bg-rule-subtle" />
              <span className="text-sm text-fg-secondary">or</span>
              <div className="h-px flex-1 bg-rule-subtle" />
            </div>
          </div>
        )}

        {mode === 'login' && rememberedEmail && (
          <div className="flex items-center justify-between gap-3">
            <p className="min-w-0 truncate text-sm text-fg-secondary" title={rememberedEmail}>
              Last used email: <span className="font-medium text-fg">{rememberedEmail}</span>
            </p>
            <Btn kind="quiet" type="button" variant="link" size="sm" onClick={clearRememberedEmail} className="shrink-0">
              Not you?
            </Btn>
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
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
            <Checkbox label="Remember this email" checked={rememberEmail} onChange={setRememberEmail} />
            {mode === 'login' && (
              <Btn kind="open" type="button" variant="link" size="sm" onClick={() => switchMode('forgot')}>
                Forgot your password?
              </Btn>
            )}
          </div>
        )}

        {error && (
          <Callout tone="danger" role="alert">
            <p className="text-sm text-fg">{error}</p>
            {error === CONFIRMATION_EMAIL_FAILED_SELF_HOSTED && (
              <Btn kind="open" variant="link" size="sm" href={docsUrl('/self-hosting/docker-compose#security-defaults')} data-testid="login-mail-setup">
                How to set up mail
              </Btn>
            )}
          </Callout>
        )}

        {!cloud && health === 'error' && !error && (
          <Callout tone="warn">
            <p className="text-sm text-fg">
              Cannot connect to <code className="font-mono">{supabaseHost}</code>.
              Verify your <code className="font-mono">VITE_SUPABASE_URL</code> and
              make sure the Supabase project is running.
            </p>
          </Callout>
        )}

        <Btn kind="save" glyph="key" variant={githubLeads ? 'ghost' : 'primary'} type="submit" disabled={loading} className="w-full">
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

        <div className="flex flex-wrap items-center justify-between gap-x-4 text-sm text-fg-secondary">
          <p>
            {mode === 'forgot' ? (
              <>
                Remember your password?{' '}
                <Btn kind="open" type="button" variant="linkAccent" size="sm" onClick={() => switchMode('login')} className="text-sm">
                  Sign in
                </Btn>
              </>
            ) : mode === 'magic' ? (
              <>
                Prefer a password?{' '}
                <Btn kind="open" type="button" variant="linkAccent" size="sm" onClick={() => switchMode('login')} className="text-sm">
                  Use password
                </Btn>
              </>
            ) : mode === 'login' && signupClosed ? (
              'No account? Ask the person who runs this server.'
            ) : mode === 'login' ? (
              <>
                Don't have an account?{' '}
                <Btn kind="open" type="button" variant="linkAccent" size="sm" onClick={() => switchMode('signup')} className="text-sm">
                  Sign up
                </Btn>
              </>
            ) : (
              <>
                Already have an account?{' '}
                <Btn kind="open" type="button" variant="linkAccent" size="sm" onClick={() => switchMode('login')} className="text-sm">
                  Sign in
                </Btn>
              </>
            )}
          </p>
          {mode === 'login' && track !== 'tester' && (cloud || !authProvidersKnown || authProviders.sso) && (
            <Btn
              kind="open"
              type="button"
              variant="link"
              size="sm"
              onClick={() => void handleSsoSignIn()}
              disabled={loading}
              className="text-sm"
              data-testid="login-sso"
            >
              Sign in with SSO
            </Btn>
          )}
        </div>

        {mode === 'signup' && !signupClosed && (
          <p className="text-sm text-fg-secondary">
            {cloud ? LOGIN_HERO.signupReassurance : 'This creates an account on this server only.'}
          </p>
        )}
      </form>
    </EntryPage>
  )
}
