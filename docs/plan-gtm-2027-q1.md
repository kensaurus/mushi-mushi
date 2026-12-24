# Reach plan, January to March 2027

_Written 2026-12-24. Status: proposed, waits for the owner's yes. It follows
[`plan-gtm.md`](./plan-gtm.md) and the November plan in
[`marketing/launch-2026-11/PLAN.md`](./marketing/launch-2026-11/PLAN.md).
Positioning stays as [ADR 0075](./adr/0075-sell-the-diagnosis-three-rings-diagnose-only-by-default.md)
sets it. Bet 2 asks for one change to the homepage, which
[ADR 0150](./adr/0150-the-homepage-shows-a-diagnosis-first.md) decides today.
Our own usage numbers are not in this file, because the repo is public._

## In short

More posts will not fix reach. The tools that look like ours and grew let a
stranger touch the product, or helped their first users in person, before they
launched. We take the first way: people try it and set it up alone, and we see
where they stop.

| | Bet | Who | Start | The number | If we miss it |
| --- | --- | --- | --- | --- | --- |
| 1 | People set it up alone, and we see where they stop | Agent | Release after the next one | Of the people from outside who sign up by 28 February, half read a diagnosis of their own app | We fix the one step where most of them stopped, and count again until 31 March |
| 2 | Try the button without an account | Agent, after the owner's yes | Next release | 15 of 100 homepage views open it | Below 5 of 100: the free check goes back to the top. In between: we change the page once and count again until 31 March |
| 3 | One launch, for people who search for an open-source alternative | Agent prepares, owner writes and posts | 2 March, only if bet 1 has a first live app | 2 more live apps within 14 days | We do not launch again this quarter |

**The number for the quarter:** two apps that are not ours, live, where a real
person sent a report and the builder read the diagnosis, by 31 March 2027. If it
is none, we stop working on reach and the owner decides whether the button is a
product for others or a tool for their own apps.

These goals are small because we start from none. They are proposals.

## What we learned

Everything here was read on 2026-12-24 at the page linked. Founders report their
own numbers; nobody has audited them.

### Tools that got their first users

