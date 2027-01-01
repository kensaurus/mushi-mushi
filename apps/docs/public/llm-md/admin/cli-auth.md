# CLI device auth

Source: https://kensaur.us/mushi-mushi/docs/admin/cli-auth

---
title: CLI device auth
description: The Mushi Mushi console page that mushi login opens so you can approve a CLI device code while signed in, and how the device authorization flow works.
---

# CLI device auth

**Route:** `/cli-auth?code=XXXX-XXXX`, with `&app=<project id>` when the terminal asked for one app

> **Scenario:** You ran `npx mushi-mushi login` in a terminal. The CLI opened this page
> so you can approve the device code while signed into the console.

The page is titled **Connect your CLI**. It uses the RFC 8628 device authorization
grant for the Mushi Mushi CLI:

1. CLI starts `POST /v1/cli/auth/device/start` and opens this URL with the user code.
2. Sign in to the console if needed (`ProtectedRoute` returns you here).
3. Check that the code matches what your terminal printed. **Do not paste or type this
   code into your terminal.**
4. Read what the terminal gets. For 10 minutes from the start of the request it can see the
   apps in teams where you are owner or admin, add an app, and create and remove keys for
   those apps. A key works until you remove it under **Manage apps**. The page also names the
   account you are signed in with. **Use another account** signs you in with another
   Google or GitHub account and comes back here; the first account stays in the account switcher.
   When the terminal asked for one app and this account cannot make a key for it, a warning says so here.
5. Click **Approve CLI connection** → `POST /v1/cli/auth/device/approve`. **Deny**
   rejects the code (`POST /v1/cli/auth/device/reject`).
6. The page polls `GET /v1/cli/auth/device/status` until the CLI claims the token
   (`cli_token_claimed_at`), then names the account you approved with and sends you back to
   the terminal, which shows what comes next. The terminal wizard waits up to 10 minutes; if
   it does not continue, the tab may belong to an older run, so run `npx mushi-mushi login` again.

## When Lazycow Studio asks

**Connect Mushi** in Lazycow Studio opens the same page, titled **Connect Lazycow Studio**.
Check that both show the same code and press **Approve Lazycow**. Lazycow sees the names of the
apps you own or manage, and can add, play and delete videos in the apps you then choose. It
cannot read reports or change settings. See [App videos](/admin/release-kits#videos-in-the-console).

Operator deep-dive: [SDK reliability overhaul](https://github.com/kensaurus/mushi-mushi/blob/master/docs/operators/sdk-reliability-overhaul.md) · public guide: [Setup from the terminal](/quickstart/cli-console-loop).

## Related pages

- [Connect hub](/admin/connect): install CLI + MCP after login
- [Setup Copilot](/admin/setup-copilot): verify ingest after the CLI is wired
