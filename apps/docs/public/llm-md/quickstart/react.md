# Bug report widget for Next.js and React

Source: https://kensaur.us/mushi-mushi/docs/quickstart/react

---
title: Bug report widget for Next.js and React
description: "Free, open-source bug report widget for React and Next.js: install mushi-mushi, add your project key, and get a plain-English diagnosis per report."
---

# Bug report widget for Next.js and React

This page adds a report button to a Next.js app or a React app made with Vite. When
something breaks, your users tap it and write one sentence. You get a
screenshot, what the app was doing, and the likely cause in plain English
with a fix your AI editor can apply.

The fastest way is one command in your app's folder, `npx mushi-mushi`. It
gets your keys and installs the package, then prints the code for step 2 for
you to paste. Did you run it already? Go straight to [step 2](#2-wrap-your-app).
The other steps are the same thing by hand.

  The wizard makes two keys (passwords your tools use to talk to Mushi Mushi): an SDK key that can only send reports, which goes in your app, and a CLI key that can also read them, which stays on your computer and also works for the MCP tools in your editor.

## Get your project ID and API key

The package (the SDK) needs two values from your app in Mushi Mushi.

- **Fastest:** run `npx mushi-mushi` in your app's folder. It signs you in
  through the browser, creates or picks a project, installs the SDK and writes
  both values to `.env.local`.
- **By hand:** [create a free account](https://mushi.kensaur.us/signup?src=quickstart-react)
  (no card) and create a project. The panel that opens shows the **project ID**
  and an **API key** that starts with `mushi_`. Copy the key now: it is shown
  once. You can make another under **Set up → Make an app key**.
- **Self-hosting?** Your own console gives you the same two values, and your
  app needs [your server's address](/concepts/credentials#api-endpoint) too.

Put them in `.env.local`. On Next.js the names are `NEXT_PUBLIC_MUSHI_PROJECT_ID` and
`NEXT_PUBLIC_MUSHI_API_KEY`. On Vite they are `VITE_MUSHI_PROJECT_ID` and `VITE_MUSHI_API_KEY`.

  **`.env.local` never reaches your host.** Before you deploy, add the same two
  settings where your site is built: in Vercel, Project → Settings →
  Environment Variables (Production); in Netlify, Project configuration →
  Environment variables. Then redeploy. They are read at build time, so
  without them the report button does not appear on your live site.

## 1. Install

```bash
pnpm add mushi-mushi
# or: npm install mushi-mushi
```

`mushi-mushi` carries the React bindings (`mushi-mushi/react`), the web SDK and
the core types, so you only need this one dependency.

**You'll see:** `mushi-mushi` in the `dependencies` of your `package.json`.

## 2. Wrap your app

### Next.js App Router

Two files, and you need both. Does your app keep its code in a `src` folder? Then they are
`src/app/providers.tsx` and `src/app/layout.tsx`. An older app with a `pages` folder has no layout:
put `<MushiProvider>` around `<Component>` in `pages/_app.tsx` instead.

First, make this file. It is a client component, because `<MushiProvider>` uses React context:

```tsx filename="app/providers.tsx"
'use client'
import { MushiProvider } from 'mushi-mushi/react'

export function Providers({ children }: { children: React.ReactNode }) {
  return (
    <MushiProvider
      config={{
        projectId: process.env.NEXT_PUBLIC_MUSHI_PROJECT_ID!,
        apiKey: process.env.NEXT_PUBLIC_MUSHI_API_KEY!,
      }}
    >
      {children}
    </MushiProvider>
  )
}
```

Then open the layout you already have and put `<Providers>` around `{children}`. Keep the rest of
the file as it is:

```tsx filename="app/layout.tsx"
import { Providers } from './providers'

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <Providers>{children}</Providers>
      </body>
    </html>
  )
}
```

`npx mushi-mushi` does not change these files for you. From version 0.57.0 of the CLI it prints
both, with the paths of your app, and its checklist ticks the code only when a layout (or
`pages/_app`) really uses the first file. Until then the line says "added, not yet used", and
there is no button.

Keep callbacks such as `beforeSend` inside `providers.tsx`, because a Server
Component cannot pass functions to a client one.

### React with Vite

```tsx filename="src/main.tsx"
import { createRoot } from 'react-dom/client'
import { MushiProvider } from 'mushi-mushi/react'
import { App } from './App'

createRoot(document.getElementById('root')!).render(
  <MushiProvider
    config={{
      projectId: import.meta.env.VITE_MUSHI_PROJECT_ID,
      apiKey: import.meta.env.VITE_MUSHI_API_KEY,
    }}
  >
    <App />
  </MushiProvider>,
)
```

**You'll see:** a small report button in the corner of your app after you start it again.

  The key in this code is meant to be public. It can send reports, but it can't
  open your list of bugs. Never put a different key here, such as one for an AI
  editor.

## 3. Send reports from your own code (optional)

The button is enough for most apps. To send a report from your code too, use this
hook in any component inside the provider:

```tsx filename="src/components/CrashFallback.tsx"
import { useMushiSdk } from 'mushi-mushi/react'

export function CrashFallback({ error }: { error: Error }) {
  const mushi = useMushiSdk()
  return (
    <div role="alert">
      <p>Something broke.</p>
      <button onClick={() => void mushi?.captureException(error, { severity: 'high' })}>
        Send a bug report
      </button>
    </div>
  )
}
```

`useMushiSdk()` returns `null` until the provider has initialised, hence the
`?.`. To open the report widget from a button instead, use
`const { report } = useMushi()` and call `report()`.

## 4. Check that it works

Tap the report button in your app and write one sentence. Then open the console at [mushi.kensaur.us](https://mushi.kensaur.us) (or your self-hosted
instance).

**You'll see:** your report in the menu under **Catch**, then **Bugs**, within seconds, and its plain-English diagnosis shortly after.

A one-sentence test report gets a thin diagnosis. For a real one, bring in a
bug you already know about: see
[Sentry issues already open](/sdks/cli#sentry-issues-already-open).
A diagnosis that names your files needs your GitHub repository connected on
the console's **Connect** page.

With the code above, Mushi Mushi counts visits. Say so in your privacy page, or turn it off with
`analytics: { enabled: false }` ([what is sent](/security/what-leaves-the-browser#without-a-report)).
The setup command `npx mushi-mushi` asks you first. With `--yes` it asks nothing and leaves visits off.

## Try it live

  **Coming from Create React App?** Migrate to Vite first: see
  the [CRA → Vite migration guide](/migrations/cra-to-vite). All Mushi Mushi React
  examples here assume Vite + React 19.

## Next steps

- [Read the report and fix the bug](/quickstart#read-why-it-broke)
- [Concepts → Classification pipeline](/concepts/classification)
- [SDK reference → mushi-mushi/react](/sdks/react)
- [Plugins → Receive a webhook in your own service](/plugins/building)
