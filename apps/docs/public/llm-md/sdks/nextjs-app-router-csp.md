# Next.js App Router + CSP

Source: https://kensaur.us/mushi-mushi/docs/sdks/nextjs-app-router-csp

---
title: Next.js App Router + CSP
description: Mount Mushi Mushi in a Next.js App Router client component and allow its endpoints in your Content-Security-Policy, with a copy-paste CSP allowlist.
---

# Next.js App Router + CSP

  **Coming from the Pages Router?** See the
  [Next.js Pages → App Router migration guide](/migrations/nextjs-pages-to-app-router)
  for the full incremental porting plan, including where to put
  `<MushiProvider>` once you're on the App Router.

Mount Mushi Mushi inside a client component:

```tsx
'use client'

import { useEffect } from 'react'
import { Mushi } from 'mushi-mushi'

export function MushiClient() {
  useEffect(() => {
    Mushi.init({
      projectId: process.env.NEXT_PUBLIC_MUSHI_PROJECT_ID!,
      apiKey: process.env.NEXT_PUBLIC_MUSHI_API_KEY!,
      apiEndpoint: process.env.NEXT_PUBLIC_MUSHI_API_ENDPOINT,
      preset: 'production-calm',
    })
    return () => Mushi.destroy()
  }, [])
  return null
}
```

Add the API host to `connect-src`. If the widget can attach screenshots, keep `img-src data:` too.

```ts
// next.config.ts
const mushiApi = 'https://dxptnwrhwsqckaftyymj.supabase.co'

export default {
  async headers() {
    return [
      {
        source: '/(.*)',
        headers: [
          {
            key: 'Content-Security-Policy',
            value: [
              "default-src 'self'",
              `connect-src 'self' ${mushiApi}`,
              "img-src 'self' data: blob:",
              "style-src 'self' 'unsafe-inline'",
            ].join('; '),
          },
        ],
      },
    ]
  },
}
```

Run `await Mushi.diagnose()` in the browser console if reports are not reaching Mushi Mushi. It checks endpoint reachability, CSP, widget mount state, capture modules, and SDK version.
