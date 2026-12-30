# Check your running app

Source: https://kensaur.us/mushi-mushi/docs/sdks/ux-checks

---
title: Check your running app
description: Find what is wrong on your app's screens without changing any code. List the faults, test sign-up with an AI that has never seen your app, or score every page.
---

# Check your running app

These commands look at an app that is already running, on your computer or
live. None of them changes your code. To have the faults repaired, see
[Repair your app's screens](/sdks/ux).

| Your question | Command | Needs |
| --- | --- | --- |
| What is wrong on my screens? | [`audit`](#audit) | Nothing |
| Did my last change make a screen worse? | [`audit`, twice](#did-my-last-change-make-a-screen-worse) | Nothing |
| Can a stranger understand my sign-up? | [`fresh-eyes`](#fresh-eyes) | The Cursor CLI, signed in |
| Which page is the weakest? | [`scorecard`](#scorecard) | Claude Code, Cursor or a Mushi Mushi account |
| Does it break when somebody clicks carelessly? | [`explore`](#explore) | The Cursor CLI, signed in |

All of them block requests that write to your app. One exception: when you give
`fresh-eyes` a test account, its visitors sign in and use your app for real.

Your pages need a sign-in? [Sign in once](#pages-behind-a-sign-in) first.

## What is wrong on my screens? [#audit]

Start your app, then:

```bash
npx @mushi-mushi/ux audit --url http://localhost:3000
```

It opens up to 15 pages on a desktop and a phone size and measures them. No AI
model is used. At the end it prints how many faults it found, the worst ones, and
where the whole list is:

```text
2 screen(s), 2 finding(s), 0 write request(s) blocked. Summary: …/ux-audits/audit-2026-12-30T06-38-51/summary.md
  medium /  The page scrolls sideways at 390px wide
  medium /  Elements must meet minimum color contrast ratio thresholds on `p` (Plant Diary, Pricing)
```

This is one fault from that `summary.md`, for a small sample app:

```text
## MEDIUM · Plant Diary: The page scrolls sideways at 390px wide

- Page: / (mobile)
- document scrollWidth exceeds the 390px viewport (mobile)
- Done when: Plant Diary at 390px has no horizontal page scroll.
```

You can paste a fault into your coding agent as it is. The pictures are in the
same folder.

It lists serious accessibility faults, pages that scroll sideways, boxes that
overlap or stick out, console errors, and content that jumps while loading.

- **Also look at tabs and dialogs:** `--states 3` opens up to three on each page.
- **Also let a model look at the pictures:** `--review claude-code` uses your
  Claude plan. `cursor` and `anthropic-api` work too.

If the first page asks for a password, `audit` stops and tells you to sign in
once. See [Pages behind a sign-in](#pages-behind-a-sign-in).

### Did my last change make a screen worse?

No command compares two versions of your own work in one step. Run `audit`
before the change and again after it, then compare the two `summary.md` files.
Each run writes its own folder.

Changes made by [a studio run](/sdks/ux) are compared for you: every screen is
measured before and after.

## Can a stranger understand my sign-up? [#fresh-eyes]

```bash
npx @mushi-mushi/ux fresh-eyes --url https://your-app.com \
  --goal "sign up and create my first project" --dry-run
```

An AI that has never seen your app starts at that address and tries to reach the
goal, three times, each time from the beginning. It needs the Cursor CLI, signed
in with `agent login`, and uses your Cursor plan.

At the end it prints how many visitors reached the goal, the screen where most
of them got stuck and why, and the path of a timeline with a picture of every
step.

**Start like this, without an account.** Nothing is written to your app: the
visitors go as far as your sign-up form and create no account.

**To test what comes after sign-up**, give it a test account. Set these two
variables in your terminal, and leave out `--dry-run`:

| Variable | Value |
| --- | --- |
| `MUSHI_FRESH_EYES_EMAIL` | The test account's email |
| `MUSHI_FRESH_EYES_PASSWORD` | Its password |

The visitors then use your app for real, so use an account and an app where that
does no harm. If your app's data lives on another address, such as a Supabase
project, name it so the visitors may write there: `--app-host abcd.supabase.co`.

**Say when the goal is reached.** Without this, you have only the visitor's own
word for it. Use one of `--success-url "/projects/*"`, `--success-text "Project created"` or
`--success-selector "#welcome"`.

A visitor's opinion ("this is confusing") is only reported when two of them
agree on the same screen. An AI finds screens that confuse. It does not tell you
what real people want.

## Which page is the weakest? [#scorecard]

```bash
npx @mushi-mushi/ux scorecard --url https://your-app.com --score-via claude-code
```

A model gives every page marks from 1 to 10 for a fixed list of questions, and
groups the problems by cause. It scores up to 60 pages. For a first try, add
`--max-pages 5`.

| `--score-via` | Who pays |
| --- | --- |
| `claude-code` | Your Claude plan |
| `cursor` | Your Cursor plan |
| `anthropic-api` | Your `ANTHROPIC_API_KEY` |
| `server` (used when you leave it out) | The AI budget of your Mushi Mushi app. Run it as `mushi ux scorecard … --sync`, signed in with `mushi login` |

Add `--sync` to see the marks in the console, where they are kept from run to
run, on [Screen scores](/admin/screens).

## Does it break when somebody clicks carelessly? [#explore]

```bash
npx @mushi-mushi/ux explore --url https://your-app.com --charter forms
```

A model uses your app like a hurried person: odd input, back and reload in the
middle of a task, double clicks, filters that match nothing. It only picks the
actions. A fault is reported only when the same steps, repeated without the
model, show it again.

Leave out `--charter` to try all four: `forms`, `navigation`, `stress` and
`filters`. It needs the Cursor CLI and uses your Cursor plan.

## Pages behind a sign-in

Sign in once. A window opens; sign in to your app there, then close it:

```bash
npx @mushi-mushi/ux login --url http://localhost:3000
npx @mushi-mushi/ux audit --url http://localhost:3000
```

`audit` and `discover` then use that sign-in for the same address by themselves.
Add `--no-profile` to look at your app signed out. `scorecard`, `explore`
and `audit --review` send pictures and words of your pages to a model, so they
stay signed out until you add `--signed-in`. The sign-in itself stays on your computer. The address must be the same, with the same port.
Use a test account.

If you already keep a signed-in Chrome profile for tests, name its folder with
`--profile-dir <folder>`. Close every window of that profile first.

If your app reads its data with POST, as Supabase functions and GraphQL do,
pages can stay empty. Allow the requests that only read:
`--allow "POST /rest/v1/rpc/*"`.

## Send the faults to Mushi Mushi

With a Mushi Mushi account, `audit`, `explore`, `scorecard` and `fresh-eyes` can
file what they find as bug reports, so you can have them fixed like any other
bug. Add `--file --dry-run` first: it shows what would be filed and files
nothing. Then run it again without `--dry-run`.

Install the [Mushi Mushi CLI](/sdks/cli), run `mushi login`, and use `mushi ux`
in place of `npx @mushi-mushi/ux`. With `--file` or `--sync` it passes your Mushi
Mushi sign-in on.

`audit`, `explore` and `fresh-eyes` file at most 15 reports a run, `scorecard`
at most 5. `audit` and `explore` skip a fault that is still open or was filed in
the last 14 days.

### Every week by itself

An audit needs no console page and no AI, so your computer can run it on a
schedule. Sign in to Mushi Mushi once with `npx mushi-mushi login`, and to your
app as [above](#pages-behind-a-sign-in). Then add one line:

```bash
# macOS, Linux: run `crontab -e` and add (Mondays at 9)
0 9 * * 1 npx -y mushi-mushi ux audit --url https://your-app.com --file
```

```powershell
# Windows (Mondays at 9)
schtasks /Create /SC WEEKLY /D MON /ST 09:00 /TN "Mushi Mushi audit" /TR "cmd /c npx -y mushi-mushi ux audit --url https://your-app.com --file"
```

It ends with exit code 1 and one sentence when it could not check: your app did
not answer, or the saved sign-in has expired. Then run `login` again.

In the console, the same visitor test is [First visit test](/admin/ux-runs#first-time-user-test).
