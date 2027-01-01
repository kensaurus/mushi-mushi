# Setup from the terminal, step by step

Source: https://kensaur.us/mushi-mushi/docs/quickstart/cli-console-loop

---
title: Setup from the terminal, step by step
description: How npx mushi-mushi creates a Mushi Mushi project, mints an SDK key and installs the SDK through browser sign-in, and how to recover when the setup loop fails.
---

# Setup from the terminal, step by step

- `npx mushi-mushi` does the whole setup: sign-in, project, API key and SDK install.
- You never paste a key. You click **Approve** in the browser and the terminal carries on.
- Something stuck? See [Troubleshooting](#troubleshooting) and the manual fallback below.

## Set up in five steps

### Run the wizard

```bash
npx mushi-mushi
```

It finds out which framework you use (Next.js, React, Vue, Expo and others).

**You'll see:** a box with a verification code, and a browser tab opening.

### Approve in the browser

The tab shows the same code as your terminal. Check that they match and click
**Approve CLI connection**. There is nothing to copy or paste. The code belongs in
the browser, never in the terminal.

No tab? Open the link that the terminal prints. The code works for 10 minutes.

**You'll see:** "Approved as" with your email address, and "Go back to your terminal".

### Pick or create a project

The wizard lists your projects. Choose one, or type a name for a new one. It makes
the key for your app by itself.

### SDK installed

The wizard installs the SDK package and writes the project ID and the SDK key
to `.env.local` (or `.env` if that is the file you have, or for a Node server),
with the
name your framework expects: for example `VITE_MUSHI_PROJECT_ID` and
`VITE_MUSHI_API_KEY`, `NEXT_PUBLIC_MUSHI_…` on Next.js, `EXPO_PUBLIC_MUSHI_…`
on Expo. When you point it at a self-hosted server, it adds that server's
address too, and the code it prints passes the address on where
[the SDK does not read it by itself](/concepts/credentials#api-endpoint).

If the install fails, the wizard says so, prints the command to run and exits
with status 1.

**You'll see:** the code to add to your app, and the Mushi Mushi settings in `.env.local`.

### Connect Cursor (optional)

The wizard asks whether to set up Cursor (now Grok Build) and wait for your app to check in.
Say yes, then start your app. It writes `.cursor/mcp.json` and waits up to two
minutes until your app has checked in once. A call from the terminal does not count.

From version 0.54.0 of the CLI it then asks what is wrong in your app right now. Type a sentence and it goes in
as your own report: the wizard waits up to 30 seconds and prints the likely
cause. Leave out passwords, keys and personal data. Press Enter to send a short
test report instead. With `--yes`, in CI or without a terminal, it asks nothing
and sends the test report. `--skip-test-report` sends nothing.

The last thing it prints is a checklist: dependencies, settings, code, app
connected, report received. "Setup complete." appears only when all five were seen.

To run it later by hand, pass the key, project ID and endpoint yourself
(`npx mushi-mushi connect` does not read them from the saved login):

```bash
MUSHI_API_KEY=mushi_xxx npx mushi-mushi connect \
  --project-id <uuid> \
  --endpoint https://dxptnwrhwsqckaftyymj.supabase.co/functions/v1/api \
  --wait
```

**You'll see:** in the terminal, that your app has checked in, once it runs with the SDK.

The rest of this page explains each command and what to do when something fails.

## Which CLI command?

The bare `mushi …` form needs the CLI installed (`npm i -g @mushi-mushi/cli`).
Without it, run the same command as `npx mushi-mushi …`, for example
`npx mushi-mushi login`.

| Command | When to use | What it does |
| --- | --- | --- |
| **`npx mushi-mushi`** / **`npx mushi-mushi init`** | The first time, in your app's folder | Everything: sign-in, project, key, install, settings in `.env.local` |
| **`npx mushi-mushi login`** | You only want to sign in | Signs you in through the browser and saves it in the [CLI config file](/sdks/cli#config-file) (`~/.config/mushi/config.json`, or `%APPDATA%\mushi\config.json` on Windows) |
| **`npx mushi-mushi connect`** | You already have a key | Writes the settings and `.cursor/mcp.json`. With `--wait` it waits until your app has checked in |
| **`npx mushi-mushi setup`** | You only want to connect your editor | Writes the MCP settings for Cursor or Claude (and signs you in if needed). It does **not** add the button to your app |

## Two terminals, or a second run

Only the newest sign-in on a computer counts. If two terminals are waiting, close
the older one and run the wizard again. When you run the wizard a second time, it
checks your saved sign-in with the server before it installs anything.

## Console URLs

| Environment | Admin console | Notes |
| --- | --- | --- |
| **Hosted (production)** | [mushi.kensaur.us](https://mushi.kensaur.us) | Default for external apps |
| **Local monorepo dev** | `http://localhost:6464` | Run `pnpm dev` from the mushi-mushi repo |
| **Override** | Set `MUSHI_CONSOLE_URL` | CLI hints + browser opens use this base when set |

The CLI resolves the console in this order: `MUSHI_CONSOLE_URL` → `consoleUrl`
saved in the [CLI config file](/sdks/cli#config-file) (`~/.config/mushi/config.json`,
or `%APPDATA%\mushi\config.json` on Windows) → localhost `:6464` probe → hosted default.

## Without the browser, or on your own server

If you cannot sign in through the browser, select "Paste a Project ID + API key"
in the wizard, or give both values yourself:

```bash
npx mushi-mushi init --project-id <uuid> --api-key mushi_xxx
```

Where to find the two values:

| Value | Where to find it |
|---|---|
| `projectId` | The app's UUID on [Manage apps](https://mushi.kensaur.us/projects), or on the success panel shown after you create a project |
| `apiKey` | [Set up → Make an app key](https://mushi.kensaur.us/onboarding?tab=verify), or **Manage apps → Generate API key** with the **SDK ingest** preset (scope: `report:write`) |

  **Settings → AI keys** in the console is something else. Your own OpenAI,
  Anthropic and Firecrawl keys go there.

## In CI, without questions

With these three flags the wizard asks nothing:

```bash
npx mushi-mushi --yes --project-id <uuid> --api-key mushi_xxx
```

Or make a key in the console and use `connect`:

```bash
MUSHI_API_KEY=mushi_xxx npx mushi-mushi connect \
  --project-id <uuid> \
  --endpoint https://dxptnwrhwsqckaftyymj.supabase.co/functions/v1/api \
  --write-env --wire-ide
```

`connect` writes a key to `.env.local` only when the server confirms it is
ingest-only (`report:write`). A key that can read reports still works for the
CLI and MCP; pass the ingest key separately with `MUSHI_SDK_KEY` or `--sdk-key`.

## Troubleshooting

| Symptom | Cause | Fix |
| --- | --- | --- |
| `command not found: TGKX-PBXP` | You pasted the verification code into the shell | That code belongs in the **browser**, not the terminal. The terminal waits automatically. |
| Terminal exits immediately after showing code | Browser tab didn't open; terminal was closed | Keep the terminal open. Open the URL from the banner manually if the tab didn't open. |
| "Wizard opens wrong console URL" | Hosted default while you meant local dev | Run `pnpm dev`, or set `MUSHI_CONSOLE_URL=http://localhost:6464` |
| "Invalid project ID" | Pasted name instead of UUID | Copy the app's UUID from **Manage apps** |
| 401 / whoami failure | Wrong key or revoked key | Mint a new key on [Set up → Make an app key](https://mushi.kensaur.us/onboarding?tab=verify) |
| "Browser sign-in timed out" | 10-minute code expired before approval | Run `npx mushi-mushi` again; a new code is generated |
| `--write-env` unknown or ignored | An older global CLI | Upgrade: `npm i -g @mushi-mushi/cli@latest`, or use `npx mushi-mushi connect` |
| The wizard exits with status 1 after "Install failed" | The package manager failed or was not found | Run the command it prints, then run the wizard again |
| Non-interactive hang in CI | TTY prompts with partial flags | Pass `--yes --project-id <uuid> --api-key mushi_xxx` |
| Browser says connected, terminal still waiting | Stale browser tab, wrong terminal window, or superseded poll from a second login | Close old `/cli-auth` tabs. Use the terminal that started the most recent `npx mushi-mushi`. Run the wizard again if needed. |
| Browser stuck on "waiting" after Approve | CLI has not claimed the token yet (slow network) or terminal was closed | Keep the terminal open. After ~45s the browser shows stale-tab help. |
| Terminal still waiting after browser connected | Token poll hit a different `device_code` than the open browser tab | Run `npx mushi-mushi` again in the terminal you want to use. Approve in the fresh browser tab only. |
| `429 Too Many Requests` during token poll | Rate limit on `/device/token` | The CLI retries automatically. Wait a few seconds; do not click Approve again. |
| `408 Request Timeout` during token poll | Transient network blip | The CLI retries automatically. If it persists, check firewall/proxy rules. |

## Related

- [Credentials](/concepts/credentials): scopes, env var names, endpoints
- [Set up](/admin/onboarding): in-console checklist + success panel
- [Connect](/admin/connect): copy commands with your active project prefilled
- [MCP quickstart](/quickstart/mcp): IDE wiring after credentials are saved
- [SDK reliability deploy checklist](https://github.com/kensaurus/mushi-mushi/blob/master/docs/operators/sdk-reliability-overhaul.md): operators self-hosting the stack
