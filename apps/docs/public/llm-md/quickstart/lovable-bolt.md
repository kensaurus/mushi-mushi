# Lovable or Bolt quickstart (no terminal)

Source: https://kensaur.us/mushi-mushi/docs/quickstart/lovable-bolt

---
title: Lovable or Bolt quickstart (no terminal)
description: Add a Mushi Mushi report button to a Lovable or Bolt app with one prompt and no terminal. What your users see, what it collects from them, and how to remove it.
---

# Mushi Mushi in Lovable or Bolt

You add Mushi Mushi the way you change anything else in Lovable or Bolt: with
a prompt. There is nothing to download. It takes about five minutes.

- Sign up free and copy one ready-made message.
- Paste it into Lovable or Bolt, then publish. Your app now has a report button.
- When a user reports a bug, Mushi Mushi tells you what probably broke and gives you a prompt for the fix. The user can hear when the fix is in the app.

### Copy your message

1. [Sign up free](https://mushi.kensaur.us/signup?src=quickstart-lovable-bolt). The **Set up** page opens. If it first asks what you came for, pick the answer about your users' bug reports.
2. Type your app's name and press **Create**.
3. The page offers to show you a sample. Press **Install the SDK first instead** to go straight to the code. (An SDK is the piece of code that shows the report button.)
4. Under the code, find **Where does your app run?** and choose **Lovable** or **Bolt**.
5. Copy the message it shows. Your app's ID and key are already in it.

**You'll see:** a message that contains a line starting with `<script async`. If the line has `YOUR_SDK_KEY` in it, the key is not filled in yet: see [If nothing shows up](#if-nothing-shows-up).

### Paste it into Lovable or Bolt

Send the message in your project's chat. It looks like this:

```text
Add this script tag inside the <head> of index.html exactly as written, and change nothing else:
<script async src="https://cdn.jsdelivr.net/npm/@mushi-mushi/web@1/dist/mushi.loader.global.js" data-project="YOUR_PROJECT_ID" data-key="YOUR_SDK_KEY"></script>
```

This one is an example. Yours has your own project ID and key where
the capital letters are.

**You'll see:** a small report button in the corner of your app after it rebuilds.

### Publish and send your first report

1. Publish your app.
2. Open the live site.
3. Tap the report button.
4. Type one sentence about something that is really wrong, and send it. Nothing wrong? Write "Testing Mushi Mushi". It proves that reports arrive, but there is no cause to find.

**You'll see:** the report in your [Mushi Mushi console](https://mushi.kensaur.us/reports) within seconds, with a title, how serious it is and the likely cause.

### Fix a real bug

1. When a user reports something, open it in the console under **Bugs**.
2. Click **Copy fix prompt**.
3. Paste it into Lovable or Bolt.

The prompt says what broke, why, where, and how to check the fix.

**You'll see:** Lovable or Bolt make a change aimed at the cause. Check it in the preview before you publish.

### Tell the person who reported it

1. Publish the fix and try it on your live site.
2. On the bug's page, open the **⋯** menu and choose **It is fixed: close**.

**You'll see:** the bug closed. The person who reported it gets a message inside your app that asks whether it works for them now. Their answer comes back to the bug: [what happens after the fix](/quickstart/live-to-confirmed).

Want to see one first? [Read a sample](/demo/diagnosis): what a user wrote, what
came with it, the cause and the fix prompt.

## What your users will see

- **A small button** in the corner of your app.
- **A short form** when they tap it. They pick what kind of problem it is and type one sentence. They need no account.
- **A Screenshot button.** It attaches a picture of the page. They see the picture before they send it, and they can remove it.
- **A Send button.** After that they are done.

This clip shows it on a small demo shop:

## What it collects from your users

When someone sends a report, Mushi Mushi gets:

- **What they typed.**
- **A picture of the screen,** if they attached one. Password boxes and card-number boxes are blacked out in the picture. Anything else on the screen is in it, so the form asks them to check the preview first.
- **Where they were:** the page address, their browser, and the size of their screen.
- **What the app was doing just before:** up to 50 recent error messages and log lines, the address and result of up to 30 recent requests the page made (not what was in them), and their recent taps and page changes.
- **Two IDs with no name in them:** a random ID kept in their browser, so repeat reports from one person group together, and a scrambled code made from their browser and screen details, used to spot abuse.

It does not ask for a name or an email address. If your app prints private
details in its own error messages, those lines can be in a report.

When someone only visits and sends nothing, the script tag still counts the
visit: which pages were opened and when, with a random ID. It skips browsers
that ask not to be tracked (Do Not Track or Global Privacy Control).

The button also asks Mushi Mushi for its settings when a page loads, in every
browser. That records your site's address (not the page) and the browser type.

**How long it is kept.** On the free plan, reports and everything attached to
them are deleted after 30 days. Your app's first report stays up to 90 days.
Paid plans keep them longer:
[the privacy policy](/legal/privacy#7-retention) has the table.

**Tell your users.** You must tell them that reports can include a
screenshot and error logs. If your app has a privacy note, add this sentence:

```text
This app uses Mushi Mushi to collect bug reports. When you send a report, it includes what you write, a screenshot you can remove before sending, the page address, your browser type and recent error logs. It also counts page visits with a random ID.
```

## How to remove it

1. Ask Lovable or Bolt: "Remove the Mushi Mushi script tag from index.html."
2. Publish your app. The report button is gone and nothing more is sent.
3. To delete what was already collected, open **Manage apps** in the console (in the menu under **Settings**), open the **⋯** menu next to your app and choose **Delete app**. You type the app's short name to confirm, and you have 8 seconds to undo. This deletes its reports and keys.
4. To delete your whole account, email [kensaurus@gmail.com](mailto:kensaurus@gmail.com) from the address you signed up with.

## Read reports inside Lovable

You can also connect Mushi Mushi to Lovable's chat, so you can ask "what did users
report today?" and get the diagnosis without opening the console. See
[Mushi Mushi as a Lovable connector](/quickstart/lovable-mcp).

## Is the key safe in my page?

Yes. The key in your line can only send reports to your project. It cannot
read reports, change settings or see other projects. That is why it can sit
in your page, like the key of any chat or analytics tool.

  Paste only the line from the **Script tag** tab or the message for Lovable or Bolt. Every Mushi Mushi key starts with
  `mushi_`, so the start does not tell them apart. Never put a key you made
  for an editor into your app, because those keys can read your reports.

## Change how the button looks

Change it on the **Connect** page of the Mushi Mushi console (in the menu under **Settings**): **Report button → Customize the report button**, then **Save config**. Your
app picks up the corner, theme, label and colour the next time someone opens or
reloads it, so you do not paste a new line or redeploy. You can also ask your editor's agent (MCP
`set_widget_settings`) or run `npx mushi-mushi widget set`.

The line also takes settings, such as `data-position` and `data-theme`. A setting
written there always beats the one in the console, so add one only if you want it
fixed.
The full list is on the [script-tag reference](/quickstart/web#no-bundler-script-tag).

## If nothing shows up

- **You left the page and want the message again:** open **Set up** (in the menu under **Settings**)
  and the step **Add the report button**. A key is shown only once, so press
  **Make a key and fill it in** (or **Make a key and show the code**). Your
  older keys keep working.
- **Your line says `YOUR_SDK_KEY`:** the key is not filled in yet. Make one as
  above, then copy the line again and replace the old one in your app.
- **No button:** ask Lovable or Bolt to show you the `<head>` of
  `index.html` and check the line is there, unchanged. Then publish again.
- **Your project has no `index.html`** (a Next.js app, for example): ask it to
  add the same line to the page `<head>` of the root layout instead.
- **Button, but no report in the console:** check that `data-project` and
  `data-key` in your app match the line in the console exactly, with no spaces.
- **Still stuck:** the [troubleshooting list](/quickstart#troubleshooting)
  covers the other cases.
