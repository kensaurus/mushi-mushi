import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import * as Sentry from '@sentry/react'
import { noNetwork } from './connection'
import { noteMailFailure } from './mailFailure'
import { wipeDevice } from './onDevice'
import { isUnreached, wholeStoredSession } from './storedSession'
import { supabase } from './supabase'
import type { Session, User } from '@supabase/supabase-js'
import { authRedirectUrl, detectRecoveryFromUrl, readLinkProblem, type LinkProblem } from './authRedirect'
import { notifySignOut, subscribeAuthBroadcast } from './authBroadcast'
import { signInWithPasskey as signInWithPasskeyApi } from './passkeys'
import { getMushiSelf } from './mushi-self'
import { clearRecentEntities } from './recentEntities'
import { clearRun } from './needsYouRun'
import { endSessionOnThisDevice, SIGN_OUT_FAILED_EVENT } from './endSession'
import { upsertAccount } from './accountSessions'
import { syncSignedInHint } from './signedInHint'
import { syncSidebarPagesFromAccount } from './sidebarPages'
import { syncStartingPointFromAccount } from './startingPoint'
import {
  completeSignupAttribution,
  stashSignupMeta,
  type SignupMeta,
} from './signupAttribution'
import { emailLinkOptions, passwordSignUpOptions, type SignupIntent } from './authRequestOptions'

// Attach the Supabase user id (UUID — not PII) to every Sentry event so we can
// answer "which user hit this?" without scanning replays. Email is intentionally
// omitted to stay consistent with `sendDefaultPii: false`.
function syncSentryUser(session: Session | null): void {
  if (session?.user?.id) {
    Sentry.setUser({ id: session.user.id })
  } else {
    Sentry.setUser(null)
  }
}

interface AuthContextValue {
  session: Session | null
  user: User | null
  loading: boolean
  isPasswordRecovery: boolean
  clearPasswordRecovery: () => void
  /** The link that opened this page did not work; gone once someone is signed in. */
  linkProblem: LinkProblem | null
  signIn: (email: string, password: string) => Promise<{ error?: string }>
  /** Console email link. Never creates an account. `opts.next` is the in-app
   *  path the link returns to (default `/dashboard`). */
  signInWithMagicLink: (email: string, opts?: OAuthOptions) => Promise<{ error?: string }>
  /** OAuth sign-in. `signupMeta` (source / campaign / loop ref) is stashed in
   *  sessionStorage and replayed onto a *newly created* user after redirect.
   *  `opts.next` is the in-app path to land on after the provider round-trip
   *  (signup passes `/onboarding`; login passes the deep link it was asked
   *  for). Sanitised by `authRedirectUrl`, so a bad value falls back to
   *  `/dashboard`. */
  signInWithGitHub: (signupMeta?: SignupMeta, opts?: OAuthOptions) => Promise<{ error?: string }>
  signInWithGoogle: (signupMeta?: SignupMeta, opts?: OAuthOptions) => Promise<{ error?: string }>
  /** Sign in as a Mushi Bounties tester via magic-link. Sets signup_intent='tester'
   *  so the DB trigger auto-provisions a mushi_testers row on first login.
   *  `opts.next` is the tester page to return to (default `/tester`). */
  signInAsTester: (email: string, opts?: OAuthOptions) => Promise<{ error?: string }>
  signInWithPasskey: () => Promise<{ error?: string }>
  /** Email/password signup. `signupMeta` lands in `auth.users.raw_user_meta_data`.
   *  `opts.intent: 'tester'` provisions a tester profile; `opts.next` is where
   *  the confirmation link returns. */
  signUp: (
    email: string,
    password: string,
    signupMeta?: SignupMeta,
    opts?: OAuthOptions & { intent?: SignupIntent },
  ) => Promise<{ error?: string; needsConfirmation?: boolean }>
  /** False when the browser kept the session: the person is still signed in and has been told. */
  signOut: () => Promise<boolean>
  resetPassword: (email: string) => Promise<{ error?: string }>
  updatePassword: (newPassword: string) => Promise<{ error?: string }>
}

export interface OAuthOptions {
  /** In-app path to return to after the provider redirect. Default `/dashboard`. */
  next?: string
}

