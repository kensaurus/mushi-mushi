<!-- SPDX-License-Identifier: CC-BY-4.0 -->
# 0145. Audits file no faster than the app closes bugs

Status: Proposed (2026-12-17). Written by an agent from the owner's fifth review of the console.
Date: 2026-12-17
Serves promises: N4, N7 (ADR [0131](0131-the-experience-promise-and-seven-promises.md))
Builds on: ADR [0143](0143-how-a-finding-is-known-is-apart-from-who-filed-it.md)

## Context

On 2026-12-16 audits filed 317 findings and 3 fixes merged. A list that only grows hides what matters in
it. The filing route allowed 30 an hour for each app.

## Decision

1. **An audit may file, per app and day (UTC), as many findings as the app verifiably closed a day over
   the last 7 days, and at least one.** Closed means a fix shipped and has not come back, or someone
   verified it. Over that, the route answers 429 `FILING_LIMIT` and files nothing.
2. **Never held:** a verified or reproduced security hole or data loss, and anything someone ran into.
3. **The rest stays with the audit run**, counted as found, not filed.
4. **It applies to** an agent's own account, and to any filing that names an audit run. A person's
   filing, and a script's with an API key that names no run, keep the hourly limit only.
5. **Each detector has a record**: of its settled findings in 90 days, the share nobody acted on.
   Dismissed counts, and so does open for over 30 days. A duplicate, a report moved to another app and an
   accepted risk do not. Under 10 settled, there is no share.
6. **An audit over 10% files as suspected**, even when another model confirmed the finding, so it loses the
   exception in (2) too. Something reproduced keeps its level. Google's Tricorder kept the share of
   findings developers called not useful under about 10%, and dropped analyses that stayed above it
   ([Sadowski et al., ICSE 2015](https://www.cs.umd.edu/class/spring2019/cmsc414/papers/tricorder-building-a-program-analysis-ecosystem.pdf)).

## Consequences

- At the rates of mid-December every app's audits may file one finding a day.
- The limit rises by itself when fixes ship.
- An agent that uses an API key and names no audit run is not held. Its findings then have no detector,
  no verdict and stay suspected.

## Rejected

- **A fixed number a day**: too many for an app nobody works on, too few for one that ships daily.
- **Closing the oldest findings to make room**: that hides them, which is the problem.
