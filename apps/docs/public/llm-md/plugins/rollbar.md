# Rollbar

Source: https://kensaur.us/mushi-mushi/docs/plugins/rollbar

---
title: Rollbar
description: Copy triaged Mushi Mushi bug reports into Rollbar items and try to resolve them when fixes ship. A self-hosted plugin with an access token and project id.
---

# Rollbar plugin

Copies each bug Mushi Mushi triages into Rollbar as an item, and tries to
resolve the item when the fix merges.

**Not in the Mushi Mushi Cloud Marketplace yet.** The console has no Rollbar
listing, so you can't install it from there. On a Mushi Mushi server you run
yourself, add a `plugin_registry` row for it and install it like any listed
plugin.
To bring Rollbar errors *into* Mushi Mushi, use `@mushi-mushi/adapters` instead.

## Setup (self-hosted Mushi Mushi)

```bash
npm i @mushi-mushi/plugin-rollbar
export MUSHI_PLUGIN_SECRET=...      # the signing secret set when the plugin is installed
export ROLLBAR_ACCESS_TOKEN=...     # project access token: post_server_item, plus read and write to resolve items
export ROLLBAR_PROJECT_ID=...       # required by the server
export ADMIN_BASE_URL=https://...   # optional: console URL for report links
npx -p @mushi-mushi/plugin-rollbar mushi-plugin-rollbar
```

Point the plugin's webhook URL at `https://<your-host>/mushi/webhook`.

## Package

[`@mushi-mushi/plugin-rollbar`](https://www.npmjs.com/package/@mushi-mushi/plugin-rollbar)

## Events

| Event | Action |
| --- | --- |
| `report.classified` | Create a Rollbar item (environment `production`, level from severity, fingerprint `mushi-<projectId>-<reportId>`) |
| `fix.applied` | Find the item by its occurrence and resolve it (`PATCH /api/1/item/<id>`, `status: resolved`) |

To resolve, the plugin keeps the occurrence `uuid` from Rollbar's answer to the
create call in memory (pass your own cache to
`createRollbarPlugin(cfg, cache)` to survive restarts). A token without the
scopes `read` and `write` still creates items; they then stay open. The plugin
is written from Rollbar's API reference and not yet tested against a live
Rollbar account.
