# Bring-your-own-key

Source: https://kensaur.us/mushi-mushi/docs/security/byok

---
title: Bring-your-own-key
description: Use your own Anthropic, OpenAI or OpenRouter key for a Mushi Mushi project, so diagnosis, fix and grading runs bill to your provider account.
---

# Bring-your-own-key (BYOK)

> **Scenario:** Your company policy requires that all LLM calls use an API key that belongs to your own Anthropic / OpenAI account so usage appears in your own billing dashboard and never routes through a third party.

Mushi Mushi supports project-scoped BYOK. When set, the classifier, judge, fix, review and intelligence-report runs for that project use your key first, so usage shows up in your provider console, not Mushi Mushi's. This works on every plan, Free included. A diagnosis written on your own key still counts toward your plan's diagnoses: your key moves the AI vendor's bill to you, it does not add diagnoses.

## Setup

In the admin console: **Settings → AI keys**.

1. Find the service's row (Anthropic, OpenAI, OpenRouter, Cursor, Firecrawl, Browserbase or Supabase) and click **Add key**. You can paste `OPENAI_API_KEY=sk-…` or a quoted value; Mushi Mushi strips the name and quotes.
2. Click **Save & validate**. Mushi Mushi checks the key with the provider first (a free call), then stores it in **Supabase Vault**. The database row keeps only the secret's ID, and the key is never returned to the browser.
3. Add more than one key for a service and Mushi Mushi moves to the next one when a key is rejected or runs out of quota.

## One key for every app

A new key is used by **All my apps** by default: every app in every organization you own, so you add it once even when your apps live in several organizations. The add form's **Use this key for** picker also offers **This organization** (every app in it) and **This app only**.

- Each app tries its keys in this order: its own key, its old single key from before key pools, its organization's key, the all-apps keys of its organization's owners, then Mushi Mushi's own key. A shared key is a fallback or backup, never a replacement for an app's own key.
- An all-apps key reaches only organizations where you are an **owner**, never one you only administer or belong to. Only you can test, turn off, change or remove it; other members see it read-only on the apps it serves.
- A key's row shows where it is used (**All my apps**, **All apps in …**, **This app only**). Change it with **Where it is used…** in the row's **⋯**; the move is confirmed first and recorded in the key audit log.
- An organization key is managed by the organization's owners and admins. Turning off or removing an organization or all-apps key affects every app that uses it, so the confirmation says so.
- Supabase access tokens always stay with one app. When another app in the workspace already saved a token that can also read this app's Supabase project, press **Add key** on the Supabase row, then **Use the token saved for …** (the other app's name). Mushi Mushi checks that the token can read this app's project first and saves a copy only if it can; nobody sees the value. Only owners and admins can do it, and the audit log records it. A token saved under several apps is one choice in the list, naming every app that has it.
- The CLI and MCP `add` commands add a key to one app; organization and all-apps keys are added in the console.

  Keys take effect on the **next** LLM call. No Edge Function redeploy is required. If you rotate a key, update it here — stale keys return `401` from Anthropic/OpenAI and the key shows as rejected on **Settings → AI keys**.

## What uses the key

| Function | Model |
| --- | --- |
| `fast-filter` (first look at each report) | Claude Haiku 4.5, then GPT-5.4 mini |
| `classify-report` (diagnosis) | Claude Sonnet 5.5, then GPT-5.4 |
| `fix-worker` (fix drafts) | Claude Sonnet 5.5, then GPT-5.4 |
| `judge-batch` (fix grading) | Claude Sonnet 5.5, then GPT-5.4 |
| `intelligence-report` (weekly summary) | Claude Haiku 5.5, then GPT-5.4 |
| `agent-pr-review` (review of each fix PR) | Claude Opus 5.5 on your own Anthropic key, or GPT on your own OpenAI key when there is no Anthropic key. Never on the Mushi Mushi platform key: skipped when you have added neither |
| Search, similar bugs, codebase index | OpenAI `text-embedding-3-small` |
| Voice reports | OpenAI `gpt-transcribe` |

Your own keys are used first (the app's, then your organization's shared keys, then its owners' all-apps keys); when there are none for a provider, Mushi Mushi's platform key is used where the server has one. If your own keys fail, Mushi Mushi's keys take over, unless AI privacy is set to **Keep nothing**. Search and finding similar bugs need OpenAI. Without an OpenAI or OpenRouter key of your own, they run on Mushi Mushi's key, with the same exception. The console's assistant can still run on Mushi Mushi's keys.

## OpenRouter

OpenRouter has its own row. Calls that would go to OpenAI try your OpenAI keys first, then your OpenRouter keys, with OpenRouter's model names (`openai/gpt-5.4`). Speech-to-text and fine-tuning stay on OpenAI, because OpenRouter does not offer them. The OpenRouter row also shows the key's spending limit and usage, read from OpenRouter.

**AI privacy** (Settings → AI keys) limits where your OpenRouter keys' calls go: **Don't train** sends OpenRouter `provider.data_collection: "deny"`; **Keep nothing** also sends `provider.zdr: true` and stops Mushi Mushi's own keys from being used for the app. A model with no matching provider fails with `AI_PRIVACY_NO_PROVIDER` instead of falling back. Mushi Mushi's own OpenRouter calls always send `data_collection: "deny"`. See the [privacy policy](/legal/privacy#5-sub-processors) for what each provider keeps.

The in-app assistant in your app's widget runs on your own key. Mushi Mushi's key answers it only if you turn on **Use Mushi Mushi's AI key** in the assistant settings.

## Your own Firecrawl server

Mushi Mushi reads and maps public web pages with Firecrawl. If you run Firecrawl yourself,
add your Firecrawl key with **Firecrawl server address (optional)** set to your server, for
example `https://firecrawl.your-domain.com`. Leave it empty for Firecrawl's cloud.

- The address must be `https`, on the standard port, on a host reachable from the internet,
  with no user name, password or query. Mushi Mushi checks it when you save the key and again
  on every call, including that every DNS answer is a public address. Calls never follow
  redirects.
- The key and its address are one row: a self-hosted key is only ever sent to its own server,
  and a cloud key only to Firecrawl's cloud.
- A self-hosted Firecrawl reads, maps and searches pages. It cannot take screenshots, click
  inside pages or watch pages for changes, so features that need those say so instead of
  failing. **Screen scores** takes its pictures on your own computer instead
  ([Screen scores](/admin/screens)).

**Settings → Web tools** shows where pages are read: "Firecrawl cloud" or "Your server at …",
with what that server can and cannot do.

## Audit trail

Key changes write a row to `byok_audit_log`:

```sql
select actor_user_id, action, provider, ts
from public.byok_audit_log
where project_id = 'YOUR_PROJECT_ID'
order by ts desc;
```

`action` is one of `added`, `rotated`, `removed`, `used`, `tested`.

## Rotation

1. Generate a new key in your provider dashboard.
2. Paste it into **Settings → AI keys** and save.
3. The new key is active on the next LLM call.
4. Revoke the old key from your provider dashboard once you confirm calls are flowing.

## Which key a call used

Every model call is recorded in `llm_invocations` with `key_source` set to `byok` (one of your keys) or `env` (Mushi Mushi's platform key). The console's cost views count BYOK calls from this column.
