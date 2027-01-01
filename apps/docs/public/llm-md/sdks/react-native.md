# @mushi-mushi/react-native

Source: https://kensaur.us/mushi-mushi/docs/sdks/react-native

---
title: '@mushi-mushi/react-native'
description: Reference for @mushi-mushi/react-native, Mushi Mushi for React Native and Expo. MushiProvider, hooks, shake-to-report, screenshots, identity and offline queue.
---

# `@mushi-mushi/react-native`

The Mushi Mushi React Native SDK lets testers shake their phone when something
feels broken. It captures console logs, network errors, and screenshots, then queues reports offline until
connectivity returns. Works in bare React Native CLI projects and Expo.

```tsx
import { MushiProvider, useMushi, useMushiReport } from '@mushi-mushi/react-native'
```

## Install

```bash
npm install @mushi-mushi/react-native
```

Optional peer dependencies. Install the ones whose features you want:

| Peer | Enables |
|------|---------|
| `@react-native-async-storage/async-storage` | Offline report queue (recommended for production) |
| `@react-navigation/native` | Auto-captured navigation timeline via `useNavigationCapture()` |
| `react-native-view-shot` | Screenshot on widget open (optional; see [Screenshots](#screenshots-react-native-view-shot)) |
| `expo-sensors` | Shake-to-report trigger |
| `expo-secure-store` | Keeps the reporter token in the keychain/keystore, and the offline queue's key when `react-native-quick-crypto` is installed too (`storage.secureStorage`, on by default when installed) |
| `react-native-quick-crypto` | With `expo-secure-store`, encrypts the offline queue (AES-GCM). Hermes has no WebCrypto, so without it the queue is kept unencrypted on the device |
| `@react-native-community/netinfo` | Sends queued reports as soon as the device is back online |

For shake-to-report on a bare RN CLI project, install Expo modules first:

```bash
npx install-expo-modules@latest
npm install expo-sensors
cd ios && bundle exec pod install
```

## Mount the provider

```tsx filename="App.tsx"
import { MushiProvider } from '@mushi-mushi/react-native'

export default function App() {
  return (
    <MushiProvider
      projectId="YOUR_PROJECT_ID"
      apiKey="YOUR_PUBLIC_API_KEY"
      config={{
        widget: { trigger: 'both' },        // 'shake' | 'button' | 'both' | 'manual'
        capture: { console: true, network: true },
      }}
    >
      <RootNavigator />
    </MushiProvider>
  )
}
```

A floating bug button is rendered automatically for `trigger: 'button' | 'both' | 'auto'`.
Set `widget.inset.bottom` so it clears your tab bar: the update notice uses the same distance (96 without one) and sits above the button.
Set `trigger: 'manual'` if you want to drive the widget yourself.

## Submit a report from a screen

```tsx
import { useMushiReport, useMushiWidget } from '@mushi-mushi/react-native'

function ChatScreen() {
  const { open } = useMushiWidget()
  const { submitReport } = useMushiReport()

  return (
    <Button
      title="Report bad response"
      onPress={() =>
        submitReport({
          description: 'AI returned an off-topic answer',
          category: 'bug',
        })
      }
    />
  )
}
```

## Offline queue

Reports submitted while offline are buffered in `AsyncStorage` (key
`@mushi:offline_queue_enc`; default cap 50 items, oldest dropped first). The
queue is encrypted (AES-GCM, key in the keychain/keystore) only when both
`expo-secure-store` and `react-native-quick-crypto` are installed. Without
them it is kept unencrypted on the device. When they are installed and
encryption still fails, the report is not kept and the reporter is told it
was not sent. `storage.secureStorage: false` keeps the queue unencrypted on
purpose. They are sent on the next
provider mount, when the app comes back to the front and, with `@react-native-community/netinfo` installed, as soon
as the connection returns. There is no manual flush method.

When the API key is rejected (401 or 403), new reports are kept too, and arrive
once the key works. A report that is refused with a 403 for 24 hours is dropped.

  For **pure-native** projects with no JS bundle, use the
  [iOS](/quickstart/ios) or [Android](/quickstart/android) SDKs directly.
  **Capacitor** users have a [dedicated plugin](/sdks/capacitor); see
  [Capacitor → React Native migration](/migrations/capacitor-to-react-native)
  if you're moving from one to the other.

See [Quickstart → React Native](/quickstart/react-native) for the end-to-end setup.

---

## What gets captured (v0.19+)

Every report submitted through the bottom sheet or `submitReport()` carries
Sentry-grade context when running SDK **≥ 0.17.0** (screenshot preview caption
added in **0.19.0**):

| Field | Description |
| ----- | ----------- |
| `sessionId` | Per-launch UUID; groups all reports from one app open |
| `sdkPackage` / `sdkVersion` | Package name + build-time version stamp |
| `appVersion` | Native app version from device info |
| `fingerprintHash` | Stable RN device hash (`rnfp_*` prefix) for anti-gaming |
| `breadcrumbs` | Ring buffer (default 50) of console, navigation, and host events |
| `timeline` | Derived repro trail rendered in the admin **Repro timeline** card |
| `metadata.user` | Nested reporter identity; see [Identifying users](#identifying-users) |
| `screenshotDataUrl` | Optional JPEG data-URI when capture is enabled |

Configure the ring buffer and screenshot gate under `config.capture`:

```tsx
<MushiProvider
  projectId="YOUR_PROJECT_ID"
  apiKey="YOUR_PUBLIC_API_KEY"
  config={{
    capture: {
      console: true,
      network: true,
      screenshot: true,       // default; set false on sensitive screens
      maxBreadcrumbs: 50,
    },
  }}
>
  <RootNavigator />
</MushiProvider>
```

### Screenshots (`react-native-view-shot`)

Install the optional peer when you want auto-capture on widget open:

```bash
npx expo install react-native-view-shot
# v4.x works on Expo SDK 55; v5+ recommended for New Architecture (Fabric)
```

The SDK captures **before** the bottom sheet overlays the screen. Users see a
**thumbnail preview**, can **Remove** it before submit, and read an optional
**privacy caption** under the image (0.19+).

**Typed text is not masked on React Native.** The browser SDK covers what
someone typed into a form before a screenshot leaves the page
(`privacy.unmaskInputs` turns that off). React Native can't do the same:
`react-native-view-shot`'s `captureScreen` returns one flat image of the
native window, and the JavaScript SDK cannot find your `TextInput`s in it or
paint over them without a native module. So whatever a text field shows is in
the screenshot. Use what the SDK does have: the reporter sees the preview and
can **Remove** it, the privacy caption reminds them to, and
`capture.screenshot: false` turns capture off on screens with personal data
(account, payment, health, messaging).

```tsx
<MushiProvider
  config={{
    widget: {
      screenshotSensitiveHint: true, // default caption
      // screenshotSensitiveHint: 'Remove if account numbers are visible.',
      // screenshotSensitiveHint: false, // hide caption; preview still shows
    },
    capture: { screenshot: true },
  }}
>
```

Console operators can override the caption via **Connect → Report button →
Customize the report button → Privacy caption on screenshot preview** (runtime config, no app rebuild).

### Language

The form, "Your reports" and the update notice follow the phone's language: English, Japanese, Thai, Spanish or Chinese, else English. If people pick a language inside your app, pass it: `widget: { locale: 'th' }`.

### Theming the report sheet

The report sheet takes the host's look through `widget.theme`. Every token is optional; unset tokens use neutral defaults with an ink accent, and when only `accent` is set the text on it is picked for contrast.

```tsx
<MushiProvider
  config={{
    widget: {
      theme: { accent: '#C9A227', fontFamily: 'Georgia', radius: 8 },
      // also: bg, fg, muted, surface, border, accentFg, success, error
    },
  }}
>
```

"Your reports" shows the same status labels as the web widget ("Received", "Looking into it", "Fix in progress", "Fixed in v1.4"), from `@mushi-mushi/core/reporter-ui`. A thread that fails or does not answer within 12 s shows Retry, and opening a thread marks its updates read.

On finance/health apps, keeping capture on with a clear caption is often better
than disabling screenshots entirely. For screens that must never be captured,
use `capture.screenshot: false` while those routes are focused.

Maintainer deep-dive:
[SDK_SCREENSHOT_PREVIEW.md](https://github.com/kensaurus/mushi-mushi/blob/master/docs/SDK_SCREENSHOT_PREVIEW.md)

### Outside React components

`useMushi()` works inside components. In an auth listener or a navigation handler, use `MushiRN.getInstance()`. It returns the same SDK, or `null` while no `MushiProvider` is mounted.

```ts
import { MushiRN } from '@mushi-mushi/react-native'

MushiRN.getInstance()?.identify(user.id, { email: user.email })
```

### Diagnostics at send time

Attach what your app knows when the reporter presses **Send**: screen load timings, the last errors you logged, the connection. Mushi Mushi reads the function at that moment, so the report shows the app's state when it was sent, not when you last called `setMetadata`.

```tsx
const mushi = useMushi()

useEffect(() => {
  mushi?.setDiagnosticsProvider(() => ({
    screenLoading: loadLog.lines(), // e.g. "plan call budgets: 3114 ms"
    connection: netInfo.type,
  }))
  return () => mushi?.setDiagnosticsProvider(null)
}, [mushi])
```

- The keys merge into the report's metadata. Lines in `screenLoading` or `timings` are triage evidence: a step of 1.5 s or more reads as a slowness symptom even when the description is short.
- The function gets 300 ms. If it is slow or throws, the report is sent without it, never dropped.
- Strings are scrubbed for personal data and the result is capped in size. Keep amounts, names and other personal data out anyway.

### App version

`reports.app_version` comes from the `appVersion` option on `<MushiProvider config>` when you set it. Otherwise it is read from `expo-application` (version and build, e.g. `1.22.59 (1084)`) or `react-native-device-info`. Before 0.25 the SDK fell back to the OS version, so Expo apps without either reported Android's `36`.

### Manual breadcrumbs

```tsx
const sdk = useMushi()

sdk?.addBreadcrumb({
  category: 'user',
  message: 'Opened FX conversion sheet',
  level: 'info',
})

sdk?.setScreen({ name: 'accounts/[id]', route: '/accounts/abc' })
// ^ also emits a navigation breadcrumb → timeline `route` entry
```

---

## Reporter identity contract

Call `identify()` or the web-parity `setUser()` alias whenever auth state changes.
The SDK emits **both** shapes for back-compat:

```tsx
// Canonical (server reads this first)
metadata.user = { id, email, name, provider }

// Legacy flat keys (RN ≤ 0.16)
metadata.userId / userEmail / userName / userProvider
```

Server-side `resolveReporterIdentity()` in the ingest path reads nested **or** flat
keys plus Sentry scope user, then links `reports.reporter_user_id` to `end_users`.
A signed-in Supabase user should never appear as an anonymous token hash on the
report detail page when identity is wired correctly.

```tsx
sdk?.setUser({
  id: session.user.id,
  email: session.user.email,
  name: session.user.user_metadata?.full_name ?? session.user.email?.split('@')[0],
  provider: 'supabase',
})
```

Only a SHA-256 hash of the email is stored at rest; the console shows `name` as the
human-facing reporter label.

---

## End-user progress (in-app inbox)

The bottom sheet (v0.17+) includes **Your reports** and **Community** tabs.
Host apps can also surface the same data on a dedicated screen:

```tsx
import { useMushi } from '@mushi-mushi/react-native'
import { useEffect, useState } from 'react'

function MyReportsScreen() {
  const sdk = useMushi()
  const [reports, setReports] = useState([])
  const [reputation, setReputation] = useState(null)

  useEffect(() => {
    if (!sdk) return
    Promise.all([sdk.listMyReports(), sdk.getReputation()])
      .then(([r, rep]) => { setReports(r); setReputation(rep) })
  }, [sdk])

  return (/* render status pills + points */)
}
```

| Method | Returns |
| ------ | ------- |
| `listMyReports()` | User's submitted reports with status, category, timestamps (`[]` on failure) |
| `loadMyReports()` | Same list, or `null` when it could not be loaded, so you can show an error and Retry |
| `listMyComments(reportId)` | Thread between reporter and admin |
| `replyToReport(reportId, body)` | Post a follow-up from the app |
| `getReputation()` / `getTier()` | Points balance and tier for contribution UI |
| `getHallOfFame(limit?)` | Contributors of this app who said yes to rewards, with tier and points |

One feedback screen can hold it all: your own inbox first, then the points and the
**My reports** list below it.

### A mark for unread answers

A small mark next to your own "Your reports" button tells people that an answer is waiting. `onReporterUpdate` gives you the number:

```tsx
const sdk = useMushi()
const [unread, setUnread] = useState(0)
useEffect(() => sdk?.onReporterUpdate((news) => setUnread(news.unread_total)), [sdk])

return <Button title={unread ? `Your reports (${unread})` : 'Your reports'} onPress={() => sdk?.openMyReports()} />
```

It is called:

- when you subscribe, and when somebody signs in and their reports open;
- each time the app comes back to the front;
- after an answer was read, with the new number;
- with 0 at once on a sign-out, or when another person signs in.

When a request fails, nothing comes: keep the last number. `latest` holds up to three of the newest unread updates.

---

## Identifying users

Call `identify()` inside your auth state listener. On bare React Native this
is typically a Supabase `onAuthStateChange` subscriber; on Expo it's wherever
you consume the session from your auth context.

```tsx filename="navigation/AuthGate.tsx"
import { useMushi } from '@mushi-mushi/react-native'
import { useEffect } from 'react'
import { supabase } from '../lib/supabase'

export function AuthGate({ children }) {
  const sdk = useMushi()

  useEffect(() => {
    const { data: { subscription } } = supabase.auth.onAuthStateChange(
      (_event, session) => {
        if (session?.user) {
          sdk?.setUser({
            id: session.user.id,
            email: session.user.email,
            name: session.user.user_metadata?.full_name,
            provider: 'supabase',
          })
          // equivalent: sdk?.identify(session.user.id, { email, name, provider })
        }
      }
    )
    return () => subscription.unsubscribe()
  }, [sdk])

  return children
}
```

`identify()` is idempotent. Calling it with the same `userId` on each session
restore is safe: the server upserts the `end_users` row and updates
`last_seen_at`.

**Required:** call `sdk?.reset()` when the user signs out, whether you use
`identify()` or `identifyWithToken()`, so the next person on the device never
sees or reuses their reports. `identifyWithToken(null)` is not a sign-out: it
only closes the reports until the same person signs in again (for example
after a failed token refresh). See
[On a shared browser](/security/what-leaves-the-browser#on-a-shared-browser).

---

## Enabling the Rewards program

```tsx filename="App.tsx"
import { MushiProvider } from '@mushi-mushi/react-native'

export default function App() {
  return (
    <MushiProvider
      projectId="YOUR_PROJECT_ID"
      apiKey="YOUR_PUBLIC_API_KEY"
      config={{
        widget: { trigger: 'both' },
        capture: { console: true, network: true },
        rewards: {
          enabled: true,
          trackActivity: true,    // required on React Native: without it no activity is sent
          showInWidget: true,
        },
      }}
    >
      <AuthGate>
        <RootNavigator />
      </AuthGate>
    </MushiProvider>
  )
}
```

On React Native, `trackActivity: true` starts the timer that sends queued
activity (every `flushIntervalMs`, default 5 minutes, minimum 30 seconds). It
does not record anything by itself; activity comes from `recordActivity()`
calls (below).

#### Asking about rewards

The React Native SDK does not ask, and `consentMode` does nothing here. Ask in your app,
then pass the answer once. Before `identify()` it counts for whoever signs in next.
`recordActivity()` records nothing before a
yes. Points for a report a person sends need no yes.

```tsx
sdk?.setRewardsConsent('granted', { textVersion: 'terms-2026-12' })  // the version of the text you showed
sdk?.setRewardsConsent('denied')                                     // stop, and drop what is waiting
```

A yes without `textVersion` does not count. The device keeps the last person's
answer: a yes until they sign out, a no until somebody else answers.

### Wiring screen tracking

Call `setScreen()` on every navigation event. It adds a navigation breadcrumb
for the repro timeline and a page view for [product analytics](/sdks/analytics).
It does not record rewards activity.

```tsx filename="navigation/RootNavigator.tsx"
import { useMushi } from '@mushi-mushi/react-native'
import { NavigationContainer } from '@react-navigation/native'

export function RootNavigator() {
  const sdk = useMushi()

  return (
    <NavigationContainer
      onStateChange={(state) => {
        const routeName = getActiveRouteName(state)
        sdk?.setScreen({ name: routeName })
      }}
    >
      {/* … */}
    </NavigationContainer>
  )
}
```

### Custom activity events

```tsx
import { useMushi } from '@mushi-mushi/react-native'

function LessonScreen({ lessonId }) {
  const sdk = useMushi()

  const onComplete = () => {
    sdk?.recordActivity('lesson_complete', { lessonId })
  }

  return <Button title="Complete" onPress={onComplete} />
}
```

---

## Querying reputation & tier

```tsx
import { useMushi } from '@mushi-mushi/react-native'
import { useEffect, useState } from 'react'

function ProfileBadge() {
  const sdk = useMushi()
  const [tier, setTier] = useState(null)

  useEffect(() => {
    sdk?.getTier().then(setTier)
  }, [sdk])

  if (!tier) return null
  return <Text>{tier.displayName}</Text>
}
```

The `MushiRewardsBadge` component from `mushi-mushi/react` is web-only
(uses `<span>`). On React Native, render tier data from `getTier()` and
`getReputation()` directly using your own `<Text>` / `<View>` elements.