| Tool | Team | What they did first | Result | Could one person do it? |
| --- | --- | --- | --- | --- |
| [Gleap](https://www.gleap.io/blog/how-we-got-our-first-10-customers) (bug button for apps) | Small agency, no investors | Word of mouth from agencies and teams they knew | [$10K a month about a year after launch](https://www.gleap.io/blog/how-we-reached-10k-mrr-one-year-countless-lessons) | Yes, slowly |
| [Jam](https://www.growthunhinged.com/p/from-seven-failures-to-10x-growth) (bug recorder) | 2 founders, investors | 45 interviews, then 5 weekly users found in Slack groups and subreddits | Seven launches failed before this | The interviews, yes |
| [PostHog](https://posthog.com/founders/first-1000-users) | 2 founders, investors | Set up the first 10 users themselves over Slack and WhatsApp | 1,000 users in about 4 months | The first 10, yes |
| [Plausible](https://plausible.io/blog/bootstrapping-saas) | 1, then 2, no investors | Wrote about building it for a year | 324 days to $400 a month. Then [one honest post](https://plausible.io/blog/blog-post-changed-my-startup) brought 166 trials in a week | Yes, slowly |
| [Rybbit](https://www.indiehackers.com/post/how-rybbit-reached-5k-github-stars-in-9-days-OYYoRYin6Ee1elj2XLXR) | 1, no audience | Four Reddit posts with one headline: "open source Google Analytics replacement". A live demo as the first thing on the page | 5,000 stars in 9 days, about 800 sign-ups in 4 weeks | Yes |
| [Featurebase](https://www.featurebase.app/blog/bootstrapping-to-100k-arr) (feedback widget) | 2 to 3, no investors | First launch failed. Second time: "alternative to" pages, import tool, "powered by" link | $100K a year and 163 customers after two years | The pages, yes |
| [Supabase](https://supabase.com/blog/supabase-how-we-launch) | Investors | "Open source Firebase alternative" on Hacker News | [More than 1,400 sign-ups in 7 days](https://supabase.com/blog/alpha-launch-postmortem) | The headline, yes |
| [Cal.com](https://cal.com/blog/calendso-rebrands-to-cal-com) | 2 founders | "Open source alternative to Calendly" on Product Hunt | "Thousands of customers" after 5 months | The headline, yes |
| [Langfuse](https://langfuse.com/handbook/chapters/story) | 3 founders, investors | Users from their own accelerator batch, then [one Show HN](https://news.ycombinator.com/item?id=37310070) | 1,000 stars in October 2023, two months later | No, they had the batch |
| [Resend](https://resend.com/handbook/company/how-we-got-here) | Founder with an audience | A friend paid the first $10 | 1,000 paying customers in 15 months | No, needs an audience |

Two tools that grew with coding agents have one thing in common. The builder
points at their own screen, and the agent gets the place in the code. Nobody
waits for a customer: [React Grab](https://github.com/aidenybai/react-grab)
(7,792 stars) and [Agentation](https://github.com/benjitaylor/agentation) (5,734).
Agentation's maker [was already known](https://quochuydev.github.io/tech-research/researching/agentation-promotion-analysis.html),
which helped. The use on day one is the part we can copy.

### Tools like ours that had a hard start

- **[Bugdrop.app](https://news.ycombinator.com/item?id=44225352)**, a bug icon
  for websites by one person: 335 points on Hacker News in June 2025, under the
  title "Most users won't report bugs unless you make it stupidly easy". On
  2026-12-24 its address no longer exists. We do not know why. A good launch day
  alone did not keep it alive.
- **[Usero](https://www.indiehackers.com/post/feedback-widget-that-writes-code-for-you-30x-smaller-than-hotjar-fd1ea78454)**
  is a feedback widget that writes a fix. Its first post on Indie Hackers got one
  vote. It then went wider: its [page today](https://usero.io) offers feedback,
  session replays, user tests, a live demo without sign-up, and "Nobody to ask
  yet? Send an AI tester". It counts more than 8,700 pieces of feedback.
- **[Crikket](https://news.ycombinator.com/item?id=47260634)**, "open source
  alternative to jam.dev": 2 points on Hacker News, 172 stars.
- **[Bugbop](https://bugbop.com/posts/2026/01/13/bugbop-first-year-in-review)**
  (bug bounties, one person): wrote to about 2,000 people and had about 300
  conversations. Friends liked the idea, few would commit. The builders of AI
  apps they reached did not put security first.
- **[Jam](https://www.growthunhinged.com/p/from-seven-failures-to-10x-growth)**
  before it worked: "tons of people would sign up but then nobody would use it".

The Hacker News comments under Bugdrop name the reasons users stay silent: a
report can "end up in a black hole", nobody answers, it feels like unpaid work.

**What this means for us.** A builder with few users installs the button and sees
nothing for weeks. The first person to tap must be the builder, or a client who
is already sending them bugs.

### The platforms now look for errors themselves

- Lovable has [Project monitoring](https://docs.lovable.dev/features/project-monitoring)
  (beta, paid plans): it checks a live app for errors and looks for the cause.
- Replit has a [Monitoring Agent](https://docs.replit.com/updates/2026/10/23/changelog)
  that investigates production problems and tries fixes.

- Cursor has been called [Grok Build](https://forum.cursor.com/t/cursor-is-now-grok-build/179623)
  since 30 November 2026, and can now host the apps people build with it.

The first two start from an error. Neither page describes a way for a visitor to say
"nothing crashed, but this is wrong". That is our part. It also means our first
builders are more likely people who use Cursor or Claude Code and host their app
themselves, and people who build for clients. The sentence in ADR 0075 can stay.

### Where they look and what they type

Google suggested these searches (US English, 2026-12-24):

- For a tool: "marker io alternative open source", "bugherd open source
  alternative", "usersnap open source alternative", "jam dev alternative open
  source", "sentry alternatives open source", "bug report widget".
- For a symptom: "lovable app not working", "bolt new error 500", "claude code
  broke", "fix my vibe coded app", "how to debug ai generated code".
- For the field: "bug reporting tools open source".
- No suggestion at all: "in app bug reporting", "feedback widget open source",
  "bug reporting mcp", "how to get users to report bugs". That does not prove
  nobody types them. It does show that a known tool's name is the better door.

| Place | Rule | Use it? |
| --- | --- | --- |
| Cursor forum, [Showcase](https://forum.cursor.com/c/showcase/9) | [Own projects welcome](https://forum.cursor.com/t/cursor-community-forum-guidelines/4) if you also help others and say it is yours. Posts must be written by people | Yes, once, after bet 2 |
| Hacker News, Show HN | [People must be able to try it](https://news.ycombinator.com/showhn.html), and [no generated text](https://news.ycombinator.com/newsguidelines.html). In October 2026, 300 of 4,261 posts reached 10 points (our count with [HN search](https://hn.algolia.com)) | We propose yes, once. The owner decides |
| Product Hunt | [Own products welcome, from a personal account](https://help.producthunt.com/en/articles/479557-how-to-post-a-product). In one week of July 2026 [half of 5,639 launches got 3 votes or fewer, and 2.1% got more than 100](https://www.indiehackers.com/post/the-median-indie-launch-last-week-got-3-upvotes-d1c2406a1f) (one person's count) | We propose no. The owner decides |
| Lobsters | [By invitation. New members may not post their own work for 70 days](https://lobste.rs/about), and later it stays below a quarter of what they post | We propose no: too late for this quarter |
| Bluesky | [No spam or repeated posting, and commercial posts must say so](https://bsky.social/about/support/community-guidelines). We found no tool like ours that grew there | We propose no. The owner decides |
| Reddit | It worked for Rybbit | No. The owner has decided |
| Lovable community | ["No spam, unsolicited promos, or referral links"](https://lovable.dev/en/community-code-of-conduct) | Answer questions only |

### What other pages do better

Read at 390 and 1440 pixels. Our first screen on a computer is clear. These are
the gaps:

- **You can touch theirs.** [Plausible](https://plausible.io),
  [Rybbit](https://rybbit.com), [Usero](https://usero.io),
  [BugDrop](https://bugdrop.dev) (another tool, with a similar name) and
  [Agentation](https://www.agentation.com) open a live demo, or run the tool on
  the page itself. Ours is a film. On a phone the first screen has no picture.
- **Ours asks for something else first.** The one action in our first screen is a
  check of the visitor's live site. It does not show what the button does.
- **Ours is long.** About 2,350 words, 11 screens on a computer and 18 on a
  phone. The quickstart is about 1,700 words and 15 phone screens.

## Bet 1: people set it up alone, and we see where they stop

**Why.** Gleap, Jam and PostHog learned from their first users in person why people
gave up. We need that reason too, and get it from the steps and one question.

**The five steps, and what is stored today.** Checked in the code on 2026-12-24.

| Step | Stored today | What is missing |
| --- | --- | --- |
| Account made | Yes, per week and by source | Nothing |
| Code added | Yes: the setup command wrote the keys (`wizard_env_written`), and the first check-in from a dev machine or a live site (`sdk_seen_localhost`, `sdk_seen_live`) | Nothing |
| Button seen | No. The check-in says that our code ran, not that the button was on the screen | One signal when the button is drawn, once per app |
| First own report | Yes: from localhost, filed by hand, or typed into the setup command (`activation-steps.ts`) | It is not in the weekly numbers |
| Diagnosis read | Yes, the first one a person opens in the console (`first_diagnosis_viewed`) | Reading it in an editor or in the terminal does not count here. The sample and the real one count the same |

So most of it is there. What we build:

1. The signal for "button drawn". It carries the app and nothing about the visitor.
2. The first own report as a step in the weekly numbers, and "diagnosis read"
   split into the sample and the person's own.
3. One list for the owner: each account from outside, its last step, and how many
   days ago that was.

**One question where they stop.** When someone comes back to the setup page and a
step is still open, the page asks "What stopped you?". One line, and it can be
skipped. We ask once.

- It gets a small path of its own. The support form is not right for it: that one
  refuses short answers and stores the email and the IP address.
- A short answer is fine. "No time" is an answer.
- We keep the sentence, the open step, the app and the day. No email, no IP address,
  no browser. The page says so next to the field.
- It needs one plain line on the privacy page. That line is the owner's to approve
  before we ship this.
- Someone who never comes back does not see it. The email after seven days already
  asks the same question, and they can reply to it.

**Number.** Half of the people from outside who sign up by 28 February read a
diagnosis of their own app within 7 days. With fewer than 5 people we do not judge
it: then too few came, and that is the finding.
**If we miss it.** We fix the step where most of them stopped, and only that one.
Then we count again until 31 March.

## Bet 2: try the button without an account

**Why.** Nobody explains the product in person, so this page has to. That makes it
the most important of the three. Gleap says it directly: "integration products need to prove value early".
A stranger should see a diagnosis in one minute, and get one from their own app
on day one, with no customer needed.

**What the agent builds.**

1. The made-up shop on the homepage becomes real. A visitor taps the button on
   the broken cart, writes a line, and reads the cause and the fix prompt. No
   account, and the sentence is not saved. It starts at an address of its own that no page links
   to. The answer is a real one while the day's small budget lasts. After that it
   is a prepared one, and says so.
2. The quickstart ends with a diagnosis: break one thing on purpose, tap your own
   button on localhost, read the cause in your editor. With GitHub connected it
   names the file and line. Without it, it cannot, and the page says so.
3. Fewer words. The homepage goes to about 900 words, the quickstart to about 600.
   What we cut moves to pages people can find.
4. New pictures. Clips that still show the old dark console are replaced.

**Number.** 15 of 100 homepage views open it, our own left out. We also note how
many send a sentence and how many then make an account, but the bet is judged on
the one number.
**If we miss it.** We look after 200 views or on 28 February. Below 5 of 100, the
free check goes back to the top. Between 5 and 15, we change the page once and
count again until 31 March.

**Needs the owner's yes.** Three things: "Try the button" as the first action on the
homepage, with the free check below it (this changes ADR 0150, point 2, and ADR
0056); a small daily spending limit for the answers; and a new line on the privacy
page. The page is built. It is not released, and it stays switched off until then.

## Bet 3: one launch, for people who want an open-source alternative

**Why.** "Open source alternative to" plus a name people know is the headline
behind Supabase, Cal.com and Rybbit, and people type it for our field.
It is third because Crikket used the same headline and got 2 points. The demo and
the first users make the difference, and we do not have them yet.

**What the agent prepares.** Honest pages for Marker.io, BugHerd, Usersnap and Jam,
each saying when the other tool is the better choice, every fact with a link and a
date. One page for "open source bug reporting tool" and one for "how to debug AI
generated code". A fact sheet for the owner's
post.

**What the owner does.** Writes the Show HN in their own words and stays for the
comments, about 3 hours on one day. One Cursor forum post in the same week.

**When.** Tuesday 2 March, if one outside app is live and the try-out page works on
a phone. If no app is live by then, the owner chooses: launch anyway to learn, or
leave it.
**Number.** 2 more outside apps live within 14 days. Points and stars do not count.
**If we miss it.** We do not repeat the launch on other sites. Pages that get no
visit from search by 31 March get no sequels.

## What we stop

- Batches of posts and reposts on X, LinkedIn, Bluesky and blogs for reach.
- Reddit, paid ads and paid press releases (decided by the owner). Posts on DEV
  teach something and do not ask anyone to install.
- More registries, directories, packages and connectors as a way to be found.
- New features meant to attract people, until bet 1 has its number.
- Lovable, Bolt and Replit as the first group we write for. Their pages stay.
- Stars, npm downloads and page views as proof. Downloads are mostly machines.
- Every November launch idea whose own stop date has passed.

## What we do not know

- Whether people outside our own apps want this at all. Bet 1 answers it.
- Whether a stranger gets through sign-up and setup without help. Bet 1 shows it.
- Why Bugdrop.app is gone.
- Whether Bolt or Grok Build (Cursor) plan their own monitoring. We found nothing.
- How Marker.io, Userback and Highlight found their first users. We found no
  first-hand account.

## Review

Every Monday, ten minutes: new accounts from outside, the last step each one
reached, what they answered, and how many opened the try-out. If nobody new signed
up in two weeks, bet 1 cannot tell us anything, and we say so.
