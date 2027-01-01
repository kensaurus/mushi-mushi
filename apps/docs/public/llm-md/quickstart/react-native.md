# Bug report widget for React Native and Expo

Source: https://kensaur.us/mushi-mushi/docs/quickstart/react-native

---
title: Bug report widget for React Native and Expo
description: "Free, open-source bug report widget for React Native and Expo: shake to report, a floating bug button, then a plain-English diagnosis of each report."
---

# Bug report widget for React Native and Expo

This page adds a bug button to your iOS or Android app. Your users tap it or shake
the phone and write one sentence.

  The wizard makes two keys (passwords your tools use to talk to Mushi Mushi): an SDK key that can only send reports, which goes in your app, and a CLI key that can also read them, which stays on your computer and also works for the MCP tools in your editor.

It works with **Expo** (with a dev client, or bare) and with the **React Native
CLI**. You need React Native **0.72** or newer. We recommend **0.82** or newer with
the New Architecture.

## Get your project ID and API key

The SDK needs two values from a Mushi Mushi project.

- **Fastest:** run `npx mushi-mushi` in your app's folder. It signs you in
  through the browser, creates or picks a project, installs the SDK and writes
  both values to `.env.local`.
- **By hand:** [create a free account](https://mushi.kensaur.us/signup?src=quickstart-react-native)
  (no card) and create a project. The panel that opens shows the **project ID**
  and an **API key** that starts with `mushi_`. Copy the key now: it is shown
  once. You can mint another under **Set up → Make an app key**.
- **Self-hosting?** Your own console gives you the same two values, and your
  app needs [your server's address](/concepts/credentials#api-endpoint) too.

They replace `YOUR_PROJECT_ID` and `YOUR_PUBLIC_API_KEY` in step 2. On Expo the
wizard names them `EXPO_PUBLIC_MUSHI_PROJECT_ID` and `EXPO_PUBLIC_MUSHI_API_KEY`.

## 1. Install

```bash
# React Native CLI
npm install @mushi-mushi/react-native @react-native-async-storage/async-storage
cd ios && bundle exec pod install && cd ..

# Expo
npx expo install @mushi-mushi/react-native @react-native-async-storage/async-storage
```

To enable **shake-to-report**, also install `expo-sensors`. On a bare RN CLI
project, wire up Expo modules first (one-time):

```bash
# Bare RN CLI only — Expo apps already have this
npx install-expo-modules@latest
npm install expo-sensors
cd ios && bundle exec pod install && cd ..

# Expo
npx expo install expo-sensors
```

## 2. Mount the provider

With Expo Router there is no `App.tsx`: put the provider around what `app/_layout.tsx` returns.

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

`<MushiProvider>` mounts the floating bug button automatically (unless you
set `trigger: 'manual'`), opens the bottom-sheet report form on tap or
shake, and attaches the last 100 console logs and last 50 network requests
to every report.

### Optional native modules

Three packages are optional. The SDK picks each one up when it is installed:

| Package | What it adds |
| --- | --- |
| `expo-sensors` | Shake to report |
| `react-native-view-shot` | A screenshot attached to the report |
| `@react-native-community/netinfo` | Queued reports resend as soon as the network is back |

The SDK loads them with a plain `require()` inside `try/catch`, which Metro
treats as optional (`transformer.allowOptionalDependencies`, on in Expo and
React Native's default Metro config). If your Metro config turns that off, or
you would rather the SDK never load anything itself, pass the modules in:

```tsx filename="App.tsx"
import type { ReactNode } from 'react'
import { MushiProvider } from '@mushi-mushi/react-native'
import NetInfo from '@react-native-community/netinfo'
import * as ViewShot from 'react-native-view-shot'
import * as ExpoSensors from 'expo-sensors'

export function AppWithMushi({ children }: { children: ReactNode }) {
  return (
    <MushiProvider
      projectId="YOUR_PROJECT_ID"
      apiKey="YOUR_PUBLIC_API_KEY"
      netInfo={NetInfo}
      viewShot={ViewShot}
      expoSensors={ExpoSensors}
    >
      {children}
    </MushiProvider>
  )
}
```

A module you pass in always wins. Versions 0.21–0.23 needed a postinstall
patch for these (`__require` errors in Metro); releases with this fix need none.

## 3. Verify

Run your app on a simulator or a device, tap the bug button, type a
description, and submit. The report should appear in the Mushi Mushi admin console
within a couple of seconds, showing the SDK that sent it
(`@mushi-mushi/react-native` and its version).

If nothing arrives:

- Confirm `apiKey` is a Mushi Mushi project key (it starts with `mushi_`, like every
  Mushi Mushi key) with the `report:write` scope, not the Supabase service-role key.
- Confirm `<MushiProvider>` is at the **root** of the component tree, above
  any `NavigationContainer`.
- iOS release builds must use HTTPS for the Mushi Mushi endpoint (the default).

  Pure-native shells should use the [iOS](/quickstart/ios) or
  [Android](/quickstart/android) SDKs directly. Capacitor / Ionic apps have
  their own [plugin](/quickstart/capacitor); a step-by-step
  [Capacitor → React Native migration guide](/migrations/capacitor-to-react-native)
  covers porting an existing Capacitor app.

With the code above, Mushi Mushi counts visits. Say so in your privacy page, or turn it off with
`analytics: { enabled: false }` ([what is sent](/security/what-leaves-the-browser#without-a-report)).
The setup command `npx mushi-mushi` asks you first. With `--yes` it asks nothing and leaves visits off.

## If people sign in to your app

Call `sdk?.identify(user.id)` (or `identifyWithToken(token)`) after sign-in,
and **`sdk?.reset()` on sign-out**. The reset is required: it is how the next
person on the same device starts with none of the last person's reports. See
[Identifying users](/sdks/react-native#identifying-users).
