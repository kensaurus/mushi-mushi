# Quickstart: from the install to your first diagnosis

Source: https://kensaur.us/mushi-mushi/docs/quickstart

---
title: "Quickstart: from the install to your first diagnosis"
description: Install Mushi Mushi with npx mushi-mushi, connect Cursor or Claude Code over MCP, and turn user bug reports into plain-English diagnoses with ready fixes.
---

# Quickstart

  **Built with Lovable or Bolt?** You need no terminal: [paste one prompt](/quickstart/lovable-bolt).
  **A phone app?** Go to [your phone app](/quickstart/mobile).

Four steps: install it, report something, read the cause in your editor, then put it on your live site.

### Install

Run this in your app's folder. It finds your framework, signs you in through
your browser and installs what it needs.

```bash
npx mushi-mushi
```

At the end it tells you what is left to do, usually a few lines of code to paste.

**You'll see:** a report button in your app, once the code is in and the app is running.

Would you rather have your AI editor do it? [Copy this prompt](#rather-let-your-ai-editor-do-it).

### Send your first report

Open your app on your own computer. Tap the button and write one sentence about
something that is really wrong.

Nothing wrong right now? Break something small on purpose. Make a button do
nothing, or let a total come out wrong. With a made-up sentence there is nothing
to find.

The wizard asks the same question at the end of the setup (from version 0.54.0 of
the CLI) and prints the likely cause. That answer comes from your terminal, so it
does not test the button.

**You'll see:** the report in the [console](https://mushi.kensaur.us) with a title, how bad it is and the likely cause, in about 10 seconds.

### Read the cause in your editor

Connect your AI editor, with one click on the [Connect page](https://kensaur.us/mushi-mushi/docs/connect) or with this:

```bash
npx mushi-mushi setup --ide cursor
```

Then ask it: *"Get the latest Mushi Mushi report and fix it."*

To name the file, Mushi Mushi has to see your code. Connect your GitHub
repository on the console's **Connect** page (under **Settings**). Without it you still get the likely
cause, but no file names.

**You'll see:** what went wrong and how to check the fix. Read the change before it goes live.

### Add your keys where your site is hosted

Please don't skip this one. The wizard wrote your settings to `.env.local`, and
that file stays on your computer. Without this step the button does not appear on
your live site.

Open `.env.local` and copy the lines with `MUSHI` in their name to your host:

- **Vercel:** Project → Settings → Environment Variables (Production).
- **Netlify:** Project configuration → Environment variables.

Then redeploy, because your site reads them when it is built. An Angular app needs
nothing here. Your own server, or no such file? Here are
[the names for each framework](/concepts/credentials#environment-variable-names).

**You'll see:** the report button on your live site.

## What comes next

Your button is live. From here on:

1. **A user reports a bug.** You ask your editor for the latest report and fix it:
   [from a report to a fix](/quickstart/incident-loop).
2. **The fix goes live.** The person who reported it is asked whether it works for
   them: [after the fix](/quickstart/live-to-confirmed).

## Rather let your AI editor do it?

Paste this into Cursor (now Grok Build), Claude Code or any AI editor that can run commands:

```text
Add Mushi Mushi to this app. In the project folder, first run
`npx mushi-mushi --dry-run --yes` and tell me what it will change. Then run
`npx mushi-mushi --yes`. It prints a sign-in link: show it to me and wait while
I approve it in my browser. It sends a test report at the end. If it prints
code and names a file, add the code there. Then run `npx mushi-mushi doctor`
and tell me which file you changed and what doctor says.
```

**You'll see:** a browser page to approve, then your editor names the file it changed. Open your app and look for the report button.

## Pick your framework

The wizard finds it for you. Here is what it installs and what goes in your code.

Previews for native apps: [iOS](/quickstart/ios) · [Android](/quickstart/android) · [Flutter](/quickstart/flutter).
No SDK for your stack? Send reports with [one curl](/quickstart/http-api).

## Your situation

Something else brought you here? Pick the one that sounds like you.

## More guides

Guides for one tool or one kind of app:

## Good to know

- You can [bring in a bug you already have in Sentry](/sdks/cli#sentry-issues-already-open).
- No app yet? The wizard can [make a small starter app](/sdks/launcher#start-a-new-app-with-mushi-mushi-in-it).
- You need no AI key and no database for any of this. [What the two keys can do](/concepts/credentials).
- [How it works](/how-it-works), on video.

## Troubleshooting
