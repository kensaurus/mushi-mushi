# Settings

Source: https://kensaur.us/mushi-mushi/docs/admin/settings

---
title: Settings
description: The Settings page in Mushi Mushi holds every project option, from bug alerts and spend limits to your own AI keys, web tools, voice reports and SDK connection.
---

# Settings

**Route:** `/settings` (sidebar: **Settings**)

> **Scenario:** Your widget copy feels off, you want your own AI keys on the bill,
> and Slack should ping the channel when a critical bug lands. This page holds every
> Mushi Mushi project setting: alerts, keys, widget and developer toggles.

The page has six tabs: **General**, **AI keys**, **Web tools**, **Report by voice**,
**SDK & connection** and **Display & sidebar**. The tab you pick is saved in the URL
(`?tab=`). Old links still work: `?tab=firecrawl` and `?tab=browserbase` open **Web
tools**, `?tab=health` and `?tab=dev` open **SDK & connection**, `?tab=keys` opens
**AI keys** and `?tab=labs` opens **Display & sidebar**.

---

## Tabs

### General

**Your app's web address** comes first: the address **Check my site** on Screen scores checks
(owners and admins, `https://` only). Bug alerts (the Slack channel), fixes and spend limits come next. **Advanced → Show** holds the rest; it
opens by itself when a link points into it or the saved fix branch pattern is refused:
the older Slack webhook, error tracking (Sentry), an optional read-only link to your
Supabase database, and **Bug sorting**: the AI models for triage, the quick check, the
judge and fixes, the quick-check confidence, grouping of similar bugs and fix branch
names. It also holds daily limits for Firecrawl and test writing, and the feedback widget's
"Bug reports by Mushi Mushi" line. Behind **Fixes and CI → Show** are the pull request
review, verified merge, CI cost and CI policy settings.

**For every app**, at the foot of General, holds the settings for your whole account,
not only the open app: onboarding emails (on Mushi Mushi Cloud) and the team Slack bot
(and, for Mushi Mushi staff, the console help index). The Slack bot's two addresses to paste into Slack
sit behind **Developer details**.

**Fixes** (project owners and admins) sets what Mushi Mushi does with a bug. New
projects start at **Diagnose only**.

| Setting | What Mushi Mushi does |
|---|---|
| **Diagnose only** | Explains each bug. It never writes a fix. |
| **Draft a fix when I ask** | Writes a fix only when you press Fix on a bug. |
| **Draft fixes for confident diagnoses** | Also writes fixes on its own, but only for kinds of report whose fixes have usually shipped (counted nightly, across at least three apps on the same server); the setting lists them. On your own server with one or two apps, no kind can qualify, so nothing starts on its own: press Fix on a bug. A model's own confidence no longer decides this. Reports from your app's widget or SDK always wait for a member, because anyone who opens the app can send one. Other bugs wait for you to press Fix, and after a failed fix they are never retried on their own. |

Two more limits hold only the fixes Mushi Mushi starts on its own, never one you start:
at most two of them wait for your OK at once, across all your apps, and bugs from Sentry,
library upgrades, AI scans and skill runs are diagnosed but not drafted: measured across
Mushi Mushi's own apps, few fixes for them ship. The bug says so. Your users' reports and security findings do not count.

**Who writes the fixes** (shown once fixes are on; owners and admins; audited) picks
the coding agent for the app's fixes: Mushi Mushi's fixer, Cursor (now Grok Build), or GitHub's coding
agent. **Start a fix** and **Answer and retry** use it; a retry can still pick its
own agent. Cursor needs a Cursor key in **AI keys** that serves the app. The same
choice is `GET`/`PUT /v1/admin/projects/:id/fix-agent` (`fix-agent.ts`), with the
values `claude_code`, `cursor_cloud` and `github_cloud_agent`.

**Share fixes between accounts → Choose accounts** (shown while Cursor writes the fixes and has a key)
shares the app's fixes between two or more Cursor accounts. It is off until you tick
them. The account that paid longest ago goes next; one that fails its check or is at
its usage cap is skipped. Only ticked accounts pay: when none of them can, the fix
stops and asks you. You can tick an account only if you may manage its key.

**Who merges** does not depend on this setting. It depends on **Decide for me**, a switch in the merge
queue on [Fixes](/admin/fixes). It is off for a new app, and only an owner or admin can turn it on.

