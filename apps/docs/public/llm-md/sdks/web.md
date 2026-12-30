# JavaScript bug reporting SDK for the browser

Source: https://kensaur.us/mushi-mushi/docs/sdks/web

---
title: JavaScript bug reporting SDK for the browser
description: Reference for mushi-mushi, the Mushi Mushi browser SDK. Screenshots, console and network capture, the Shadow DOM widget, sampling, beforeSend and privacy.
---

# `mushi-mushi`

The Mushi Mushi browser SDK: screenshots, console logs, network breadcrumbs, and a
report widget in a Shadow DOM so your CSS never leaks in or out.

  **Migrating from another bug-capture tool?** We have step-by-step guides
  for [Instabug / Luciq](/migrations/instabug-to-mushi),
  [Shake](/migrations/shake-to-mushi),
  [LogRocket Feedback](/migrations/logrocket-feedback-to-mushi),
  [BugHerd](/migrations/bugherd-to-mushi), and
  [Pendo Feedback](/migrations/pendo-feedback-to-mushi). Each maps the
  competitor's API to the Mushi Mushi equivalent and includes an interactive
  checklist.

See [Quickstart → Vanilla JS](/quickstart/web) for setup. The project ID and
API key come from a Mushi Mushi project:
[create a free account](https://mushi.kensaur.us/signup?src=sdk-web)
(no card) to get both. Notable extras:

- **XHR + fetch network capture.** The SDK patches both `XMLHttpRequest` and
  `window.fetch` globally at `init()`. Every network request (including legacy
  jQuery/axios XHR calls) is captured as a `MushiNetworkEntry` and appears in
  the Network breadcrumbs tab. Calling `destroy()` removes the patches; if
  another APM tool (Sentry, Datadog) has since wrapped the same globals, the
  SDK detects the unsafe state and leaves the native references alone.
- **`runtimeConfig: 'auto'`** fetches console settings from `GET /v1/sdk/config`
  and merges them over host init. Host-wired banner and capture flags win over
  console defaults. See [Runtime config](/concepts/runtime-config).
- **`proactive: { rageClick, errorBoundary, longTask, apiCascade, pageDwell, firstSession, cooldown }`**:
  friction detectors that open the reporter contextually (rage clicks, error
  boundaries, long tasks, API cascades, page dwell, first session). Subscribe
  with `mushi.on('proactive:triggered', ({ data }) => …)` (`proactive:dismissed`
  fires on close) and cap frequency with `cooldown`. A rage click is three quick
  clicks on one element; clicks a person repeats on purpose do not count: selecting
  text, tapping while a list scrolls, number steppers and their +/− buttons, and
  play or pause buttons.
- **`beforeSend((report) => report | null)`**: last-mile transform after
  built-in PII scrub. Return `null` to drop the report client-side. Prefer
  this over the deprecated `beforeSendFeedback` (feedback-only).
- **`sampleRate` / `replaySampleRate`**: probabilistic gates for automatic
  error reports and session replay (see below). User-initiated feedback is
  never sampled out.
- **Built-in PII scrubber**: always on; masks emails, phones, SSNs,
  credit-card-shaped strings, JWTs and vendor API keys (see the
  [pattern table](/sdks/core#pii-scrubbing-utilities-127)). It has no init option. To remove
  anything else, edit or drop the report in `beforeSend`.

---

## Sampling & `beforeSend`

High-traffic apps can thin automatic capture without turning off the widget:

```typescript
Mushi.init({
  projectId: '00000000-0000-0000-0000-000000000000',
  apiKey: 'mushi_xxxxxxxxxxxxxxxxxxxxxxxxxxxx',
  // Automatic (non-user) error reports only — feedback always sends
  sampleRate: 0.1,
  // Session replay: decision once at init; sampled-out sessions never load rrweb
  replaySampleRate: 0.2,
  beforeSend: (report) => {
    if (report.description?.includes('internal-only')) return null
    return report
  },
})
```

| Option | Default | Applies to |
| --- | --- | --- |
| `sampleRate` | `1` | Automatic error/exception reports. Range `0`–`1`. |
| `replaySampleRate` | `1` | Whether this session records replay. Independent of `sampleRate`. |
| `beforeSend` | — | Every report type after PII scrub. Async OK. |
| `beforeSendFeedback` | — | **Deprecated.** Feedback-only; ignored when `beforeSend` is set. |

Types live on `MushiConfig` in `mushi-mushi/core`.

---

## Screenshot preview & consent (1.19+)

The reporter sees every screenshot before it is sent: a **visible preview** of
the image, **Mark up** to blur parts of it, **Remove**, and an optional
**privacy caption**. When the screenshot is taken depends on
`capture.screenshot`:

| Value | Taken |
| --- | --- |
| not set | Only when the reporter presses the camera button |
| `'on-report'` | When the reporter presses **Send**. The report stays open with the preview and two buttons: **Send with picture** and **Send without it** (1.38+; earlier versions sent it unseen) |
| `'auto'` | When the report opens |
| `'off'` | Never; the camera button is hidden |

A screenshot the reporter removed is never taken again for that report (1.38+).
What else a report carries, and how to keep private areas out of it:
[What leaves the browser](/security/what-leaves-the-browser).

```typescript
Mushi.init({
  projectId: '00000000-0000-0000-0000-000000000000', // UUID from Manage apps
  apiKey: 'mushi_xxxxxxxxxxxxxxxxxxxxxxxxxxxx',        // report:write key
  widget: {
    // true  → localized default caption (en/es/ja/th/zh)
    // string → your compliance copy verbatim
    // false → hide caption (preview + Remove still show)
    screenshotSensitiveHint: true,
  },
  capture: { screenshot: 'on-report' },
})
```

Tune the caption from the admin console (**Connect → Report button →
Customize the report button → Privacy caption on screenshot preview**) without rebuilding. It travels in `GET /v1/sdk/config` under
`widget.screenshotSensitiveHint`.

The preview stays in sync if the reporter uses **Mark up** (highlight, blur, arrow).
Keep `img-src data:` in your CSP when using screenshots on locked-down pages.
See the [Next.js App Router + CSP recipe](/sdks/nextjs-app-router-csp).

Maintainer deep-dive:
[SDK_SCREENSHOT_PREVIEW.md](https://github.com/kensaurus/mushi-mushi/blob/master/docs/SDK_SCREENSHOT_PREVIEW.md)

---

## Runtime config merge (Jul 2026+)

When `runtimeConfig` is `'auto'`, the SDK merges console settings from
`GET /v1/sdk/config` over your `init()` config. Explicit host wiring wins: if
you set `widget: { trigger: 'banner' }`, a console default of `launcher: 'auto'`
no longer hides the banner.

Capture flags merge key-by-key: only values the console explicitly configured
replace host values. Unconfigured console defaults are omitted so they cannot
clobber host init.

See [Runtime config](/concepts/runtime-config) for the setup default and
troubleshooting table. Maintainer deep-dive:
[SDK_RUNTIME_CONFIG.md](https://github.com/kensaurus/mushi-mushi/blob/master/docs/SDK_RUNTIME_CONFIG.md).

---

## Diagnostics at send time

`setDiagnosticsProvider` attaches what your app knows when the reporter presses **Send** (load timings, recent errors, feature flags). The function runs at that moment, gets 300 ms, and is never allowed to block or drop the report.

```ts
mushi.setDiagnosticsProvider(() => ({
  timings: { feed: performance.now() - feedStart },
  flags: currentFlags(),
}))
```

The keys merge into the report's metadata. `screenLoading` / `timings` lines are triage evidence: a step of 1.5 s or more reads as slowness even when the description is short. Strings are scrubbed for personal data and the result is size-capped; keep personal data out anyway. Pass `null` to remove the provider.

## Capture availability & errors

Screenshot and element-picker buttons hide when that capture mode is unavailable
(permission denied, unsupported browser, or disabled in config). When capture
fails at runtime, the widget shows a short inline error instead of a dead button.
The SDK sets this availability itself; there is no public method to call.

---

## Description draft persistence

Typed report text (description, email, follow-up reply) survives background panel
re-renders, for example when runtime config refreshes or the route changes.

The words in the report form also come back after a reload, in the same tab, for
up to an hour. They follow the rules of a report saved offline:

- They stay in that tab (`sessionStorage`) and are never sent before **Send**. A
  new tab starts empty, so the next person on a shared computer does not find them.
- Email addresses and other personal data are masked first, so a restored text can
  show such a mask.
- They are encrypted. Where the browser cannot encrypt, or with
  `offline: { enabled: false }`, nothing is kept.
- They are deleted once the report is sent or saved, when the form is closed,
  when the person signs out, when the tab is closed, and after an hour.

Only the words are kept: not a screenshot, the type or a chosen answer.

---

## Identifying users & the Rewards program

Call `identify()` as soon as your auth state resolves. The SDK links all
subsequent reports and activity events to that user identity server-side.

```typescript
// On login / auth state change
const { user } = await supabase.auth.getUser()
if (user) {
  mushi.identify(user.id, {
    email: user.email,
    name: user.user_metadata?.full_name,
    provider: 'supabase',
  })
}
```

`identify()` is idempotent: calling it again with the same `userId` and traits
does nothing, and calling it with new traits updates them. Calling it with a
different `userId` starts a new reporter on this browser.

**Required:** call `mushi.reset()` when the user signs out, whether you use
`identify()` or `identifyWithToken()`, so the next person on the same browser
never sees or reuses their reports. `identifyWithToken(null)` is not a
sign-out: it only closes the reports until the same person signs in again
(for example after a failed token refresh). See
[On a shared browser](/security/what-leaves-the-browser#on-a-shared-browser).

### Enabling the Rewards program

Add a `rewards` block to your `init()` config:

```typescript
import { Mushi } from 'mushi-mushi'

const mushi = Mushi.init({
  projectId: 'YOUR_PROJECT_ID',
  apiKey: 'YOUR_API_KEY',
  rewards: {
    enabled: true,
    trackActivity: true,        // auto-capture first route visits and [data-testid] clicks
    consentMode: 'explicit',    // 'explicit': the SDK asks | 'auto': your app asks
    showInWidget: true,         // show tier + points in the bug-report widget
    flushIntervalMs: 300_000,   // how often to POST activity (min 30s)
  },
})
```

`trackActivity: true` automatically captures:

| Action | Trigger |
|--------|---------|
| `screen_view_unique_per_day` | First visit to each route during the page session (`history.pushState`, `popstate`, or a DOM change under `<main>`). Despite the name, the SDK remembers visited routes in memory only, so a reload counts them again |
| `element_selected` | Clicks on `[data-testid]` elements |

With rewards enabled, the SDK also records `session_minute` once a minute
while the page is open (up to 60 minutes a day), whether or not
`trackActivity` is on. None of this is recorded before the person's yes and
`identify()`. Points for a report they send need no yes.

#### Asking for consent and taking it back

With `consentMode: 'explicit'` a small question appears after `identify()`, in the
widget's language and next to the launcher. If it would cover one of your page's
buttons or links it moves to the other edge, or waits until there is room. It asks
once and remembers a no as well as a yes. Closing it with Escape is not an answer.

To ask in your own words, set `consentMode: 'auto'`. The SDK then asks nothing and
records nothing until you pass a yes with the version of the text you showed, up to 64
characters. Change the version when you change the text.

```typescript
mushi.setRewardsConsent('denied')   // stop: drops what is waiting, records nothing more
mushi.setRewardsConsent('granted', { textVersion: 'terms-2026-12' })  // start: a yes needs the version of your text
mushi.setRewardsConsent('ask')      // show the question again to a signed-in person
```

`'denied'` does not delete what was recorded before. For that, see the
[erasure endpoint](/admin/rewards). A yes is forgotten in that browser when the person
signs out; a no is kept, without their id.

For custom actions:

```typescript
mushi.recordActivity('lesson_complete', { lessonId: 'l_123', score: 0.9 })
```

### Querying points & tier

```typescript
// Current user's points
const points = await mushi.getReputation()
// → { totalPoints, points30d, reputation, confirmedBugs, totalReports }

// Current tier
const tier = await mushi.getTier()
// → { id, slug, displayName, pointsThreshold, perks } | null
```

See [Concepts → Rewards & contributor identity](/concepts/rewards) for the
full data model, anti-gaming integration, and webhook reference.

## Reporter API

Let reporters see and follow up on their own submissions without a login. Every
method is keyed to the persistent anonymous `reporterToken` the SDK stores in
`localStorage`, so no auth wiring is required.

```typescript
// The reporter's own report history (newest first)
const reports = await mushi.listMyReports()
// → MushiReporterReport[]  (each carries `unread_count` for a badge)

// The comment thread on one of their reports
const comments = await mushi.listMyComments(reportId)
// → MushiReporterComment[]  (their comments + team replies)

// Post a follow-up comment on their own report
const comment = await mushi.replyToReport(reportId, 'Still happening on iOS 18')
// → MushiReporterComment | null

// Contributors of this app who said yes to rewards
const leaders = await mushi.getHallOfFame(10)
// → MushiHallOfFameEntry[]  (display_name, tier_name, points_30d, total_points)
```

All four methods fail soft: they return `[]` / `null` (never throw) when the
network is down or no reporter token exists yet, so they're safe to call on
first render.

### Your own form

To keep your own form, send what people wrote with `captureEvent`. Pass their choice as `userCategory` (any word of yours, such as `'feature'`) and a picture as `screenshotDataUrl`. A picture that is too large stays behind and the words still go. `userCategory` also says that a person wrote the report, so this browser looks for a reply and shows the notice. Leave it out for reports your code sends by itself.

```typescript
await mushi.captureEvent({ description: text, userCategory: 'feature', screenshotDataUrl })
```

### A mark for unread answers

A small mark next to your own "Your reports" button tells people that an answer is waiting. `onReporterUpdate` gives you the number:

```typescript
const mark = document.querySelector('#reports-mark')
const stop = mushi.onReporterUpdate(({ unread_total }) => {
  mark.textContent = unread_total ? String(unread_total) : ''
})
// stop() when the button goes away
```

It is called:

- when you subscribe, and when somebody signs in and their reports open;
- when the person comes back to the tab, and every 5 minutes while the page is visible, if this browser has sent a report or knows that the person has one;
- after an answer was read, with the new number;
- with 0 at once on a sign-out, or when another person signs in.

When a request fails, nothing comes: keep the last number. `latest` holds up to three of the newest unread updates.

### React

The same methods are exposed on the `useMushi()` hook, memoised so they're
stable across renders:

```tsx
import { useMushi } from 'mushi-mushi/react'

function MyReports() {
  const { listMyReports, replyToReport } = useMushi()
  // ... call inside an effect or event handler
}
```

`useMushi()` returns no-op fallbacks (`() => Promise.resolve([])`) before the
SDK finishes initialising, so you never need to null-check the instance.

---

## Hash-routed SPAs (e.g. React Router `<HashRouter>`, Backbone, legacy apps)

Hash-routed SPAs navigate via `location.hash` changes (`#/login`, `#/article/my-post`).
The Mushi Mushi web SDK subscribes to `hashchange` automatically, so every navigation is
captured as a timeline entry. To group parametric routes in the **Inventory**,
supply `/#/`-prefixed route templates:

```typescript
Mushi.init({
  projectId: 'YOUR_PROJECT_ID',
  apiKey: 'YOUR_API_KEY',
  capture: {
    discoverInventory: {
      enabled: true,
      routeTemplates: [
        '/#/article/[slug]',   // matches #/article/my-post → /#/article/[slug]
        '/#/profile/[username]',
      ],
    },
  },
})
```

**Why the `/#/` prefix?** Hash fragments are not part of the pathname.
When a hash route is present Mushi Mushi stores `'/#' + hashPath` (the pathname is
dropped); otherwise it stores the plain pathname. History-based routes
(`/article/[slug]`) and hash routes (`/#/article/[slug]`) therefore stay
distinct in the Inventory and can be monitored independently.

**Filter params** (e.g. `#/?tag=elixir&offset=10`) are stripped before the route
template is matched; only the path segment after `#/` is matched.

**Without templates**, every unique hash path becomes its own Inventory row.
For slug-heavy apps (articles, profiles, products) this inflates the Inventory;
route templates collapse them to a manageable list.

**`mushi doctor --host-app`** detects hash-router usage in your source files and
warns when `/#/` route templates are missing from your Mushi Mushi init call.
