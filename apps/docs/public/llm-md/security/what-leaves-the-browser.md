# What leaves the browser

Source: https://kensaur.us/mushi-mushi/docs/security/what-leaves-the-browser

---
title: What leaves the browser
description: What the Mushi Mushi SDK sends with a bug report and without one, where each part is filtered, and how to turn each part off.
---

# What leaves the browser

> **Scenario:** You run a members-only community. Before you put the report widget on private group pages, you want to know what a report can carry and where it gets filtered.

All filtering happens **in the browser, before the report is sent**. The model you choose, hosted or local, only ever sees what already left. Anything the browser lets through is stored in your database.

## What a report carries

| Part | What is sent | Filtered in the browser |
| --- | --- | --- |
| **Description** | What the reporter typed | Pattern scrubber (below), before and after your `beforeSend` |
| **Screenshot** | An image of the page, only when one is attached | Redaction by selector before any pixel exists; the reporter reviews it (below) |
| **Page address** | The address of the page, and of the page before it | Values of parameters with sensitive names (`token`, `code`, `email`, `session`, `auth`, `key`, …) are replaced, after a `?` and in a `#name=value` ending; an email, a JWT or a key in the path is replaced, while IDs stay; the rest goes through the pattern scrubber |
| **Clicks** | For recent clicks: the element's tag, id and up to 80 characters of its text | No text at all from inside (or around) a private area; the rest goes through the pattern scrubber |
| **Console** | The last 50 `log`/`info`/`warn`/`error`/`debug` lines, each cut to 500 characters | Pattern scrubber |
| **Network** | Method, URL, status and timing of recent requests | Never reads request or response **bodies** or **headers**. Query values with sensitive names (`token`, `code`, `email`, `session`, `auth`, `key`, …) are replaced |
| **Breadcrumbs and tags** | Route changes, console lines, and your own breadcrumbs and tags | Pattern scrubber. It finds emails and known key formats, not a random token, so keep those out of tags |
| **Selected element** | Tag name, id, class, XPath and up to 200 characters of its text, when the reporter points at one | No text at all from inside (or around) a private area; the rest goes through the pattern scrubber |
| **Replay** | Off unless you turn it on | `rrweb` masks all text and inputs, and blocks private areas, their images and canvases included; `lite` records only the tag and test id of clicks, and no test id from a private area |

Your own `metadata` goes through the pattern scrubber too, except who the report is about (`user`, `userId`, `userEmail`, `userName`), which you set on purpose.

The server checks page addresses, clicks, text fields, metadata and the page inventory again when it stores them, so apps on an older SDK version are covered too.

A **private area** is anything marked `data-mushi-private`, and anything your `redactSelectors`, `maskSelectors` or `blockSelectors` match. The older `data-private`, `data-mushi-mask` and `data-mushi-redact` mean the same and keep working. Your lists only add to this; none can make a marked area public.

