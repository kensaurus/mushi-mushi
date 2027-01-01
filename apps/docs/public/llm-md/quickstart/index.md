# Quickstart: from the install to your first diagnosis

Source: https://kensaur.us/mushi-mushi/docs/quickstart

---
title: "Quickstart: from the install to your first diagnosis"
description: Install Mushi Mushi with npx mushi-mushi, connect Cursor or Claude Code over MCP, and turn user bug reports into plain-English diagnoses with ready fixes.
---

# Quickstart

  **Built with Lovable or Bolt?** You need no terminal: [paste one prompt](/quickstart/lovable-bolt).
  **A phone app?** Go to [your phone app](/quickstart/mobile).

Five steps: add the button, report something, read why it broke, let your AI fix it, then put the button on your live site.

### Add the button

Do you build with an AI editor? Paste this into Cursor (now Grok Build), Claude Code or any
AI editor that can run commands. It adds the code for you:

```text
Add Mushi Mushi to this app.
In the project folder, first run `npx mushi-mushi --dry-run --yes` and tell me what it will change.
Then run `npx mushi-mushi --yes`. It prints a sign-in link: show it to me and wait while I approve it in my browser.
If it prints code, add that code to the file it names and make sure the app uses it.
In Next.js, wrap {children} in app/layout.tsx with the new <Providers>.
Then run `npx mushi-mushi doctor` and tell me which files you changed and what doctor says.
```

Or do it yourself. Run this in your app's folder:

```bash
npx mushi-mushi
```

It opens your browser once, where you sign in or make a free account. Then it installs the
package and writes your settings. In most apps the last part is yours: it prints a few lines of
code for you to paste.

**Next.js needs two files.** The terminal prints both, `app/providers.tsx` and `app/layout.tsx`. The
button appears only after the second one uses the first: [see both files](/quickstart/react#nextjs-app-router).
Another kind of app? [Pick it below](#pick-your-framework).

Now start your app, or restart it if it was running, and open it in your browser.

**You'll see:** a small button with a bug on it, in a corner of your app. No button? See [the first answer here](#troubleshooting).

### Report something real

Tap the button and write one sentence about something that is really wrong.

Nothing wrong right now? Break something small on purpose. Make a button do
nothing, or let a total come out wrong. With a made-up sentence there is nothing
to find.

If you ran the setup yourself, it also asks at the end what is wrong in your app, and prints the
likely cause. That answer comes from your terminal, so it does not test the button.

### Read why it broke

Open the [console](https://mushi.kensaur.us), the website where your reports arrive. In the menu,
open **Catch**, then **Bugs**, and click your report.

You may also find a short test report there, sent by the setup. Yours is the one with your own sentence.

**You'll see:** how bad it is and the likely cause, in plain English. It takes about 10 seconds.

This is your first diagnosis. It may not name a file yet, because Mushi Mushi has not seen your code.
To change that, open **Settings**, then **Connect**, and connect your GitHub repository. The next
report can name the file.

### Let your AI fix it

On the same page, go to **Fix it with your coding agent** and press **Copy fix prompt**. Paste it
into your AI editor.

**You'll see:** your AI name the cause and change the code. Read the change before it goes live.

Later you can [connect your editor](/quickstart/mcp), so it reads the reports itself and you copy nothing.

### Add your keys where your site is hosted

Please don't skip this one. The setup wrote your settings to `.env.local`, and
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

1. **Once a day, open the console.** It takes five minutes at most:
   [what to look at every day](/admin).
2. **A user reports a bug.** You copy its fix prompt, or ask your editor for the latest report:
   [from a report to a fix](/quickstart/incident-loop).
3. **The fix goes live.** The person who reported it is asked whether it works for
   them: [after the fix](/quickstart/live-to-confirmed).

## Pick your framework

The setup finds it for you. Here is what it installs and what goes in your code.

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