- **Off:** a person merges. Mushi Mushi merges only a fix that somebody merged or queued.
- **On:** Mushi Mushi merges for you, without asking, when the AI review says merge and the checks pass.
  It can also close a fix that does not get that far. Changes to the database, sign-in, payments,
  dependencies, CI or deploy settings [still wait for a person](/concepts/what-mushi-does-in-your-repo#merging-is-a-persons-decision).

One more switch merges without you: **Merge proven fixes automatically**, in
[Verified merge](/admin/verified-merge#turn-on-automatic-merge). It is off until you turn it on.

Each bug gets one pull request: a new
try pushes to the same branch (`mushi/fix-` and the first 6 characters of the report
id). A draft that changes more than 8 files or 400 lines opens no pull request; the
fix shows a plan to split it into smaller fixes instead.

**Spend limits** (project admins) cap what the project spends. Leave a field
empty for no limit.

| Limit | What happens when it is reached |
|---|---|
| **Monthly AI budget** | Every AI call for the project (triage, fixes, chat) stops until the 1st of next month (UTC). New reports get a short explanation instead of a diagnosis. Calls on your own API keys count too. |
| **Auto-fix spend limit, last 30 days** | Mushi Mushi stops starting fixes on its own. Fixes you start yourself still run, and show the 30-day spend. |
| **Automatic fixes per day** | Same, counted per UTC day. A limit of 3 allows 3 automatic fixes. |
| **Fixes waiting for review** | Automatic fixes stop while this many Mushi Mushi pull requests are open in the app's repository, so drafts never pile up faster than you can review them. Default 5. On [the operator's own apps](/admin/safety-stops#features-that-stay-with-the-operator), one that only waits for a person to read it does not count. They also pause while most recent CI runs on your main branch fail, because a fix cannot go green on a red branch. |
| **Ask me before fixes that may cost more than** | A high or critical fix estimated above this waits for your approval, including fixes you start. |

New projects start with $2 per 30 days and 3 automatic fixes a day.

If Mushi Mushi cannot read this month's spend (a database error), the AI call goes
ahead and the failure is reported to the operator's error monitoring. A
temporary read failure never stops triage, and it never passes unnoticed.

### AI keys

Your own keys for Anthropic, OpenAI, OpenRouter, Cursor, Firecrawl, Browserbase and
Supabase. Keys are stored encrypted in Supabase Vault, and after saving the list shows
only a short hint of each key. A key can belong to one app or be shared with your other
apps; an app's own key is tried first.

Each key is one row: its name and where it applies, its state, what was used in 30
days, and when it was last used. The **⋯** at the end of the row holds everything you can
do with the key: test it, read its details, change where it is used, set an expiry date,
turn it off or remove it. On a Cursor key it also holds **Spend plan…**, for credits that
expire (see [Spend credits](/admin/credits)).

From 7 days before a key's expiry date, and after it, the app's Home has a row for it under
**Needs you**, with the date in your time zone. Owners and admins see it. A key saved in
several apps is one row that names those of them you can open. There is no row while another key
of the same provider works.

Each Cursor key has a usage meter, off until you turn it on. Turning it on asks for a
reason, which goes in the audit log. Mushi Mushi then reads the account's usage every 10
minutes with Cursor's own usage call, which Cursor does not document. The key's row shows
how much of its plan the account has used and when that resets, with a tick where new
fixes stop using it. Set that under **How AI runs → Stop using a Cursor key at** (98% by
default, per key and pool, audited). A new cloud fix starts on the
key whose account should pay, in this order:

1. An app's own key first, then its organization's and universal keys, then each key's
   priority.
2. Among keys at the same place, the account that resets first, because unused usage is
   lost at the reset.
3. Then the account with the most room.

Keys are skipped in these cases:

- A key whose account is at its cap (98%, or 97% with on-demand billing on) is skipped
  until it resets.
- A key whose on-demand spend goes up is stopped until its reset.
- A key whose usage cannot be read counts as unknown. It is tried only after the keys
  that have room.

**Stop reading its usage** turns the reading off for one key.

**Run AI on** picks Claude or OpenAI for every app in the organization. An owner or
admin can change it.

| Choice | What runs |
| --- | --- |
| **Claude** | Your Claude keys first. Your OpenAI keys are used only when Claude has no working key. |
| **OpenAI** | Everything runs on your OpenAI keys. No Claude key is used, yours or the platform's. |

If you pick OpenAI with no OpenAI key saved, the add-key form opens so you can add one first.

**AI privacy** sets which providers your own OpenRouter keys may reach. Each change is
recorded in the audit log.

| Choice | What it does |
| --- | --- |
| **Any provider** (default) | OpenRouter may send a call to any provider of the model. |
| **Don't train** | Only providers that don't train on your data. |
| **Keep nothing** | Only OpenRouter's zero-data-retention routes. Claude runs on Amazon Bedrock or Google Vertex, GPT on Microsoft Azure, and some models may be unavailable. Mushi Mushi's own AI keys are not used for this app, because they can't promise zero retention. The console's assistant can still run on Mushi Mushi's keys. |

If no provider for a model meets the choice, the call fails with a clear error
(`AI_PRIVACY_NO_PROVIDER`) and nothing is sent by a less private route. On **Keep
nothing**, a provider may still keep data flagged for abuse review unless you also turn on
"ZDR only" in your OpenRouter account. Mushi Mushi's own OpenRouter calls always ask for
providers that don't train.

### Web tools

- **Firecrawl (web pages)**: your Firecrawl key, the websites it may read, the pages
  per lookup, and **Zero data retention**. Firecrawl reads public web pages while Mushi
  Mushi diagnoses a bug. Mushi Mushi always asks Firecrawl not to cache those pages.
  **Zero data retention** asks Firecrawl to keep nothing at all; it needs a Firecrawl plan
  with zero data retention, and without one Firecrawl refuses the request.
- **On each bug**: the **Search the web for known fixes** switch, and whether triage makes an acceptance check.
- **Browserbase (cloud browser)**: runs [scheduled tests](/admin/qa-coverage) in a cloud
  browser when a story's provider is `browserbase`. Keys go through
  `GET|PUT /v1/admin/byok/browserbase`.

### Report by voice [#voice-reports]

Report bugs by voice from your phone, Telegram or Slack. See [Report by voice](/admin/voice).

### SDK & connection

On a self-hosted server, **Self-host setup** comes first: a checklist of what your own
server still needs (API up, deploy stamped, database reachable, cron jobs calling your
server, background jobs running, screenshots bucket private, AI key, console address),
each with its status and fix. It runs the same checks as `npx mushi-mushi selfhost doctor`
and never shows on Mushi Mushi Cloud. Then **Check the connection** (whether this browser
reaches Mushi Mushi and where your data lives), **Install the bug widget** (a link to [Connect](/admin/connect), where the
install snippet lives, and the API address to copy), **Send a test bug**, and **Debug
logging (this browser)**, which logs to the browser console. Debug logging is stored in
this browser only; it is never sent to the SDK or end users.

### Display & sidebar

How the console looks in this browser: theme (system, dark, light), density, table rows
and focus mode (Ctrl/Cmd + . toggles it, Esc exits). The same controls open from your name
at the foot of the sidebar. Below them, **Choose sidebar pages** has a switch for each
optional page: Alarms; Same bug, many reports; Report by voice; Answers to reporters; Thank-you points; Spam;
Code map; Fresh docs for a fix; Screen repairs; Draft and review rounds; and Where people get stuck. A
switch shows or hides the page in its own group in the sidebar (there is no separate Labs
group any more). All are shown by default except Report by voice and Draft and review rounds. A
hidden page still opens from ⌘K and by link. The **Account** group in the sidebar links
here too. `?tab=labs` links still open this tab.

#### Notices on your devices

Press **Notify this device** on each phone or browser that should tell you when a bug needs you.
Home offers it on a phone too, once your app has a fix, and on a device that signed up for
voice reports earlier. **Not now** closes that line for good on this device.
On an iPhone or iPad, add the console to the Home Screen first and open it from there.
The switches below it are yours and count on all your devices:

| Notice | When |
|---|---|
| **A serious bug** | Somebody reported a critical or high bug, and the diagnosis is there |
| **A fix is ready** | A pull request waits for your review |
| **A fix is stuck** | It failed, or it needs a decision from you |

- You get notices only for apps where you may decide, not where you can only look.
- News is collected: at most one notice every two hours. A critical bug waits ten minutes at most.
- Nothing is told twice. In rare cases, when a notice reaches none of your devices, it isn't sent again. The bug still stands under **Needs you**.
- **Quiet hours** are 22:00 to 08:00 in your time zone at first. What comes in between is one notice
  when they end. **Critical bugs in quiet hours** lets those through at night.
- The first time, nothing is told about what is already waiting. Each bug is told once.
- A tap opens the bug, or the list when there are several.
- With several accounts on one device, each presses **Notify this device** once and gets its own notices there.
  Taking an account off the device ends its notices on it; the others keep theirs.
- **Stop on all devices** ends your notices everywhere at once, for example for a phone you lost. It shows when a
  device other than this one gets them, and says how many there are.
- The icon of the installed console shows how many bugs need you in all these apps. On an iPhone it needs
  iOS 16.4 and allowed notices. Android shows its own dot instead. The number changes when you use the console and with
  each notice, so a bug you decided on another device can still count until then.

The same devices also hear when a reporter writes back, and get the daily summary if your team turned it on.
The server keeps a device until you press **Stop** or sign out there, or its push service drops it. Your choices, your
time zone and the ids of the bugs you were told about go with your account.

---

## Changing a key

1. Open the **AI keys** tab.
2. Add the new key on the provider's row and save it.
3. Open [Mushi Mushi health](/admin/health) → **Probe now** to verify the new key works.

Do not paste a Supabase `service_role` key here. That key bypasses all row-level
security and must only be used server-side. The Supabase row asks for a scoped,
read-only access token, as its instructions describe.

---

## Related pages

- [Mushi Mushi health](/admin/health): verify keys with live round-trip tests
- [Storage](/admin/storage): configure your own object storage
- [SSO](/admin/sso): SAML single sign-on (Enterprise, on request)
- [Team members](/admin/teams): manage access and roles