**Page inventory** (`discoverInventory`, off unless you turn it on; sent [without a report](#without-a-report)) sends the page's route, the names (not the values) of its address parameters, its test ids and request paths, and a summary of up to 200 characters from its `<h1>`, `<title>` or `<main>`. No text and no test id from a private area; the title, the summary and the paths go through the pattern scrubber.

## Without a report

Mushi Mushi counts visits, also from people who never file a report. This is on by default when you add the code by hand. The setup command `npx mushi-mushi` asks you first. With `--yes`, as an AI editor runs it, it asks nothing and writes `trackSessions: 'on-demand'` into a new app: no visits are sent until you start a recording. If you count visits, say so in your privacy page. To turn them off:

```ts
Mushi.init({ projectId: '…', apiKey: '…', analytics: { enabled: false } })
```

Or without a release: in the console, open **Manage apps**, then the app, and switch **Count visits** off. The server then stores no visits, page views, product events or found pages, whatever SDK version the app runs, and newer SDKs stop sending them. On somebody's very first page the SDK may still send its start call before it has read the switch; the server throws it away. Bug reports and rewards stay as they are.

| Call | On by default | What it carries | How often | What stops it |
| --- | --- | --- | --- | --- |
| **Visits** (`/v1/sdk/session`) | Yes | A random visit ID, the reporter token, the page path without its query, the site the visitor came from (its origin only), the browser type, page and rage-click counts, load times | At the start, on each new page, once a minute while the page is visible, and at the end | `analytics.enabled: false`, `trackSessions: false`, `trackSessions: 'on-demand'` while you record nothing (React Native: from version 0.29.0), Do Not Track, Global Privacy Control, missing consent, **Count visits** off |
| **Product events** (`/v1/sdk/events`) | Only when you call `identify()` or `track()` | A random browser ID, the visit ID, the page path, and what you pass: the event's properties; the user ID and every trait, email and name included | At once for `identify()`, within 5 seconds for `track()` | `analytics.enabled: false`, Do Not Track, Global Privacy Control, missing consent, **Count visits** off. **Not** `trackSessions: false` |
| **Page inventory** (`/v1/sdk/discovery`) | No | See above, and a one-way hash of the user ID or visit ID | Once a minute per page at most | Leave `capture.discoverInventory` off, Do Not Track, Global Privacy Control, missing consent, **Count visits** off. **Not** `analytics.enabled: false` or `trackSessions: false` |
| **Rewards activity** (`/v1/sdk/activity`) | No | The user ID, email and name from `identify()`, and what they did: minutes on the page and, with `trackActivity`, pages opened and `[data-testid]` elements clicked | Every 5 minutes, only after the person's yes | No yes, or leave `rewards` off. The `analytics` settings, **Count visits** and the browser's signals do **not** stop it |
| **Rewards answer** (`/v1/sdk/me/consent`) | No | The user ID, yes or no, and the version of the text they answered | Once per answer, and only with proof of who the person is | Leave `rewards` off |

The SDK also asks for its settings and its latest version when a page loads. It checks for replies only in a browser that has sent a report, or where the person opened **Your reports** and one was listed. Signing in alone asks for nothing.

- **Consent.** With `analytics: { consent: 'required' }` no visit, event or page inventory is sent until you call `setConsent('granted')`. `setConsent('denied')` stops them at once.
- **identify().** The user ID and traits go to the Mushi Mushi server as you wrote them; they do not pass the pattern scrubber. It keeps the ID, the name, a hash of the email, and other plain traits. Pass only what you need.
- **Signed identity.** If you use `identifyWithToken()`, the token you signed goes along with reports, the person's own reports and replies, rewards, the assistant, and the start and pages of a visit if you count visits. It carries what you put in it. Only `sub` (the account ID) and `exp` are needed: leave `email` and `name` out if you don't want them sent. Before `@mushi-mushi/web` 1.50.5 and `@mushi-mushi/react-native` 0.30.2 the token went along with every call.
- **How long it is kept.** Product events: 90 days, or what you set for the app. Visits, found pages and rewards activity: no limit today. Deleting the app deletes its events, visits and found pages. Erasing one person's data deletes their events, visits and rewards activity; found pages stay, with only the one-way hash.
- **Never sent without a report:** page text, screenshots, typed values, console lines, request bodies or headers, and the values of address parameters. Page inventory is the exception: it carries the page's title and a short summary.
- **React Native** sends visits and product events the same way, with the screen name in place of the path and the reporter token as the ID. A phone has no Do Not Track signal, so use consent or `analytics: { enabled: false }`.
- The Capacitor plugin and the iOS, Android and Flutter previews count no visits.

## Which AI companies get a report

Every step below sends the report from the Mushi Mushi server, never from the browser. Emails, phone numbers, card numbers, keys and tokens are replaced first. Names in a sentence, anything visible in a screenshot and anything said in a voice clip are not.

| Step | Company | What it gets |
| --- | --- | --- |
| **First read and diagnosis** | OpenAI or Anthropic (below) | The description, page address, console and network lines, the device, and matching parts of your code |
| **Screenshot reading** | OpenAI or Anthropic | The screenshot |
| **Finding duplicates and related code** (embeddings) | OpenAI, always | The description with the first read's short summary; for code search, the summary and pieces of your code |
| **Checking the diagnosis** (the judge, on a sample) | OpenAI or Anthropic | The description, the first console errors, and the diagnosis |
| **Writing a fix** | OpenAI or Anthropic, or the coding agent you choose: Cursor (now Grok Build), or GitHub Copilot | The report, the diagnosis and your code |
| **Reviewing a pull request** | OpenAI or Anthropic | The code change and the report it is for |
| **Voice report**, if you turn it on | OpenAI, always | The audio clip |

- **OpenAI or Anthropic.** On Mushi Mushi's keys the call goes to OpenAI today; Anthropic is the fallback. On your own keys it goes to Anthropic first and to OpenAI when that fails, on your account with them. If your own keys fail, Mushi Mushi's keys take over, unless AI privacy is set to **Keep nothing**. Search and finding similar bugs need OpenAI. Without an OpenAI or OpenRouter key of your own, they run on Mushi Mushi's key, with the same exception. The console's assistant can still run on Mushi Mushi's keys. Set **Run AI on** to OpenAI in [Settings](/admin/settings) and nothing goes to Anthropic.
- **OpenRouter** passes a call on to one of these companies, when the others fail or when you add an OpenRouter key.
- **Page inventory**, if you turn it on, goes to OpenAI or Anthropic too, also without a report: routes, page titles, summaries, test ids and request paths, to propose a list of what your app does.
- **Cursor** runs the model saved for the app. That can be a model of another company, such as Grok (xAI) or Gemini (Google), which then gets the same content.
- **TypeSafe**, through OpenRouter, gets reports only from the apps that Mushi Mushi's operator owns, never from yours.

The [sub-processor page](/legal/subprocessors) lists each company's contract, country and how long it keeps data.

## On a shared browser

Reports belong to the person who sent them. Call `reset()` when someone signs out, whichever way you sign people in. This is required.

After `reset()` the next person starts as a new reporter. The last one's reports, replies, rewards and yes to them, community sign-in, Ask conversation and recorded steps are gone from that browser. A no to rewards stays, under a one-way mark without their ID, so they are not asked again. Someone you sign in with a signed token finds their own reports again when they open **Your reports** after signing back in, on any device. With `identify()` alone, reports sent before a sign-out no longer show in the widget, because nothing proves who is asking; they stay in your console.

`identifyWithToken(null)`, for example after a token refresh fails, is not a sign-out: the person's reports close until they sign in again, and nothing else is removed.

When a page loads on a browser where someone signed in before, their reports stay closed until a sign-in names that person again. Anyone else who signs in becomes a new reporter: the last person's reporter token is removed before their first report. The browser keeps only a one-way mark of who signed in (a salted SHA-256), never their id.

An app may name one person two ways, with `identify()` and a signed token that carries a different id. The second name is linked to the person only within 30 seconds of the first sign-in, once per page load. Without `reset()` on sign-out, a different person who signs in on the same page within those 30 seconds would be linked too, which is why the call is required.

A visitor who never signed in keeps their reports, also after their first sign-in.

A report saved while offline goes out later with its author's identity, or with none when that person is no longer signed in.

## Screenshots

The reporter sees every screenshot before it is sent, and can blur parts of it (**Mark up**; the blur is written into the pixels) or **Remove** it.

| `capture.screenshot` | When the screenshot is taken |
| --- | --- |
| Not set | Only when the reporter presses the camera button |
| `'on-report'` | When the reporter presses **Send**. It is shown first, with **Send with picture** and **Send without it** |
| `'auto'` | When the report opens; shown while they write |
| `'off'` | Never; the camera button is hidden |

A screenshot the reporter removed is never taken again for that report.

**Always blacked out**, whatever you configure: password fields, card fields (`autocomplete="cc-…"`), and every private area marked in the page (`data-mushi-private`, or the older `data-private`, `data-mushi-mask` and `data-mushi-redact`). Images and canvases inside them are never read.

**Typed form values are masked by default.** What someone typed into a text input, textarea, select or `contenteditable` area shows as dots of the same length, so the layout still reads. Labels, placeholders and buttons stay. If your forms hold no personal data and you want the values in screenshots, set `privacy: { unmaskInputs: true }`; password and card fields stay blacked out either way. This is the browser SDK. Native screenshots (React Native's `react-native-view-shot`, Capacitor's `captureScreenshot()` on iOS and Android) are a flat picture of the screen and are not masked; the reporter sees them first and can remove them. See [React Native](/sdks/react-native#screenshots-react-native-view-shot).

  The scrubber reads text, not pictures. Words visible on screen, such as a private discussion, stay in the screenshot unless the element is marked or the reporter blurs it.

To keep a private area out of every screenshot, mark its container:

```html
<section class="group-discussion" data-mushi-private>…</section>
```

or list selectors in `init`:

```ts
Mushi.init({
  projectId: '…',
  apiKey: '…',
  privacy: {
    redactSelectors: ['.group-discussion', '.member-list'], // black box
    blockSelectors: ['.dm-thread'],                         // removed from the image
  },
})
```

To turn screenshots off on some pages only, call `Mushi.getInstance()?.updateConfig({ capture: { screenshot: 'off' } })` when the private page mounts, and set your usual mode again when it unmounts.

## The pattern scrubber

It replaces these before anything is sent:

- email addresses and phone numbers
- card numbers and US Social Security numbers
- JWTs and API keys from AWS, Stripe, Slack, GitHub, OpenAI, Anthropic and Google
- IP addresses, only when you turn them on (`ipAddresses`, `ipv6`)
- sign-in codes and tokens in an address quoted in text, such as `?code=…` or `?token=…`

It recognises patterns. A sentence copied from a private post into a `console.log` line is not a pattern and is sent as written, and so is a bare number such as a one-time code in a sentence. If your app logs user content, use `beforeSend` to drop or rewrite it:

```ts
Mushi.init({
  // …
  beforeSend: (report) => ({
    ...report,
    consoleLogs: report.consoleLogs?.filter((l) => !l.message.includes('post body')),
  }),
})
```

`beforeSend` runs after the scrubber and sees the whole report; return `null` to send nothing. The scrubber runs once more on what it returns.

## Related

- [Bring-your-own storage](/security/byo-storage): keep screenshots in your own bucket
- [Self-hosting](/self-hosting/docker-compose): keep everything on your own server
- [Web SDK reference](/sdks/web)
