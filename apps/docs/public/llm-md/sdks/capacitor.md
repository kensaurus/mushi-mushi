# @mushi-mushi/capacitor

Source: https://kensaur.us/mushi-mushi/docs/sdks/capacitor

---
title: '@mushi-mushi/capacitor'
description: Reference for @mushi-mushi/capacitor, Mushi Mushi for Ionic and Capacitor on iOS, Android and web. configure, report, listeners, setUser and widget options.
---

# `@mushi-mushi/capacitor`

The Mushi Mushi Capacitor plugin for Ionic and Capacitor apps (`@capacitor/core` 6 or later). The web fallback uses
`@mushi-mushi/core` so the plugin works in WebView previews; native iOS and
Android delegate to the standalone Mushi Mushi SDKs so a hybrid app gets the same
shake-to-report and screenshot UX as a pure-native app.

## Install

```bash
npm install @mushi-mushi/capacitor
npx cap sync
```

## Configure

```ts
import { Mushi } from '@mushi-mushi/capacitor'

await Mushi.configure({
  projectId: 'YOUR_PROJECT_ID',
  apiKey:    'YOUR_PUBLIC_API_KEY',
  // Optional. iOS, Android and the web fallback all default to the hosted
  // Mushi Mushi API; set it only for a self-hosted deployment.
  endpoint:  'https://dxptnwrhwsqckaftyymj.supabase.co/functions/v1/api',

  triggerMode: 'shake',         // default; 'shake' | 'button' | 'both' | 'none'
  captureScreenshot: true,      // the native sheet's screenshot, shown with Remove
  triggerInsetPreset: 'tabBarSafe',  // or 'dockSafe'
  // useNativeWidget: true       // present the native iOS/Android bottom sheet
})
```

Full config options are documented in [`MushiCapacitorPluginConfig`](https://github.com/kensaurus/mushi-mushi/blob/master/packages/capacitor/src/definitions.ts).

## Submit a report

```ts
await Mushi.report({
  description: 'Lesson screen renders blank after deep link',
  category:    'bug',
  metadata:    { lessonId: 'l_42' },
})
```

`report()` sends a screenshot only when you pass one, so the reporter always
sees it first. Take it before your form opens, show it there with a way to
remove it, and pass what they keep:

```ts
const { image } = await Mushi.captureScreenshot() // before the form covers the screen
// ...show `image` in your form; set it to null if the reporter removes it
await Mushi.report({ description, category: 'bug', ...(image ? { screenshot: image } : {}) })
```

Before 1.2.0, `report()` on iOS and Android captured a screenshot at submit
without showing it.

On iOS and Android, `captureScreenshot()` is a picture of the native window,
so typed form values are **not** masked the way the browser SDK masks them.
Take the screenshot only on screens without personal data, or leave
`captureScreenshot` off, and keep the preview with Remove.

## Programmatic widget + listeners

```ts
await Mushi.showWidget({ category: 'visual' })
await Mushi.flushQueue()
await Mushi.setUser({ user: { id: 'u_42', email: 'me@example.com' } }) // { user: null } on logout
await Mushi.setMetadata({ key: 'build', value: '2026.4.29' })

const sub = await Mushi.addListener('reportSubmitted', (e) => {
  console.log('Report accepted:', e)
})
```

## Calls that work only in the browser

`identifyWithToken()`, `listMyReports()`, `listMyComments()`, `replyToReport()` and
`reopenReport()` exist only in the web fallback. On iOS and Android they reject, so
check `Capacitor.isNativePlatform()` before you call them. To name the person on a
phone, use `setUser()`.

## Position the trigger above your tab bar / dock

Use a preset (`triggerInsetPreset: 'tabBarSafe'` for a 72 dp lift, or
`'dockSafe'` for a 96 dp lift) or pass your own offsets. With neither, the
button sits 96 from the bottom and 20 from the side. The side key is
`trailing` / `leading` on iOS and `end` / `start` on Android, so set both
for a cross-platform app:

```ts
await Mushi.configure({
  /* ... */
  triggerInset: { bottom: 88, trailing: 16, end: 16 },
})
```

  Considering a move to React Native? The
  [Capacitor → React Native migration guide](/migrations/capacitor-to-react-native)
  covers the plugin map, the API mapping (`Mushi.configure` → `<MushiProvider>`,
  `Mushi.report` → `useMushiReport()`), CI/CD on GitHub Actions + Fastlane,
  and how to keep the same Mushi Mushi project / API key across both clients during
  the cutover.

See [Quickstart → Capacitor](/quickstart/capacitor) for the end-to-end setup,
and [Capacitor bottom-dock notes](/sdks/capacitor-bottom-dock) for native shell
integration tips.
