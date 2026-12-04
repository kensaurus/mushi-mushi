# Security check

Source: https://kensaur.us/mushi-mushi/docs/admin/security

---
title: Security check
description: Find what your Supabase data leaves open, prove it with a live test on your own project, fix it with a migration pull request, and prove it closed.
---

# Security check

**Route:** `/security` (sidebar: **Security**, between Fixes and Connect)

> **Scenario:** You built your app with an AI coding tool on Supabase. You want
> to know whether anyone with your app's public key can read your users' data,
> fix it, and know for sure that the fix worked.

- Connect your Supabase project first (**Connect › Supabase**). Mushi tests only a project you connected with your own access token.
- Press **Scan now**. Mushi reads your project's settings (read-only), then runs live tests with your public key.
- Fix the open findings from the top with **Fix it**, or press **Fix all**. A coding agent opens a pull request with the migration.
- Tick the findings that are meant to be this way, give one reason, and accept them all at once. Or set them for later.
- Every action ends on a **Result** panel: what started, what was accepted, what failed and why, what was skipped and why, and what the last scan did not check.
- After the pull request merges and you apply the migration, Mushi re-tests the finding. It closes as **Closed, proven** only when the re-test no longer finds it.

## What it checks

Mushi's own rules, kept in the open in `security-rules.json`. No third-party rule packs.

| Rule | What it finds | Severity before a live test | Severity a live test can prove |
| --- | --- | --- | --- |
| Table open to the internet | A table with row level security off that the public or signed-in role can reach | High | Critical |
| Anyone can read user data | A read policy `USING (true)` for anyone, on a table with a user column or personal-looking columns | High (Medium when it only has a user column) | Critical (High when it only has a user column) |
| Any signed-in user can read everyone's rows | A read policy `USING (true)` for signed-in users on a table with a user column. Anyone can sign up, so this is not a protection | Medium. With anonymous sign-ins on, scored like a public read: High when it has personal-looking columns | High, with two test logins |
| Anyone can change rows | An insert, update or delete policy that is `(true)` for a client role | High (Medium for insert only) | High. Mushi never tests writes |
| View skips row level security | A view that runs as its owner, or a materialized view (it keeps a copy of its rows and has no row level security), that a client role can read | High | Critical |
| Supabase security advisor | Each lint from Supabase's own advisor. A lint about the same table joins the finding above | Advisor level, at most High | Same |
| Secret key shipped to browsers | A `service_role` or `sb_secret_` key in your live site's JavaScript | Critical when seen on the live site | Critical |
| Anyone can list your files | A public bucket with a policy that lets anyone list its files | Medium | High |

**Critical always means a live test proved it.** A finding from your settings
alone is at most High. A live test that reproduces a finding raises it one
step, so only a High finding can become Critical. No AI decides severity.

**Only columns the role can read count.** Mushi reads your column grants. A
user column or personal-looking column that the role is not granted is not
exposed. A table that everyone can read, with the user column hidden and no
personal-looking column granted, is public by design. It shows as Low, with
that reason, and gets no live test. The live read test selects only the
granted columns.

## Live tests

Live tests run only against the Supabase project you connected (`https://.supabase.co`), never against an address someone typed. Each test only reads.

| Test | What Mushi sends | What Mushi keeps |
| --- | --- | --- |
| Read with the public key | `GET /rest/v1/?select=*&limit=1` with only the public key | The status, an estimated row count, the column names and a SHA-256 of the response. Never a row's values. On a large table the count is Postgres's estimate, so a test never forces a full count |
| List files with the public key | A list request for one file name | How many names came back. Never the names |
| One user reads another (opt-in) | Signs in as your two test accounts and asks, as account A, for account B's rows by B's id | The counts. Never the rows, emails or tokens |
| Anonymous sign-ins | `GET /auth/v1/settings` with only the public key, and only when a signed-in finding depends on it | Whether anonymous sign-ins and sign-up are on. If both are, anyone can get a signed-in session without an email, so a signed-in finding is scored like a public read and says so |
| Secret keys in your live site | Reads your site's page and its own scripts: the `deploy.targets` URLs in `mushi.recipe.json`, else the site you set up for Site watch | The file, the line and a fingerprint of the key. Never the key |

A view or a table with nothing filtering it that holds no rows right now can't
prove anything: the read test says it can't say, never that the finding did not
reproduce.

Turn live tests off under **Security › Live tests**. Findings then come from
your settings only, can't be proven critical, and can't be closed by a live
test.

### Two test logins

To test whether one signed-in user can read another user's rows, add two
**test** accounts (never real ones) under **Security › Live tests**. Account B
needs at least one row of its own in each table you want tested. Mushi stores
the logins in Vault and keeps only references to them.

