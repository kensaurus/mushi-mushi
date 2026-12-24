# `@mushi-mushi/plugin-jira`

> **The bug button for apps built with AI.**

**Self-host only:** you need this only when you run your own Mushi Mushi server. To add Mushi Mushi to an app, install [`mushi-mushi`](https://www.npmjs.com/package/mushi-mushi).

For teams that track bugs in Jira Cloud. This opens a Jira issue for each new
Mushi Mushi bug report, moves it through your Jira workflow as the report
changes status, and comments when the fix lands. It is a library: you write
the small server around it.

**Do you need this package?** Not on Mushi Mushi Cloud: add Jira on the
**Integrations** page of the console (base URL, email, API token, project
key) and Mushi Mushi opens and resolves Jira issues itself, on any plan. The
console's Marketplace has no Jira listing (checked 2026-10-29), so this package only
receives events from a Mushi Mushi server you run yourself, once you add a
`plugin_registry` row for it.

```bash
npm i @mushi-mushi/plugin-jira @mushi-mushi/plugin-sdk express
```

You need Jira OAuth tokens first (below), then mount
`createJiraPluginHandler` on `POST /mushi/webhook`
([example](#wire-up-the-webhook-handler)).

Docs: https://kensaur.us/mushi-mushi/docs/plugins/jira

## OAuth setup (one-time per tenant)

1. Create a Jira Cloud OAuth 2.0 (3LO) app at
   [developer.atlassian.com](https://developer.atlassian.com/console/myapps/).
2. Enable the `read:jira-work`, `write:jira-work`, and `offline_access` scopes.
3. Set the callback URL to `https://<your-plugin-host>/oauth/jira/callback`.
4. Stash the client ID + secret as env vars.

```ts
import { buildAuthorizeUrl, exchangeCode, refreshTokens } from '@mushi-mushi/plugin-jira'

const config = {
  clientId: process.env.JIRA_CLIENT_ID!,
  clientSecret: process.env.JIRA_CLIENT_SECRET!,
  redirectUri: process.env.JIRA_REDIRECT_URI!,
  scopes: ['read:jira-work', 'write:jira-work', 'offline_access'],
}

// 1. Redirect the user to Jira to authorize.
const { url, state, codeVerifier } = buildAuthorizeUrl(config, projectId)

// 2. On callback, exchange `code` for tokens and store them.
const tokens = await exchangeCode(config, code, codeVerifier)
```

Tokens are short-lived. Call `refreshTokens(config, tokens.refreshToken)`
before expiry, or persist the mapping and refresh lazily on 401. The refresh
result leaves `cloudId` and `cloudUrl` empty (they never change), so merge it
onto the stored record instead of replacing it:

```ts
const refreshed = await refreshTokens(config, stored.refreshToken)
const tokens = { ...stored, ...refreshed, cloudId: stored.cloudId, cloudUrl: stored.cloudUrl }
```

## Wire up the webhook handler

```ts
import express from 'express'
import { createJiraPluginHandler } from '@mushi-mushi/plugin-jira'
import { expressMiddleware } from '@mushi-mushi/plugin-sdk/express'

const handler = createJiraPluginHandler({
  secret: process.env.MUSHI_PLUGIN_SECRET!,
  tokens: loadTokensForTenant(),      // you persist these after OAuth
  jiraProjectKey: 'BUG',
  statusToTransition: {
    pending: 'To Do',
    fixing: 'In Progress',
    fixed: 'Done',
  },
})

const app = express()
app.post('/mushi/webhook', expressMiddleware(handler))
```

## Subscribed events

| Event                     | Effect on Jira                                                     |
| ------------------------- | ------------------------------------------------------------------ |
| `report.created`          | Creates a Jira issue under `jiraProjectKey`, labelled with the report's category and severity (`unknown` until triage). |
| `report.status_changed`   | Moves the issue with the transition named in `statusToTransition`. |
| `fix.applied`             | Adds a comment with the fix's pull request link, when there is one. |

Other Mushi Mushi events are ignored.

The report → issue key map lives in memory. After a restart,
`report.status_changed` and `fix.applied` for reports created before it do
nothing.

## From Jira back to Mushi Mushi

`createJiraWebhookReceiver` closes the bug report when its Jira issue is fixed,
and keeps new Jira comments as team notes the reporter does not see.

```ts
import { createJiraWebhookReceiver } from '@mushi-mushi/plugin-jira'

// Mount it before express.json(): the signature covers the raw body.
app.post('/jira/webhook', createJiraWebhookReceiver({
  secret: process.env.JIRA_WEBHOOK_SECRET!,
  apiEndpoint: process.env.MUSHI_API_ENDPOINT!, // https://<your-server>/functions/v1/api
  apiKey: process.env.MUSHI_API_KEY!,           // needs the mcp:write scope
  projectId: process.env.MUSHI_PROJECT_ID!,
  getTokens: () => loadTokensForTenant(),       // refresh an expired token here
}))
```

In Jira, open **Settings → System → WebHooks**, add the URL and the same
secret, and choose **Issue updated** and **Comment created**. Leave **Exclude
body** off: a delivery without a body is refused and logged.

- Only issues this plugin opened count; the others are ignored.
- An issue that moves to a done status marks an open report `fixed` when its
  resolution is Done, Fixed, Resolved, Complete or Completed. Without a
  resolution, the status itself must have one of these names.
- Any other end ("Won't do", "Duplicate", "Closed", a name of your own) leaves
  a team note and the report stays open.
- A report that is already closed stays as it is. So does one that was
  reopened after the issue moved.
- Jira gets its answer before the work is done. If a step after that fails, the
  error is in your server's log and Jira does not send the event again.

## Status mapping defaults

| Mushi Mushi status   | Jira transition   |
| -------------- | ----------------- |
| `pending`      | `To Do`           |
| `classified`   | `To Do`           |
| `grouped`      | `To Do`           |
| `fixing`       | `In Progress`     |
| `fixed`        | `Done`            |
| `dismissed`    | `Done`            |

Override any mapping via the `statusToTransition` option.

## License

MIT


<!-- mushi-readme-stats-footer -->
---

<sub>Monorepo scale (July 2026): 84 edge functions · 805 SQL migrations · 13 outbound plugins · 11 inbound adapters · 19 pipeline agents. Canonical counts: <a href="https://github.com/kensaurus/mushi-mushi/blob/master/docs/stats.md">docs/stats.md</a> · <code>pnpm docs-stats</code></sub>