function getRedirectUrl(path: string = '/dashboard'): string {
  return authRedirectUrl(path)
}

function getResetPasswordRedirectUrl(): string {
  return authRedirectUrl('/reset-password')
}

const AuthContext = createContext<AuthContextValue>({
  session: null,
  user: null,
  loading: true,
  isPasswordRecovery: false,
  clearPasswordRecovery: () => {},
  linkProblem: null,
  signIn: async () => ({}),
  signInWithMagicLink: async () => ({}),
  signInWithGitHub: async () => ({}),
  signInWithGoogle: async () => ({}),
  signInAsTester: async () => ({}),
  signInWithPasskey: async () => ({}),
  signUp: async () => ({}),
  signOut: async () => true,
  resetPassword: async () => ({}),
  updatePassword: async () => ({}),
})

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null)
  const [loading, setLoading] = useState(true)
  // Seed the recovery flag from the URL on the very first render. supabase-js
  // processes the recovery token asynchronously inside _initialize() and then
  // strips the hash from the URL via history.replaceState. If our React tree
  // mounts a tick later, the PASSWORD_RECOVERY event has already fired and the
  // hash is gone — we'd never know the user came from a reset email. Reading
  // window.location.hash *here* (synchronously, in the useState initializer)
  // captures the signal before either side-effect can race us.
  const [isPasswordRecovery, setIsPasswordRecovery] = useState(detectRecoveryFromUrl)
  const [linkProblem, setLinkProblem] = useState(readLinkProblem)

  useEffect(() => {
    // Subscribe BEFORE getSession() so we never miss a PASSWORD_RECOVERY event
    // that supabase-js dispatches while resolving the URL token. The previous
    // ordering registered the listener after getSession()'s promise was kicked
    // off, which on a slow render could miss the event entirely.
    // Without a network the library needs up to 30 s to say that it could not renew the session, and then
    // says there is none. The stored one opens the app at once; the first request with a network renews it.
    const stored = noNetwork() ? wholeStoredSession(supabase.auth['storageKey']) : null
    if (stored) {
      setSession(stored)
      setLoading(false)
    }
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      // No answer is not "signed out": what the library refuses it also removes. getSession() below decides.
      if (event === 'INITIAL_SESSION' && !session && wholeStoredSession(supabase.auth['storageKey'])) return
      setSession(session)
      syncSentryUser(session)
      // Tell the public site whether to show "Open console" (non-secret hint cookie).
      syncSignedInHint(event, session)
      // Keep the multi-account switcher store in sync: a real sign-in (or the
      // initial restored session) records + activates that account; a silent
      // token refresh only updates the stored tokens so a background account's
      // rotating refresh token never goes stale.
      if (session) {
        setLinkProblem(null)
        if (event === 'SIGNED_IN' || event === 'INITIAL_SESSION') {
          upsertAccount(session, true)
          syncSidebarPagesFromAccount(session.user.user_metadata)
          syncStartingPointFromAccount(session.user.user_metadata?.mushi_goal)
        } else if (event === 'TOKEN_REFRESHED') {
          upsertAccount(session, false)
        }
      }
      if (event === 'PASSWORD_RECOVERY') {
        setIsPasswordRecovery(true)
      }
      if (event === 'SIGNED_OUT') {
        notifySignOut()
        setIsPasswordRecovery(false)
      }
    })

    supabase.auth.getSession().then(({ data: { session: answered }, error }) => {
      const session = answered ?? (isUnreached(error) ? wholeStoredSession(supabase.auth['storageKey']) : null)
      setSession(session)
      syncSentryUser(session)
      if (session) upsertAccount(session, true)
      else if (!error) void wipeDevice({ keepShared: true })
      setLoading(false)
    }).catch(() => setLoading(false))

    const unsubscribeBroadcast = subscribeAuthBroadcast((event) => {
      if (event === 'SIGNED_OUT') {
        clearRun()
        setSession(null)
        syncSentryUser(null)
        setIsPasswordRecovery(false)
        return
      }
      if (event === 'ACCOUNT_SWITCHED' && typeof window !== 'undefined') {
        // Another tab switched the active account. Reload so this tab drops any
        // in-memory data from the previous account and boots into the new one.
        window.location.reload()
      }
    })

    return () => {
      subscription.unsubscribe()
      unsubscribeBroadcast()
    }
  }, [])

  // First-session signup attribution: replay a stashed OAuth signup meta onto
  // a freshly created user and emit `signup_completed` once. Keyed on the
  // user id so token refreshes don't re-run it; the helper is idempotent.
  useEffect(() => {
    const user = session?.user
    if (!user) return
    void completeSignupAttribution(user)
  }, [session?.user?.id])

  const signIn = async (email: string, password: string) => {
    const { error } = await supabase.auth.signInWithPassword({ email, password })
    return { error: error?.message }
  }

  const signInWithMagicLink = async (email: string, opts?: OAuthOptions) => {
    const { error } = await supabase.auth.signInWithOtp({
      email,
      options: emailLinkOptions({ next: opts?.next }),
    })
    noteMailFailure('sign-in link', error)
    return { error: error?.message }
  }

  const signInWithGitHub = async (signupMeta?: SignupMeta, opts?: OAuthOptions) => {
    if (signupMeta) stashSignupMeta(signupMeta)
    const { error } = await supabase.auth.signInWithOAuth({
      provider: 'github',
      options: { redirectTo: getRedirectUrl(opts?.next) },
    })
    return { error: error?.message }
  }

  const signInWithGoogle = async (signupMeta?: SignupMeta, opts?: OAuthOptions) => {
    if (signupMeta) stashSignupMeta(signupMeta)
    const { error } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: {
        redirectTo: getRedirectUrl(opts?.next),
        // Without this, Google silently re-authenticates whichever Google
        // account is already active in the browser session (or the last one
        // used) instead of showing the account chooser — so a user with
        // multiple Google accounts (or a stale session) can never pick a
        // different one. `select_account` forces the chooser every time.
        queryParams: { prompt: 'select_account' },
      },
    })
    return { error: error?.message }
  }

  const signInAsTester = async (email: string, opts?: OAuthOptions) => {
    const { error } = await supabase.auth.signInWithOtp({
      email,
      options: emailLinkOptions({ next: opts?.next, intent: 'tester' }),
    })
    return { error: error?.message }
  }

  const signInWithPasskey = async () => signInWithPasskeyApi()

  const signUp = async (
    email: string,
    password: string,
    signupMeta?: SignupMeta,
    opts?: OAuthOptions & { intent?: SignupIntent },
  ) => {
    const { data, error } = await supabase.auth.signUp({
      email,
      password,
      options: passwordSignUpOptions(signupMeta, { next: opts?.next, intent: opts?.intent }),
    })
    if (error) return { error: error.message }
    const needsConfirmation = !data.session && !!data.user
    return { needsConfirmation }
  }

  const resetPassword = async (email: string) => {
    const { error } = await supabase.auth.resetPasswordForEmail(email, {
      redirectTo: getResetPasswordRedirectUrl(),
    })
    noteMailFailure('password reset', error)
    return { error: error?.message }
  }

  const updatePassword = async (newPassword: string) => {
    const { error } = await supabase.auth.updateUser({ password: newPassword })
    if (!error) setIsPasswordRecovery(false)
    return { error: error?.message }
  }

  const clearPasswordRecovery = () => setIsPasswordRecovery(false)

  const signOut = async () => {
    try {
      await endSessionOnThisDevice()
    } catch (error) {
      Sentry.captureException(error)
      window.dispatchEvent(new Event(SIGN_OUT_FAILED_EVENT))
      return false
    }
    clearRecentEntities()
    clearRun()
    // The console's own report widget too: its "Your reports" are this person's.
    getMushiSelf()?.reset()
    setSession(null)
    syncSentryUser(null)
    setIsPasswordRecovery(false)
    return true
  }

  return (
    <AuthContext.Provider value={{
      session, user: session?.user ?? null, loading,
      isPasswordRecovery, clearPasswordRecovery, linkProblem,
      signIn, signInWithMagicLink, signInWithGitHub, signInWithGoogle, signInAsTester, signInWithPasskey, signUp, signOut, resetPassword, updatePassword,
    }}>
      {children}
    </AuthContext.Provider>
  )
}

export const useAuth = () => useContext(AuthContext)
