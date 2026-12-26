# `@mushi-mushi/plugin-sdk`

> **The bug button for apps built with AI.**

**For plugin authors:** you need this only to write a plugin for a tool Mushi Mushi does not connect to. To add Mushi Mushi to an app, install [`mushi-mushi`](https://www.npmjs.com/package/mushi-mushi).

For developers who want Mushi Mushi to drive a tool it does not connect to
yet. Write a small HTTPS server that reacts when Mushi Mushi files, triages or fixes
a bug; the SDK checks Mushi Mushi's signature on each request, drops repeat
deliveries and calls your handler for the event.

You only need this to connect a tool Mushi Mushi does not cover. Slack, Discord,
Teams, Linear, Jira, GitHub Issues, PagerDuty and Sentry are connected on the
**Integrations** page of the Mushi Mushi console with no code, on any plan.

```bash
npm i @mushi-mushi/plugin-sdk express
```

```ts
import express from 'express'
import { createPluginHandler } from '@mushi-mushi/plugin-sdk'
import { expressMiddleware } from '@mushi-mushi/plugin-sdk/express'

const handler = createPluginHandler({
  secret: process.env.MUSHI_PLUGIN_SECRET!,
  on: { 'report.classified': async (e) => console.log(e.data) },
})

express().post('/mushi/webhook', expressMiddleware(handler)).listen(3000)
```

Docs: https://kensaur.us/mushi-mushi/docs/sdks/plugin-sdk

## Why a webhook model?

A webhook server is a stronger isolation boundary than running plugin code
inside the Mushi Mushi platform itself:

- Plugin failures, timeouts, or memory leaks can't take down the host.
- Plugin authors keep control of their language, deployment, and persistence.
- The Mushi Mushi backend does not need to vet/audit plugin code at install time.
- A plugin can be migrated, scaled, or rolled back independently of Mushi Mushi.

The trade-off is latency: the Mushi Mushi pipeline doesn't wait for plugins
(deliveries are async), so a plugin that needs to change something in Mushi Mushi
calls the REST API back from its handler.

Mushi Mushi waits 8 seconds for your server's answer and retries on a timeout or a
non-2xx answer. `createPluginHandler` answers only after your handler
finishes, and it remembers a delivery only after success, so keep handlers
under 8 seconds (or hand slow work to a queue) and make them safe to run
twice.

## Express, with a call back into Mushi Mushi

`expressMiddleware` reads the raw body itself, so mount it before
`express.json()` or the signature check fails.

```ts
import express from 'express'
import { createPluginHandler, createMushiClient } from '@mushi-mushi/plugin-sdk'
import { expressMiddleware } from '@mushi-mushi/plugin-sdk/express'

const mushi = createMushiClient({
  apiKey: process.env.MUSHI_API_KEY!,
  projectId: process.env.MUSHI_PROJECT_ID!,
})

const handler = createPluginHandler({
  secret: process.env.MUSHI_PLUGIN_SECRET!,
  on: {
    'report.created': async (e) => {
      console.log('New report', e.data)
    },
    'report.classified': async (e) => {
      const { classification } = e.data as { classification: { severity: string } }
      if (classification.severity === 'critical') {
        await mushi.comment((e.data as any).report.id, 'Auto-paged on-call.', { visibleToReporter: false })
      }
    },
  },
})

const app = express()
app.post('/mushi/webhook', expressMiddleware(handler))
app.listen(3000)
```

The client needs a key with the `mcp:write` scope; the SDK key in your app is
refused with a 403. `comment` adds a team note, or a reply to the reporter
with `visibleToReporter: true`. `setStatus(id, 'fixed', reason)` closes the
report, tells its reporter and keeps the reason as a team note. A status you
set comes back to your handler as `report.status_changed`.

## Hono / Edge

```ts
import { Hono } from 'hono'
import { createPluginHandler } from '@mushi-mushi/plugin-sdk'
import { honoHandler } from '@mushi-mushi/plugin-sdk/hono'

const handler = createPluginHandler({
  secret: process.env.MUSHI_PLUGIN_SECRET!,
  on: { '*': async (e) => console.log(e.event, e.deliveryId) },
})

const app = new Hono()
app.post('/mushi/webhook', honoHandler(handler))
export default app
```

## Wire format

| Header                 | Value                                                                |
|------------------------|----------------------------------------------------------------------|
| `X-Mushi-Event`        | Event name (e.g. `report.created`)                                   |
| `X-Mushi-Signature`    | `t=<unix-ms>,v1=<hex>` (Stripe-style)                                |
| `X-Mushi-Project`      | Project UUID                                                         |
| `X-Mushi-Plugin`       | Plugin slug (matches the marketplace listing)                        |
| `X-Mushi-Delivery`     | Per-delivery UUID; safe as an idempotency key                        |
| `webhook-id`           | [Standard Webhooks](https://www.standardwebhooks.com/): same as `X-Mushi-Delivery` |
| `webhook-timestamp`    | Standard Webhooks: unix seconds                                      |
| `webhook-signature`    | Standard Webhooks: `v1,<base64>` over `${webhook-id}.${webhook-timestamp}.${rawBody}` |

The `v1` signature is `HMAC_SHA256(secret, "${t}.${rawBody}")` in lowercase
hex. Tolerance is 5 minutes by default and is verified in constant time.
`createPluginHandler` checks the Standard Webhooks headers when all three are
present, and `X-Mushi-Signature` otherwise. To verify by hand, call
`verifySignature({ rawBody, header, secret })` or
`verifyStandardWebhooksSignature({ rawBody, webhookId, webhookTimestamp, webhookSignature, secret })`;
both return `{ ok: true }` or `{ ok: false, reason }`.

The body is `{ event, deliveryId, occurredAt, projectId, pluginSlug, data }`.
The event names are in `KNOWN_EVENTS` (`report.created`, `report.classified`,
`report.status_changed`, `fix.requested`, `fix.proposed`, `fix.applied`,
`fix.failed`, `qa_story.failed`, `qa_story.recovered`, and more). Unknown
events should be ignored, not treated as errors.

## Outbound HTTP utilities

The SDK ships two zero-dependency helpers used by every reference plugin:

### `withRetry(fn, opts)`

Exponential back-off + bounded-additive jitter for outbound HTTP calls.
Retries `429` (honouring `Retry-After`), `503`, `504`, other `5xx`, and
network errors; fails fast on other `4xx`. Throw the raw `Response` object
so the wrapper can read status + headers:

```ts
import { withRetry } from '@mushi-mushi/plugin-sdk'

const json = await withRetry(async () => {
  const res = await fetch(url, { method: 'POST', body })
  if (!res.ok) throw res                    // expose status + Retry-After
  return res.json()
}, { maxAttempts: 4, idempotencyKey: deliveryId })
```

### `assertFields(payload, required)` / `safeParseInbound(payload, required)`

Two type-narrowing guards for inbound webhook payloads. `assertFields`
throws `TypeError`; `safeParseInbound` returns `{ ok, data | error }` for
use at I/O boundaries.

## Marketplace

The console's **Marketplace** page lists only reviewed plugins. Mushi Mushi sends
events to a plugin once it is installed there with your server's public
HTTPS URL and a signing secret. On Mushi Mushi Cloud, installing a plugin
works on every plan, Free included (see
[pricing](https://kensaur.us/mushi-mushi/docs/pricing)). To get a listing, submit it with
`POST /v1/marketplace/submissions`; a reviewer checks the manifest, the
callback URL and the requested permissions.

## Reference plugins

The Mushi Mushi monorepo ships open-source reference plugins built on this SDK;
copy and adapt them as a starting point:

**Project management / on-call**

- [`@mushi-mushi/plugin-pagerduty`](../plugin-pagerduty): pages on critical reports; resolves on `fix.applied`.
- [`@mushi-mushi/plugin-jira`](../plugin-jira): creates Jira issues and moves them when the report status changes.
- [`@mushi-mushi/plugin-linear`](../plugin-linear): creates and updates Linear issues.
- [`@mushi-mushi/plugin-github-issues`](../plugin-github-issues): opens and closes GitHub issues with the `mushi-bug` label.

**Chat / notifications**

- [`@mushi-mushi/plugin-slack-app`](../plugin-slack-app): `/mushi` slash command, Slack request verification, OAuth helpers.
- [`@mushi-mushi/plugin-discord`](../plugin-discord): embeds posted to a Discord webhook.
- [`@mushi-mushi/plugin-msteams`](../plugin-msteams): Adaptive Card 1.4 notifications.

**Error monitoring (copies of reports)**

- [`@mushi-mushi/plugin-sentry`](../plugin-sentry): copies reports into Sentry; resolves on fix.
- [`@mushi-mushi/plugin-bugsnag`](../plugin-bugsnag): copies reports into Bugsnag (not yet tested against a live project).
- [`@mushi-mushi/plugin-rollbar`](../plugin-rollbar): copies reports into Rollbar items and resolves them (not yet tested against a live project).
- [`@mushi-mushi/plugin-crashlytics`](../plugin-crashlytics): sets a Remote Config `mushi_resolved_*` flag on fix.

**Workflow**

- [`@mushi-mushi/plugin-zapier`](../plugin-zapier): sends every event to a Zapier Catch Hook.

**Coding agents**

- [`@mushi-mushi/plugin-cursor-cloud`](../plugin-cursor-cloud): starts a Cursor Cloud Agent on critical reports; it opens a draft PR.

## License

MIT


<!-- mushi-readme-stats-footer -->
---

<sub>Monorepo scale (July 2026): 86 edge functions · 815 SQL migrations · 13 outbound plugins · 11 inbound adapters · 19 pipeline agents. Canonical counts: <a href="https://github.com/kensaurus/mushi-mushi/blob/master/docs/stats.md">docs/stats.md</a> · <code>pnpm docs-stats</code></sub>
