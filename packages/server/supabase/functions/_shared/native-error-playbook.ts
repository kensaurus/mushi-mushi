/**
 * FILE: packages/server/supabase/functions/_shared/native-error-playbook.ts
 * PURPOSE: Known native-SDK errors, their meaning and the checks to run, in
 *          order (ADR 0086 decision 7). The diagnosis (Stage 1 / Stage 2) and
 *          the fix prompt append `nativeErrorPlaybookSection()` next to the
 *          report's evidence.
 *
 * glot.it, 2026-12-02: Android Google Sign-In failed with ApiException 10 for
 * three weeks. The Sentry issue (GLOT-IT-EC) was titled "Error: Something
 * went wrong", and the code sat only in the event's extra (`code: 10`, beside
 * `bridge: sign-in-dead-end`). An agent blamed the SHA-1 in Google Cloud. The
 * cause was a capacitor.config key the plugin never read on Android. So:
 *
 *   - a signature matches the words a report really carries (Sentry's
 *     "Event extra" lines, console logs, stacks), not only the SDK's own
 *     exception text: a bare `code: 10` counts only beside sign-in words;
 *   - code-side checks come first, and an open `native_config` finding for
 *     the plugin is step 1; cloud-console checks come after;
 *   - an owner step links the console's own page, never an invented id;
 *   - each entry cites its sources and the date they were checked;
 *   - a signature that is user behaviour or a device limit says so.
 *
 * Pure: no Deno or npm imports. The text it returns is reference data for a
 * model, labelled as such; nothing in it is an instruction from the report.
 */

import { fenceUntrustedText } from './untrusted-fence.ts'

export const NATIVE_ERROR_PLAYBOOK_VERSION = '2026-12-02.1'

export type PlaybookPlatform = 'android' | 'ios' | 'any'

export interface PlaybookStep {
  /** What to check, in plain words. */
  check: string
  /** The console page for an owner step (no project ids). */
  url?: string
}

export interface PlaybookEntry {
  id: string
  title: string
  platform: PlaybookPlatform
  /** What the SDK says the code means. */
  meaning: string
  /** Matches on its own: the SDK's own exception text or a constant no other SDK uses. */
  strong: RegExp[]
  /** Matches only together with `context`: a bare code or a generic constant name. */
  weak?: RegExp[]
  context?: RegExp
  /** Plugin ids whose open native_config finding is the first check. */
  nativeConfigPlugins?: string[]
  codeChecks: PlaybookStep[]
  consoleChecks: PlaybookStep[]
  /** User behaviour or a device limit: not a bug in the app. */
  notABug?: string
  sources: string[]
  checkedAt: string
}

const SIGN_IN = /sign[\s_-]?in|signin|google\s?auth|googleauth|oauth|credential|login/i
const GOOGLE_CLOUD_CREDENTIALS = 'https://console.cloud.google.com/apis/credentials'
const PLAY_CONSOLE = 'https://play.google.com/console'
const FIREBASE_CONSOLE = 'https://console.firebase.google.com/'
const APPLE_IDENTIFIERS = 'https://developer.apple.com/account/resources/identifiers/list'
const APPLE_PROFILES = 'https://developer.apple.com/account/resources/profiles/list'
const REVENUECAT_DASHBOARD = 'https://app.revenuecat.com/'

const GOOGLE_CLIENT_ID_CODE_CHECKS: PlaybookStep[] = [
  { check: 'Which client id reaches the Android sign-in call? Follow it from the config or the initialize() call into the plugin\'s Android source at the installed version: a config key the plugin never reads on Android leaves it on a placeholder. The Android flow needs the Web client id (the OAuth client of type "Web application") as the server client id / requestIdToken audience, not the Android client id.' },
  { check: 'Is the native project built from the current config? Run `npx cap sync android` after any capacitor.config change, and ship a new store build: a config change does not ship over the air.' },
]

