<!-- SPDX-License-Identifier: CC-BY-4.0 -->
# 0175. A daily browser job reads the pages nothing else can

Status: Accepted 2027-01-01 (lead on delegation)
Date: 2027-01-01
Serves promise: N4 (ADR [0131](0131-the-experience-promise-and-seven-promises.md))

## Why

A robot test without a Firecrawl key loads its page directly, and asks Jina Reader when the page draws its text in the
browser. Jina refuses our server's address without a key. So seven tests of the operator's own apps checked nothing:
every run said "skipped". An edge function cannot open a browser.

## Decision

1. **A job of our own public CI opens these pages, once a day.** It is `robot-pages` in `e2e-realworld.yml`. It brings the
   text a page shows, and the addresses its links lead to, to `qa-story-runner`, and the result is a normal run: same row, same count, same messages.
2. **The job is trusted with the text and nothing else.** The address, the words to look for and the verdict stay on the
   server. A body that carries any of them is refused.
3. **Its key is a GitHub identity token,** checked as for `sdk-versions-cron`: our repository and owner by number, this
   workflow file, master, on the schedule or by hand. No secret is stored anywhere. With this token `qa-story-runner`
   answers only this entry; the scheduled and the manual runs stay out of reach.
4. **Only tests that wait for it:** switched on, approved, no clicks, a public https page, an app of the operator, and the
   schedule's own last run, within 48 hours, says "page reader unavailable". So a page the server can read by itself never comes here, and a
   customer's page is never opened in our CI.
5. **No text is no answer.** An error page, another site, an empty page or more than 400 KB sends nothing, and the test
   stays skipped. A skipped test never counts as passed.
6. **The job installs nothing.** Whatever runs in it can ask for a token. It uses Node's own modules and the Chrome of the
   runner image, with a clean environment and its own profile. Its public log shows numbers only.

## What gets worse

- These tests are checked once a day, not at their own times.
- A page that breaks so badly that it stays blank sends nothing (point 5). Its test keeps its last result, and the job only
  warns that a page could not be read.
- A trusted workflow file has a fixed name: renaming `e2e-realworld.yml` closes the entry until the policy in
  `_shared/github-oidc.ts` is changed too. A test compares the two.
- Somebody who can push to master could send a false text. They could also change the server.

## Not chosen

- **A Jina or Firecrawl key:** one more account and secret to keep, for seven pages. It stays possible, and these tests then
  leave the job by themselves.
- **The nightly console run:** every push to master cancels it, so a day could pass without a check.
- **Playwright in the job:** its install would run other people's code beside the token.
