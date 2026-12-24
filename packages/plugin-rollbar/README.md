# `@mushi-mushi/plugin-rollbar`

> **The bug button for apps built with AI.**

**Self-host only:** you need this only when you run your own Mushi Mushi server. To add Mushi Mushi to an app, install [`mushi-mushi`](https://www.npmjs.com/package/mushi-mushi).

For teams who live in Rollbar and want to see what users report there too.
This copies each bug Mushi Mushi triages into Rollbar as an item, next to your
Rollbar errors, and resolves that item when Mushi Mushi applies a fix.

**Status on Mushi Mushi Cloud:** the console's **Marketplace** has no Rollbar
listing yet (checked 2026-10-29), so you can't install it from the console.
On a Mushi Mushi server you run yourself, add a `plugin_registry` row for it and
install it like any listed plugin. Getting Rollbar errors *into* Mushi Mushi is the
separate `@mushi-mushi/adapters` package.

```bash
npm i @mushi-mushi/plugin-rollbar
export MUSHI_PLUGIN_SECRET=...      # the signing secret set when the plugin is installed
export ROLLBAR_ACCESS_TOKEN=...     # Rollbar project access token: post_server_item, plus read and write to resolve items
export ROLLBAR_PROJECT_ID=...       # Rollbar project id (required by the server)
export ADMIN_BASE_URL=https://...   # optional: Mushi console URL, for report links
npx -p @mushi-mushi/plugin-rollbar mushi-plugin-rollbar   # POST /mushi/webhook on PORT (default 3000)
```

Docs: https://kensaur.us/mushi-mushi/docs/plugins/rollbar

## Programmatic usage

```bash
npm i @mushi-mushi/plugin-rollbar @mushi-mushi/plugin-sdk express
```

```ts
import { createRollbarPlugin } from '@mushi-mushi/plugin-rollbar'
import express from 'express'
import { expressMiddleware } from '@mushi-mushi/plugin-sdk/express'

const handler = createRollbarPlugin({
  accessToken: process.env.ROLLBAR_ACCESS_TOKEN!,
  projectId: process.env.ROLLBAR_PROJECT_ID!,
  adminBaseUrl: process.env.ADMIN_BASE_URL ?? '',
  mushiSecret: process.env.MUSHI_PLUGIN_SECRET!,
})

express().post('/mushi/webhook', expressMiddleware(handler)).listen(3000)
```

## Subscribed events

- `report.classified` → `POST /api/1/item/` to create an Item.
- `fix.applied` → `GET /api/1/item/?uuid=…` to find the Item, then
  `PATCH /api/1/item/{id}` with `status: resolved`.

## Notes

- Outbound calls retry transient `429`/`5xx` via `withRetry` from
  `@mushi-mushi/plugin-sdk`.
- Rollbar answers the create call with the `uuid` of the occurrence. The plugin
  keeps it and looks the item up when the fix is applied. A token without the
  scopes `read` and `write` still creates items; they then stay open.
- The report → occurrence mapping is kept in memory by default, so after a restart
  `fix.applied` cannot find the item. Pass your own cache as the second
  argument to `createRollbarPlugin` to keep it.
- Auth header is `X-Rollbar-Access-Token` per Rollbar's REST API spec.
- Written from Rollbar's API reference and not yet tested against a live
  Rollbar project.

## License

MIT


<!-- mushi-readme-stats-footer -->
---

<sub>Monorepo scale (July 2026): 85 edge functions · 810 SQL migrations · 13 outbound plugins · 11 inbound adapters · 19 pipeline agents. Canonical counts: <a href="https://github.com/kensaurus/mushi-mushi/blob/master/docs/stats.md">docs/stats.md</a> · <code>pnpm docs-stats</code></sub>