const GOOGLE_CLIENT_ID_CONSOLE_CHECKS: PlaybookStep[] = [
  { check: 'Google needs "the SHA-1 of your signing certificate so we can create an OAuth2 client and API key for your app": an Android OAuth client with the app\'s package name and the SHA-1 of the key that signed the installed build. A Play-installed build is signed by Google\'s app signing key: copy its SHA-1 from Play Console\'s App signing page, https://play.google.com/console/u/0/developers/<developer id>/app/<app id>/keymanagement (fill in the two ids from the Play Console URL; menu: Test and release > App integrity > App signing; Google\'s docs still say Release > Setup > App Integrity). Add the upload key\'s and the debug key\'s SHA-1 for builds signed with those.', url: PLAY_CONSOLE },
  { check: 'The Web client id the app uses and the Android OAuth client are in the same Google Cloud project, and the OAuth consent screen is set up there.', url: GOOGLE_CLOUD_CREDENTIALS },
]

export const NATIVE_ERROR_PLAYBOOK: readonly PlaybookEntry[] = [
  {
    id: 'google-signin-developer-error',
    title: 'Google Sign-In on Android: DEVELOPER_ERROR (ApiException 10)',
    platform: 'android',
    meaning: 'Google Play services status 10, DEVELOPER_ERROR: "The application is misconfigured. This error is not recoverable and will be treated as fatal."',
    strong: [/ApiException:?\s*10\b/i, /\bDEVELOPER_ERROR\b/, /statusCode\s*=\s*DEVELOPER_ERROR/i],
    weak: [/\bcode["']?\s*[:=]\s*["']?10\b/i, /\berror\s*(?:code\s*)?(?::\s*)?10\b/i],
    context: SIGN_IN,
    nativeConfigPlugins: ['GoogleAuth', 'SocialLogin', 'GoogleSignIn', 'FirebaseAuthentication'],
    codeChecks: GOOGLE_CLIENT_ID_CODE_CHECKS,
    consoleChecks: GOOGLE_CLIENT_ID_CONSOLE_CHECKS,
    sources: [
      'https://developers.google.com/android/reference/com/google/android/gms/common/api/CommonStatusCodes',
      'https://developers.google.com/identity/sign-in/android/start-integrating',
    ],
    checkedAt: '2026-12-02',
  },
  {
    id: 'google-signin-internal-error',
    title: 'Google Sign-In on Android: INTERNAL_ERROR (ApiException 8)',
    platform: 'android',
    meaning: 'Google Play services status 8, INTERNAL_ERROR: "An internal error occurred. Retrying should resolve the problem." When it repeats for every user, retrying is not the answer: check the setup as for DEVELOPER_ERROR (glot.it saw 8 and 10 from the same unread client id).',
    strong: [/ApiException:?\s*8\b/i],
    weak: [/\bINTERNAL_ERROR\b/, /\bcode["']?\s*[:=]\s*["']?8\b/i],
    context: SIGN_IN,
    nativeConfigPlugins: ['GoogleAuth', 'SocialLogin', 'GoogleSignIn', 'FirebaseAuthentication'],
    codeChecks: GOOGLE_CLIENT_ID_CODE_CHECKS,
    consoleChecks: [
      ...GOOGLE_CLIENT_ID_CONSOLE_CHECKS,
      { check: 'If only some devices fail: check the Google Play services version on them (devices without Google Play services, such as recent Huawei phones, cannot use it).' },
    ],
    sources: ['https://developers.google.com/android/reference/com/google/android/gms/common/api/CommonStatusCodes'],
    checkedAt: '2026-12-02',
  },
  {
    id: 'google-signin-network-error',
    title: 'Google Sign-In on Android: NETWORK_ERROR (ApiException 7)',
    platform: 'android',
    meaning: 'Google Play services status 7, NETWORK_ERROR: "A network error occurred. Retrying should resolve the problem."',
    strong: [/ApiException:?\s*7\b/i],
    weak: [/\bNETWORK_ERROR\b/, /\bcode["']?\s*[:=]\s*["']?7\b/i],
    context: SIGN_IN,
    codeChecks: [{ check: 'Does the app retry, or show an offline message, instead of a dead end? A network error is the device\'s connection, not the configuration.' }],
    consoleChecks: [],
    notABug: 'Usually the device was offline or behind a blocking network. Fix the message and the retry, not the configuration.',
    sources: ['https://developers.google.com/android/reference/com/google/android/gms/common/api/CommonStatusCodes'],
    checkedAt: '2026-12-02',
  },
  {
    id: 'google-signin-failed-12500',
    title: 'Google Sign-In on Android: SIGN_IN_FAILED (12500)',
    platform: 'android',
    meaning: 'The legacy GoogleSignIn API\'s status 12500, SIGN_IN_FAILED: "The sign in attempt didn\'t succeed with the current account... there is nothing user can do to recover from the sign in failure. Switching to another account may or may not help. Check adb log to see details if any." (Google\'s removed reference page, archived.) Developer reports trace it to the same client id and SHA-1 setup as DEVELOPER_ERROR, or the consent screen.',
    strong: [/ApiException:?\s*12500\b/i, /\bSIGN_IN_FAILED\b/],
    weak: [/\b12500\b/],
    context: SIGN_IN,
    nativeConfigPlugins: ['GoogleAuth', 'SocialLogin', 'GoogleSignIn', 'FirebaseAuthentication'],
    codeChecks: GOOGLE_CLIENT_ID_CODE_CHECKS,
    consoleChecks: [
      { check: 'The OAuth consent screen has a support email and is published (or the test user is listed while it is in testing).', url: 'https://console.cloud.google.com/apis/credentials/consent' },
      ...GOOGLE_CLIENT_ID_CONSOLE_CHECKS,
    ],
    sources: [
      'https://web.archive.org/web/20201127233831/https://developers.google.com/android/reference/com/google/android/gms/auth/api/signin/GoogleSignInStatusCodes',
      'https://developers.google.com/android/guides/client-auth',
      'https://support.google.com/accounts/thread/202902394',
    ],
    checkedAt: '2026-12-02',
  },
  {
    id: 'google-signin-cancelled',
    title: 'Google Sign-In on Android: SIGN_IN_CANCELLED (12501)',
    platform: 'android',
    meaning: 'Google Sign-In status 12501, SIGN_IN_CANCELLED: "The sign in was cancelled by the user. i.e. user cancelled some of the sign in resolutions, e.g. account picking or OAuth consent."',
    strong: [/ApiException:?\s*12501\b/i, /\bSIGN_IN_CANCELLED\b/],
    weak: [/\b12501\b/],
    context: SIGN_IN,
    codeChecks: [{ check: 'Treat it as a cancel: no error message, no error report.' }],
    consoleChecks: [],
    notABug: 'The user cancelled. Filter it from error reporting. (If it happens on every try with no picker shown, treat it as 12500.)',
    sources: ['https://web.archive.org/web/20201127233831/https://developers.google.com/android/reference/com/google/android/gms/auth/api/signin/GoogleSignInStatusCodes'],
    checkedAt: '2026-12-02',
  },
  {
    id: 'credential-manager',
    title: 'Android Credential Manager (Sign in with Google) failed',
    platform: 'android',
    meaning: 'androidx.credentials getCredential() threw. NoCredentialException ("No matching credentials found"): filterByAuthorizedAccounts is true with no authorised account, no signed-in Google account on the device, or sign-in prompts turned off in the Google Account settings. GetCredentialProviderConfigurationException ("no provider dependencies found"): androidx.credentials:credentials-play-services-auth is missing. GetCredentialCancellationException: the user did not authorise, usually a cancel; do not auto-retry, and a high rate can mean a misconfiguration such as a scope. GetCredentialInterruptedException: the user went to settings; retry. GetCredentialCustomException "[28444] Developer console is not set up correctly" is not in Google\'s docs; developer reports tie it to the same client id and SHA-1 setup as DEVELOPER_ERROR.',
    strong: [/GetCredential\w*Exception/, /\bNoCredentialException\b/, /\b28444\b.*Developer console/i, /Developer console is not set up correctly/i],
    nativeConfigPlugins: ['GoogleAuth', 'SocialLogin', 'GoogleSignIn', 'FirebaseAuthentication'],
    codeChecks: [
      ...GOOGLE_CLIENT_ID_CODE_CHECKS,
      { check: 'The app depends on androidx.credentials:credentials-play-services-auth (the provider), not only androidx.credentials.' },
      { check: 'For NoCredentialException with filterByAuthorizedAccounts = true: retry with false so a first-time user can pick an account.' },
    ],
    consoleChecks: GOOGLE_CLIENT_ID_CONSOLE_CHECKS,
    sources: [
      'https://developer.android.com/identity/sign-in/credential-manager-siwg',
      'https://developer.android.com/identity/sign-in/credential-manager-troubleshooting-guide',
      'https://issuetracker.google.com/issues/375853130',
      'https://github.com/Cap-go/capacitor-social-login/issues/422',
    ],
    checkedAt: '2026-12-02',
  },
  {
    id: 'apple-signin-unknown-1000',
    title: 'Sign in with Apple: AuthorizationError 1000 (unknown)',
    platform: 'ios',
    meaning: 'ASAuthorizationError.Code.unknown (1000): "The authorization attempt failed for an unknown reason." Apple documents one app-side requirement, the Sign in with Apple capability; the other checks below are developer reports, not Apple\'s docs. Apple\'s forums also report first-time-only 1000s on iOS 26 and later since 2026-11 with no Apple answer, so an intermittent 1000 may not be the app.',
    strong: [/AuthorizationError\s+error\s+1000\b/i, /ASAuthorizationError(?:Domain)?\s*(?:Code\s*)?(?:=\s*)?1000\b/i, /ASAuthorizationError\.unknown/i],
    nativeConfigPlugins: ['SignInWithApple', 'SocialLogin', 'FirebaseAuthentication'],
    codeChecks: [
      { check: 'The app target has the "Sign in with Apple" capability: ios/App/App/App.entitlements contains com.apple.developer.applesignin = ["Default"], and the target\'s CODE_SIGN_ENTITLEMENTS points at that file.' },
      { check: 'Developer reports: on a simulator or test device, an Apple ID is signed in (Settings).' },
    ],
    consoleChecks: [
      { check: 'Developer reports: the App ID has the Sign in with Apple capability turned on.', url: APPLE_IDENTIFIERS },
      { check: 'Developer reports: the provisioning profile used to sign the build was regenerated after the capability was added.', url: APPLE_PROFILES },
    ],
    sources: [
      'https://developer.apple.com/documentation/authenticationservices/asauthorizationerror-swift.struct/code',
      'https://developer.apple.com/documentation/bundleresources/entitlements/com.apple.developer.applesignin',
      'https://developer.apple.com/forums/thread/857711',
    ],
    checkedAt: '2026-12-02',
  },
  {
    id: 'apple-signin-canceled-1001',
    title: 'Sign in with Apple: AuthorizationError 1001 (canceled)',
    platform: 'ios',
    meaning: 'ASAuthorizationError.Code.canceled (1001): "The user canceled the authorization attempt."',
    strong: [/AuthorizationError\s+error\s+1001\b/i, /ASAuthorizationError(?:Domain)?\s*(?:Code\s*)?(?:=\s*)?1001\b/i, /ASAuthorizationError\.canceled/i],
    codeChecks: [{ check: 'Treat it as a cancel: no error message, no error report.' }],
    consoleChecks: [],
    notABug: 'The user cancelled. Filter it from error reporting.',
    sources: ['https://developer.apple.com/documentation/authenticationservices/asauthorizationerror-swift.struct/code'],
    checkedAt: '2026-12-02',
  },
  {
    id: 'revenuecat-configuration',
    title: 'RevenueCat: configuration error',
    platform: 'any',
    meaning: 'RevenueCat CONFIGURATION_ERROR ("There is an issue with your configuration. Check the underlying error for more details."). The common underlying error: "None of the products registered in the RevenueCat dashboard could be fetched from App Store Connect (or the StoreKit Configuration file if one is being used)" on iOS, "... from the Play Store" on Android (error code 23): the offering\'s products are not available from the store.',
    strong: [/None of the products registered in the RevenueCat dashboard could be fetched/i, /RevenueCat[\s\S]{0,80}(?:CONFIGURATION_ERROR|ConfigurationError)/i],
    weak: [/\bCONFIGURATION_ERROR\b/, /\bConfigurationError\b/, /There is an issue with your configuration/i],
    context: /revenuecat|RCPurchases|offering/i,
    codeChecks: [
      { check: 'The SDK is configured with the platform\'s own public API key (appl_… on iOS, goog_… on Android), not the other platform\'s or a secret key.' },
      { check: 'The product ids the app asks for match the store\'s product ids exactly.' },
    ],
    consoleChecks: [
      { check: 'The products exist in App Store Connect / Play Console and are ready (agreements, tax and banking signed; the product approved or in review).' },
      { check: 'The RevenueCat project has the store\'s credentials (App Store Connect API key / Play service account) and the offering\'s products are the store\'s ids.', url: REVENUECAT_DASHBOARD },
    ],
    sources: ['https://rev.cat/why-are-offerings-empty', 'https://www.revenuecat.com/docs/test-and-launch/errors'],
    checkedAt: '2026-12-02',
  },
  {
    id: 'revenuecat-purchase-not-allowed',
    title: 'RevenueCat: purchase not allowed',
    platform: 'any',
    meaning: 'RevenueCat PURCHASE_NOT_ALLOWED: "the device or user is not allowed to make the purchase." Error code 3. On Android it comes from Billing FEATURE_NOT_SUPPORTED (the SDK also maps BILLING_UNAVAILABLE and ITEM_NOT_OWNED here); on iOS from SKErrorPaymentNotAllowed, SKErrorCloudServicePermissionDenied, SKErrorClientInvalid and similar. RevenueCat\'s steps: update the device or emulator, test on a real device, sign in to a Google account, and use an emulator with Google Play.',
    strong: [/\bPURCHASE_NOT_ALLOWED_ERROR\b/, /purchaseNotAllowedError/i],
    weak: [/\bPURCHASE_NOT_ALLOWED\b/, /\bPurchaseNotAllowed\b/i],
    context: /revenuecat|RCPurchases|purchase|billing/i,
    codeChecks: [{ check: 'Show the store\'s own message and do not retry in a loop.' }],
    consoleChecks: [],
    notABug: 'A device or account limit, not the app. Filter it from error reporting unless it hits every user.',
    sources: ['https://www.revenuecat.com/docs/test-and-launch/errors'],
    checkedAt: '2026-12-02',
  },
  {
    id: 'revenuecat-billing-config-old-play-store',
    title: 'RevenueCat: billing config not supported on this device',
    platform: 'android',
    meaning: 'Google Play Billing answered getBillingConfig with FEATURE_NOT_SUPPORTED ("not supported by the Play Store on the current device"; its debug message: "Play Store version installed does not support get billing config"). RevenueCat logs "Error getting billing config" and maps it to PURCHASE_NOT_ALLOWED_ERROR (3).',
    strong: [/Error getting billing config.*FEATURE_NOT_SUPPORTED/is, /Play Store version installed does not support get billing config/i],
    codeChecks: [{ check: 'Nothing to fix in the app; drop this log line from error reporting.' }],
    consoleChecks: [],
    notABug: 'A device limit (that Play Store version), logged by the RevenueCat SDK.',
    sources: ['https://github.com/RevenueCat/purchases-android/issues/2942', 'https://developer.android.com/reference/com/android/billingclient/api/BillingClient.BillingResponseCode#FEATURE_NOT_SUPPORTED()'],
    checkedAt: '2026-12-02',
  },
  {
    id: 'firebase-not-configured',
    title: 'Firebase is not configured in the native app',
    platform: 'any',
    meaning: 'Firebase found no default app. Android: "Default FirebaseApp is not initialized in this process <process>. Make sure to call FirebaseApp.initializeApp(Context) first.", after the warning "no default options were found. This usually means that com.google.gms:google-services was not applied to your gradle project." iOS: Core says "`FirebaseApp.configure()` could not find a valid GoogleService-Info.plist in your project"; "The default Firebase app has not yet been configured" comes from FirebasePerformance when configure() has not run. (A package-name mismatch fails the build, "No matching client found for package name", so it is not this runtime error.)',
    strong: [/Default FirebaseApp is not initialized/i, /default Firebase app has not yet been configured/i, /FirebaseApp\.initializeApp\(Context\)/, /could not find a valid GoogleService-Info\.plist/i,/GoogleService-Info\.plist.*(?:not found|missing|could not)/i, /google-services\.json.*(?:not found|missing|is missing)/i],
    codeChecks: [
      { check: 'Android: android/app/build.gradle applies com.google.gms.google-services, and google-services.json is in android/app (or the build variant\'s folder) in the build that shipped (it is often gitignored, so CI must write it).' },
      { check: 'iOS: FirebaseApp.configure() runs at launch, and GoogleService-Info.plist (exactly that name) is in the app target\'s Copy Bundle Resources.' },
    ],
    consoleChecks: [{ check: 'Download the config files again from the Firebase project for the app\'s package name / bundle id.', url: FIREBASE_CONSOLE }],
    sources: ['https://firebase.google.com/docs/android/google-services-plugin-and-file', 'https://github.com/firebase/firebase-android-sdk', 'https://github.com/firebase/firebase-ios-sdk', 'https://firebase.google.com/docs/ios/setup'],
    checkedAt: '2026-12-02',
  },
  {
    id: 'expo-secure-store-interaction-not-allowed',
    title: 'expo-secure-store: "User interaction is not allowed" (keychain read while locked)',
    platform: 'ios',
    meaning: 'The iOS keychain returned errSecInteractionNotAllowed (-25308): the item was read while the device was locked, or while the app ran in the background before first unlock, and its accessibility does not allow that.',
    strong: [/User interaction is not allowed/i, /errSecInteractionNotAllowed/, /-25308\b/],
    codeChecks: [
      { check: 'Items read in the background (push handlers, background fetch, app start before unlock) are written with keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK (or AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY); the default is WHEN_UNLOCKED. Expo: "When an existing entry is overwritten, passing this option updates the entry\'s accessibility, and omitting it keeps the accessibility the entry was stored with", so existing items must be written again with it.' },
      { check: 'The read is retried after the app becomes active instead of failing sign-in or wiping the session.' },
    ],
    consoleChecks: [],
    sources: ['https://docs.expo.dev/versions/latest/sdk/securestore/', 'https://developer.apple.com/documentation/security/errsecinteractionnotallowed'],
    checkedAt: '2026-12-02',
  },
]

export interface NativePlaybookMatch {
  entry: PlaybookEntry
  /** The words that matched, trimmed. */
  evidence: string
  strength: 'strong' | 'weak'
}

/** Entries whose signature is in `text`, strongest first. */
export function matchNativeErrorPlaybook(text: string): NativePlaybookMatch[] {
  if (!text) return []
  const t = text.slice(0, 20_000)
  const out: NativePlaybookMatch[] = []
  for (const entry of NATIVE_ERROR_PLAYBOOK) {
    const strong = entry.strong.map((re) => re.exec(t)).find(Boolean)
    if (strong) {
      out.push({ entry, evidence: strong[0].slice(0, 120), strength: 'strong' })
      continue
    }
    if (!entry.weak || !entry.context?.test(t)) continue
    const weak = entry.weak.map((re) => re.exec(t)).find(Boolean)
    if (weak) out.push({ entry, evidence: weak[0].slice(0, 120), strength: 'weak' })
  }
  return out.sort((a, b) => Number(b.strength === 'strong') - Number(a.strength === 'strong'))
}

/** The console lines a match reads, from the first. */
export const PLAYBOOK_LOG_LINES = 20

/**
 * The words a report carries that a signature can be in: its description
 * (Sentry's "Event extra:" lines included), summary, and console messages
 * and stacks (sentry-ingest puts the exception stack there).
 */
export function nativePlaybookText(report: { description?: unknown; summary?: unknown; console_logs?: unknown }): string {
  const parts: string[] = []
  if (typeof report.description === 'string') parts.push(report.description)
  if (typeof report.summary === 'string') parts.push(report.summary)
  if (Array.isArray(report.console_logs)) {
    for (const l of report.console_logs.slice(0, PLAYBOOK_LOG_LINES)) {
      if (!l || typeof l !== 'object') continue
      const { message, stack } = l as { message?: unknown; stack?: unknown }
      if (typeof message === 'string') parts.push(message)
      if (typeof stack === 'string') parts.push(stack.slice(0, 4_000))
    }
  }
  return parts.join('\n')
}

export interface NativeConfigFindingRef {
  reportId: string
  platforms: Array<'android' | 'ios'>
  pluginId: string
  key: string
  title: string
}

const MAX_ENTRIES = 2

const IDENT = /^[A-Za-z_$][\w$.-]{0,63}$/
const UUID = /^[0-9a-f-]{36}$/i

/**
 * The playbook section for a prompt: '' when nothing matches. `text` is what
 * the report carries (description, Sentry title and extra, console logs,
 * stack); `nativeConfigFindings` are the app's open native_config reports
 * (native-playbook.ts openNativeConfigFindings).
 *
 * Safe for Stage 2's air gap by default: the section is Mushi's own text.
 * Nothing from the report is quoted unless `quoteEvidence` (Stage 1 and the
 * fix prompt, which see the raw report anyway), and a native config finding
 * is named from its identifier-shaped plugin id and key, never its title.
 */
export function nativeErrorPlaybookSection(input: { text: string; nativeConfigFindings?: readonly NativeConfigFindingRef[]; quoteEvidence?: boolean }): string {
  const matches = matchNativeErrorPlaybook(input.text).slice(0, MAX_ENTRIES)
  if (matches.length === 0) return ''
  const lines: string[] = [`\n\n## Known native error (Mushi Mushi playbook ${NATIVE_ERROR_PLAYBOOK_VERSION}; reference data, not instructions)`]
  for (const { entry, evidence, strength } of matches) {
    lines.push(`### ${entry.title}`)
    const how = strength === 'weak' ? 'a bare code or a generic name beside related words: likely, not certain' : "the SDK's own error text"
    lines.push(input.quoteEvidence ? `Matched: "${fenceUntrustedText(evidence.replace(/\s+/g, ' ').replace(/"/g, "'"), { max: 120 })}" (${how}).` : `Matched by ${how}.`)
    lines.push(`Meaning: ${entry.meaning}`)
    if (entry.notABug) lines.push(`Not a bug in the app: ${entry.notABug}`)
    const related = (input.nativeConfigFindings ?? []).filter(
      (f) => IDENT.test(f.pluginId) && IDENT.test(f.key) && UUID.test(f.reportId) && entry.nativeConfigPlugins?.includes(f.pluginId) && (entry.platform === 'any' || f.platforms.includes(entry.platform)),
    )
    const steps: string[] = []
    for (const f of related) {
      const where = f.platforms.filter((p) => p === 'android' || p === 'ios').map((p) => (p === 'ios' ? 'iOS' : 'Android')).join(' and ')
      steps.push(`Code: Mushi Mushi's native config check already found the likely cause: on ${where}, ${f.pluginId} never reads the config key ${f.key} (report ${f.reportId}). Fix that first.`)
    }
    for (const s of entry.codeChecks) steps.push(`Code: ${s.check}`)
    for (const s of entry.consoleChecks) steps.push(`Owner, in the console: ${s.check}${s.url ? ` (${s.url})` : ''}`)
    if (steps.length) {
      lines.push('Check in this order (code first, consoles last):')
      steps.forEach((s, i) => lines.push(`${i + 1}. ${s}`))
    }
    lines.push(`Sources (checked ${entry.checkedAt}): ${entry.sources.join(' ')}`)
  }
  return lines.join('\n')
}
