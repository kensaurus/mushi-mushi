# Bug report widget for Capacitor and Ionic

Source: https://kensaur.us/mushi-mushi/docs/quickstart/capacitor

---
title: Bug report widget for Capacitor and Ionic
description: "Free, open-source bug report widget for Capacitor and Ionic apps: install @mushi-mushi/capacitor for shake-to-report and screenshots on iOS, Android and web."
---

# Bug report widget for Capacitor and Ionic

This page adds a report button to your Capacitor or Ionic app. Your users shake
the phone or tap the button and write one sentence. It works on iOS, Android and
the web.

  The wizard makes two keys (passwords your tools use to talk to Mushi Mushi): an SDK key that can only send reports, which goes in your app, and a CLI key that can also read them, which stays on your computer and also works for the MCP tools in your editor.

## Get your project ID and API key

The SDK needs two values from a Mushi Mushi project.

- **Fastest:** run `npx mushi-mushi` in your app's folder. It signs you in
  through the browser, creates or picks a project, installs the SDK and writes
  both values to `.env.local`.
- **By hand:** [create a free account](https://mushi.kensaur.us/signup?src=quickstart-capacitor)
  (no card) and create a project. The panel that opens shows the **project ID**
  and an **API key** that starts with `mushi_`. Copy the key now: it is shown
  once. You can mint another under **Set up → Make an app key**.
- **Self-hosting?** Your own console gives you the same two values, and your
  app needs [your server's address](/concepts/credentials#api-endpoint) too.

They replace `YOUR_PROJECT_ID` and `YOUR_PUBLIC_API_KEY` in step 2.

## 1. Install

```bash
pnpm add @mushi-mushi/capacitor
npx cap sync
```

## 2. Configure

```ts filename="src/mushi.ts"
import { Mushi } from '@mushi-mushi/capacitor'

await Mushi.configure({
  projectId: 'YOUR_PROJECT_ID',
  apiKey:    'YOUR_PUBLIC_API_KEY',
  triggerMode: 'shake',          // 'shake' | 'button' | 'both' | 'none'
  captureScreenshot: true,
})
```

## 3. Submit a report

```ts
await Mushi.report({
  description: 'Date picker is in UTC, not local',
  category:    'bug',
})
```

  **Coming from Cordova?** Migrate in place to Capacitor first. The
  [Cordova → Capacitor migration guide](/migrations/cordova-to-capacitor)
  shows which plugin replaces which.

  Considering React Native? See the
  [Capacitor → React Native migration guide](/migrations/capacitor-to-react-native)
  for the whole move, step by step.

Everything else is in [`@mushi-mushi/capacitor`](/sdks/capacitor)
(listeners, `setUser`, `setMetadata`, `triggerInset`, `useNativeWidget`).
