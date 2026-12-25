---
title: 607 open fix PRs, and the bottleneck was me
tags: [opensource, ai, devtools, productivity]
description: I built a tool where users report a bug and an AI drafts the fix. Then the fixes piled up, because somebody still had to click merge.
canonical_url: https://kensaur.us/mushi-mushi/docs/blog/auto-fix-loop
cover_image: https://kensaur.us/mushi-mushi/docs/social-preview/og-card.png
---

A report on my household budget app said that the fixed header covered the first
row of the list when you scrolled.

Nothing had crashed. My error tracker had nothing to show me, because for the
computer everything was fine.

That's the kind of bug I built [Mushi Mushi](https://github.com/kensaurus/mushi-mushi) for. You put a small "report a
bug" button in your app. Somebody taps it and types one sentence. An AI works out
the likely cause and drafts a fix, and you decide if it goes in.

The first half worked. Then came the part where I have to decide.

## 607

On 30 October I looked at my eight apps. There were 607 open pull requests with
fixes, for 584 reports.

An AI review had already read them, and for about 250 its answer was "merge". All
I had to do was put them in the queue, one by one.

None of them was in it. The queue was waiting for a person, and that person was
me. In the first version of this post I even explained why a human should click
merge every time. Then I didn't click.

## What happens to a report

1. **It arrives** with the sentence, the page, the browser and the last console
   and network events. If there is a screenshot, the person who reports can take
   it out before sending.
2. **A cheap first pass** reads it and says how sure it is. Nothing is thrown
   away. If it is very sure, the report keeps that short read and stops here. The
   first real report of an app always goes on.
3. **Duplicates join up.** If it looks like an earlier report, it goes into the
   same group. If that group already has a diagnosis, it doesn't cost another one.
4. **A second model reads the rest**, together with code from your repo if you
   connected it. It writes down the likely cause, how bad it is and how sure it is.
5. **The fix**, if you've switched that on. You can hand it to a coding agent you
   already use, such as Cursor (now Grok Build). Nearly all of my 607 were made that way. There is
   also a built-in fixer. It gets no tools and no shell and can only answer "find
   this text, replace it with that". If one file would change by more than 200
   lines, it stops. You can change that number.
6. **The review.** Another AI call reads the pull request and says merge, fix
   first, or hold. It runs on your own AI key. Without one there is no review.
7. **The merge.** That's where all 607 were standing.

## Why I didn't just merge everything

A wrong fix costs more than a slow one. Somebody reports a bug and hears that it's
fixed, but it isn't, or something else is broken now. I wouldn't write a second
time.

And the fixes aren't always good. On that same day the review said "hold" for 157
of them. I closed the draft for that covered row without merging it. Another one,
for a different app, changed no code at all. It added a sentence to a document and
said a human should look at the rest.

## So I gave away one click

Each app has a switch now, called **Decide for me**. It's off until you turn it
on. With it on, Mushi Mushi puts the fixes that the review approved into the
queue. It closes the ones the review keeps turning down and tries again, a limited
number of times. If a change looks risky, it waits for a person instead.

Two things are still checked before a merge. The review has to say "merge" for
exactly that version of the code, and the tests have to be green. If an app has no
tests, nothing merges by itself unless you allow it. If the review says "hold",
only a person can overrule it, and has to write down why.

The next step is stricter: a fix only goes in with a test that fails without it
and passes with it. That's still [in progress](https://kensaur.us/mushi-mushi/docs/roadmap).

## What I'd tell you if you use coding agents

Count what's waiting for you. How many fixes got written tells you nothing about
how many arrived.

Decide what you need to see before a merge, and turn it into a check that runs
every time. Mine is two things.

If a check says no, let only a person overrule it. The yes can run without you.
Mine had piled up.

## If you want to look at it

You can see [a sample diagnosis](https://kensaur.us/mushi-mushi/docs/demo/diagnosis) without signing up. The SDKs
are MIT, the server is AGPLv3, and you can [host it yourself](https://kensaur.us/mushi-mushi/docs/self-hosting)
with your own AI key. The hosted version is free for 3 apps and 300 diagnoses a
month ([prices](https://kensaur.us/mushi-mushi/docs/pricing)). It's early, and I'm still its biggest user.

How many pull requests from an AI are waiting for you right now?

## What changed in this post

- **24 December 2026:** rewritten. An earlier version opened with people telling me
  about a login button on an iPad. I have no record of that, so it's gone. It also
  said the first pass drops spam. It drops nothing.
- **20 December 2026:** it said Sentry only sees what your code throws. Sentry also
  has a [User Feedback widget](https://docs.sentry.io/platforms/javascript/user-feedback/).
- **3 and 17 November 2026:** the models, the fix steps and the review step were
  corrected to match the code, and "Decide for me" was added.
- **29 October 2026:** the first version promised "60 seconds" from report to draft.
  I had never measured that. A number for how often an AI judge agreed had no
  source, so it went too. What I do measure is on the [proof page](https://kensaur.us/mushi-mushi/docs/proof).