## What "nothing found" means

It means nothing was found in the checks that ran. It does not mean your app
is secure. The page lists every check that did not run and why, for example
"No live site URL for this app".

## Fixing a finding

**Fix it** sends the finding to your coding agent through the normal fix
pipeline. The finding carries a proposed migration:

- For a table with a user column, it turns on row level security and adds policies that check `auth.uid()` against that column, in one migration, so your app keeps working.
- For a table with no user column, it does not guess. Turning on row level security without a policy blocks every request from your app, so a person writes that policy.
- For a materialized view, it revokes it from the client roles, and also revokes every view that reads it, so none is left broken.
- For a Supabase advisor lint, the finding links Supabase's page for it. Lints with a mechanical fix carry a draft: a fixed `search_path` for each function, named with its arguments, or moving an extension out of `public`. Lints that need your choice (which functions signed-in users may call, GraphQL, `pg_net`) carry commented-out lines to choose from.
- An advisor lint at INFO level (a table with row level security on and no policy, which only your server can reach) is not a problem to fix. It has no **Fix it**; accept it if it is meant to be that way.

**Fix all** starts one fix for each open finding whose proposed migration
changes something. It asks first, with the count. Findings it leaves alone are
on the result with the reason: a fix is already running, an INFO lint has
nothing to fix, or the draft is only commented-out advice and needs your
choice (fix that one on its own, or accept it). Each fix is its own pull
request for you to review.

## Proving it closed

| State | What it means | What to do |
| --- | --- | --- |
| Open | Found and not fixed | **Fix it** |
| Fix in progress | A coding agent is writing the fix | Wait for the pull request |
| Merged, re-test pending | The fix merged; the re-test has not run yet | Apply the migration. Mushi re-tests when the fix merges and every day |
| Merged, not live yet | The fix merged, but your live project still shows the problem | Apply the migration, then **Re-test** |
| Closed, proven | A re-test proved it gone: a live test read no rows, or your settings no longer show it | Nothing |
| Fix later | Real, but a person chose to fix it later | Nothing until its day. It comes back open on that day, or press **Bring back now** |
| Accepted for this app | A person accepted it as meant to be this way | Nothing. It opens again if an accepted advisor lint names something new. **Reopen** it under Closed to undo |

A coding agent saying "already fixed" never closes a security finding. Only
the security check's own re-test does.

## When it's meant to be this way

Some tables are public on purpose, for example a product catalog. On an open
finding, open **Meant to be this way?**, say why, and press **Accept for this
app**. For many at once, tick them, write one reason, and press **Accept N as
meant to be**. Mushi records each table, view, bucket or advisor lint as
accepted for this app, with your reason, in the audit log, and closes its
report as "works as intended" in the same step. Later runs list it on the page
and file no report for it. The result panel says which were accepted and
which were skipped and why (a fix is running, it is already accepted, or the
latest scan does not list what an advisor lint names: scan again first).

To undo, open **Closed**, find it, and press **Reopen**. It counts as open
again, and the next scan re-tests it.

### Fix later

Some findings are real but can wait, for example until your users move to a
new app version. Tick them (or open **Meant to be this way?** on one), say
why, pick when it comes back (30 days to a year), and press **Fix later**.
They stay on the page under **Set for later**, are not counted as open, and
come back open on that day. The status line never says "nothing found" while
one waits. **Bring back now** ends the wait early. Past a year, accept it
instead.

An acceptance saved through the settings API instead of the button is applied
on the next run: the open report is dismissed the same way. An accepted
advisor lint covers the functions or tables it named when you accepted it. If
it names a new one later, the report opens again and says which.

Accepting is a person's choice, so it never shows as **Closed, proven**. Only
a person in a console session can accept a finding, put it off, reopen it, or
turn a rule off; API keys and editor agents cannot.

## From your editor (MCP)

| Tool | Scope | What it does |
| --- | --- | --- |
| `run_security_check` | `mcp:write` | Starts a check now (at most 6 an hour per app) |
| `list_security_findings` | `mcp:read` | The findings, their states, evidence and proposed migrations |
| `verify_fix` | `mcp:write` | Re-tests one finding after its fix merged |

## What Mushi needs

The Supabase access token the app already connected with (one project;
Database and Advisors at Read). Mushi reads the publishable key with it. A
read-only token is often not allowed to read the project's API keys. Then no
live test runs, and the page says so: the status line says "None was tested
live", and **Live tests** says "no public key" with Supabase's reason. Save
your publishable key under **Security › Live tests** and the next scan runs
the live tests. Mushi refuses a secret key there. **Live tests** says "public
key read from Supabase" only when the last run really used a key it read
there.
