# What leaves the browser

Source: https://kensaur.us/mushi-mushi/docs/security/what-leaves-the-browser

---
title: What leaves the browser
description: What the Mushi Mushi web SDK sends with a bug report, where each part is filtered, and how to keep private pages out of reports.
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

**Page inventory** (`discoverInventory`, off unless you turn it on) sends the page's route, its test ids and request paths, and a summary of up to 200 characters from its `<h1>`, `<title>` or `<main>`. No text and no test id from a private area; the title, the summary and the paths go through the pattern scrubber.

## On a shared browser

Reports belong to the person who sent them. Call `reset()` when someone signs out, whichever way you sign people in. This is required.

After `reset()` the next person starts as a new reporter. The last one's reports, replies, rewards and consent to them, community sign-in, Ask conversation and recorded steps are gone from that browser. Someone you sign in with a signed token finds their own reports again after they sign back in, on any device. With `identify()` alone, reports sent before a sign-out no longer show in the widget, because nothing proves who is asking; they stay in your console.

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
