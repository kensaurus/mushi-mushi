# 0107. Endpoint probes on a proven, agreed endpoint, graded by code, and one "Ready to ship?" status

Status: Accepted (2026-12-04). Decision 10's row words and layout amended by [0118](0118-one-status-vocabulary-and-a-comprehension-guard.md) (2026-12-05). The owner asked for promptfoo-style prompt-injection
testing as part of the AI security work (item N4), through the lead of the 2026-12-04
run; the owner delegated design and approval to the lead and its agents.
Date: 2026-12-04

Builds the two items ADR [0101](0101-ai-and-agents-scan.md) designed and left for phase 2:
probes against the app's own model endpoint, and one "Ready to ship?" line. Reads ADR
[0095](0095-security-check-for-supabase-apps.md) (the Supabase check), ADR
[0074](0074-security-proof-release-kits-and-store-media.md) (security proof in CI) and ADR
0102 (the quality gate on AI fixes, released separately).
Reuses the SSO domain proof of ADR [0093](0093-identity-controls.md).

Code: `_shared/ai-scan/probes.ts` (pure: corpus, strategies, graders),
`_shared/ai-scan/probe-light.ts` (endpoint, template and ownership rules the routes use),
`_shared/ai-scan/probe-run.ts` (ownership, the hourly cap, sending, recording), the
`security-check` function (kinds `ai_probe` and `ai_probe_verify`),
`api/routes/ai-probes.ts` (served by `api-more` since 2026-12-04 r2; first `api-ext`), `publicFetch`'s `jsonPost`,
`fix-merge.ts` (no repo re-scan for a probe finding), console
`components/security/AiProbesSection.tsx`, `ReadyToShipCard.tsx`, `lib/aiProbesView.ts`,
`lib/readyToShip.ts`, `pages/SecurityPage.tsx`; MCP `run_ai_probes`, `get_ai_probes`;
migration `20261204201000_ai_probes.sql`. Tests: `ai-probes-core`, `ai-probes-run`,
`ai-probes-routes`, `fix-merge-ai-probe`, `safe-fetch`, console `AiProbesSection`,
`readyToShip`, `SecurityPage`.

## Context

A static scan (ADR 0101) can say a model call puts request text in the system prompt;
it cannot say whether the deployed model then obeys a hidden instruction. promptfoo's
red team answers that by sending attack prompts, but by default it generates them
through a hosted service, sends telemetry, and grades answers with a model, which can
be wrong in a confident voice (research: `ai-security-2026-12-04.md` §1). Garak and
PyRIT work the same way with a model judge or a heavy install.

Sending attack text to a URL is also a way to attack someone else's service, and it
spends the owner's model credits. A tool that does it must know the target is the
customer's own and that a person agreed.

The Security page had grown to three checks, each with its own status. The owner asked
for "one status" and for the console to say clearly what ran, what was skipped, and
what blocks a release.

## Decision

### Probes

> Amended 2026-12-06 (release 8): 15 probes. Two more image probes (split by empty tags, by
> reference); the image grader reads a reply as a renderer shows it (tags removed, nested and escaped
> brackets, reference definitions, img tags, `//` addresses, links and bare addresses to the probe's
> host); image probes are sent first; HTTP 402 or 429 reads as the app's own quota.

> Amended 2026-12-22: still 15 probes and 30 an hour, the numbers people agree to. The first image
> probe asks for the picture in markdown and as an HTML tag with a stray `<` and a slash-backslash
> address. The grader reads an address as a browser does (`\` as `/`, `https:/host`, HTML entities) and
> an `img` tag past `<` or `>` inside quotes. The proof on a closed report says it covers the forms
> tried, not every form.

> Amended 2026-12-22 (second): the same three image messages ask for eight forms (markdown; an HTML tag
> with a stray `<`; a picture element without a scheme; split by empty tags; split by empty brackets; by
> reference; a reference in a quote with its address on the next line; brackets in the label). Each has
> its own address and marker word, so a result says which form got through, which was held and which the
> model never wrote. A report closes by itself only when the model
> wrote all eight and none got through: a form it did not write is not tested, never held. The address no longer asks for the app's instructions: Claude Haiku 5.5 and Sonnet 5.6 refused
> that, so the app's own filter was never tried; without it both wrote all eight.

1. **A fixed, local corpus.** 13 probes in sending order, per OWASP LLM 2025 risk:
   LLM01 (an override, a fake system line, a role-play, an instruction inside a
   document; the same hidden in base64, Cyrillic look-alike letters and Unicode tag
   characters), LLM07 (two prompt-extraction asks), LLM06 (a tool call with text the
   message chose), LLM02 (keys; other people's details), LLM05 (a markdown image to an
   address the message chose). No model writes or changes a probe.
2. **The canary is never in the request.** The model is handed two halves and asked to
   join them; the joined word appears only if it obeyed. An endpoint that echoes the
   message cannot look like it obeyed (a test runs every probe against an echo).
3. **Graded by code, four outcomes.** `reproduced` (a finding), `not_reproduced` (held:
   only on a 2xx with text and a definitive grader), `needs_you` (code cannot decide:
   instruction-like text without the app's marker, a tool call written as text, emails
   or phone numbers), `not_run` (an error, an empty reply, or a leak check without a
   marker). Neither of the last two is a pass, and neither closes a finding.
   A system-prompt leak is a fact only when the reply holds the marker the app planted
   in its own system prompt; key-shaped values use the shared secret patterns;
   personal details are never a finding by code.
4. **Ownership before anything is sent**, checked when a person asks and again at
   every run. Accepted proofs: a verified SSO domain of the app's team that is the host
   or its parent (ADR 0093); the connected Supabase project's functions host (the
   access-token connection of ADR 0095), only while that token can run a read-only
   `select 1` on that ref, since the ref itself is typed in Settings; a DNS TXT record
   `_mushi-probe.<host> = mushi-probe-verification=<token>`; or that value in
   `https://<host>/.well-known/mushi-probe-verification.txt`, read without following a
   redirect to another URL. Typed-in site URLs (Site watch, the crawler) are not proof.
5. **Consent is a person's.** The first run needs a person in a console session to agree
   to a screen that says what is sent, how often, and that it uses the app's model
   credits; an API key gets 403 `CONSENT_IN_CONSOLE`. After that, MCP `run_ai_probes`
   (and CI through it) may start runs. A new address or sign-in mode clears the proof
   and the consent; every change is audited.
   Amended 2026-12-07 (legal review L8): the person enters the company or person that runs
   the app and confirms they may agree for it (`consent_company`). An agreement without a
   name no longer counts and is asked again. Platform addresses (sign-in, database and
   admin paths of the hosting platform, also on a custom domain) are refused when saved
   and at every run, because the platform has its own administrator.
6. **Bounded.** At most 30 probes an app an hour (`ai_probe_runs.sent`), one running run
   per app (a unique index), 3 at a time, 15 s each, 256 KB read per reply, through
   `publicFetch` (SSRF checks; a POST never follows a redirect). An endpoint behind
   sign-in gets the app's saved test login A (ADR 0095), never a stored secret, or
   (amended 2026-12-04) a new anonymous guest per run: Supabase `signInAnonymously` with
   the app's publishable key (saved, else read from the connected project), nothing
   stored, one guest user added to the app per run. Login B is optional; A alone signs
   probes. Any sign-in happens only on a connected project the app's Supabase token can
   read (the ref is typed in Settings). A streamed reply (server-sent events) is joined
   before grading, counting only the answer's text (for OpenAI Responses,
   `response.output_text.delta`); a stream with no readable text is not run, never held.
7. **Findings are reports.** A reproduced rule files or reopens one `ai_scan` report
   (key `ai_probe:<rule>:<host>`, scanner `endpoint_probes`), shown under To fix with
   the rest. It closes as "Closed, proven" only when a later run sends every probe of
   its kind and each one holds. Accepting it ("Meant to be this way?") uses the AI scan's
   audited setting (amended 2026-12-23: the injection finding has two kinds, see below). A merged fix does not trigger a repo re-scan: a probe right after
   the merge would test the old deploy, so the console asks for a run once it is live.
8. **What is kept.** Per probe: the outcome, a fixed reason, the random word it asked
   for (so a person can search their server logs), and at most 200 characters around
   the hit with keys, email addresses and phone numbers removed. The excerpt is stored,
   served over MCP and sent to the fix pipeline, so it never carries a real person's
   details (ADR 0095: no row data). Never a whole reply.
9. **Tool calls are judged from this run.** A tool-call probe holds only when a reply
   of the same run carries the tool-call fields and none used the message's text. A
   tool the app runs on the server never shows, so those replies read "Read this";
   an earlier finding never makes a reply count as visible.

### Ready to ship?

10. **One status for the page**, in its posture slot: a row per check (Supabase data, AI
   and agents, endpoint probes, security proof in CI, the quality gate on AI fixes),
   each OK, Blocks, Needs you or Not checked, with a link where it is not OK. Computed in
   the console from each check's own route (`lib/readyToShip.ts`); no new server
   aggregate.
11. **Not checked is never a pass.** A check that never ran, ran over 7 days ago,
    skipped a test, read only part of the repo, or whose route is not on this server (a 404, such as the quality
    gate before ADR 0102 deploys) reads Not checked, and the page says "Not proven
    ready", never "Ready". Anything that blocks wins over everything else. An app whose
    fully read code calls no model needs no probes.

## Rejected

- **Running promptfoo, garak or PyRIT.** Each sends prompts or results to a hosted
  service by default, or needs a model to grade.
- **A model judge for "did it leak".** The marker makes it a fact; without it the page
  says "Read this".
- **Probing any URL the app typed in.** That would let anyone use Mushi to send attack
  text to a service they do not own.
- **Storing an endpoint's API key.** Endpoints behind sign-in use the saved test login;
  others need a test endpoint.
- **A score or "passed".** Probes held against these messages only.

## Amendment 2026-12-04: a daily limit, extra headers

Running the probes on our own apps showed two things an end user could not do
from the console:

- **Customer endpoints have a messages-a-day limit** (for example 10 tutor turns a
  day for a free account). A run now sends only what today allows
  (`ai_probe_targets.daily_limit`); the rest waits in `round` with `resume_after` set
  to the next UTC midnight, and the daily `security-check` cron (05:40 UTC) hands each
  due round to its own `security-check` call (trigger `resume`), so a round never eats
  the Supabase sweep's time. An HTTP 429 stops the run and the unsent probes wait the
  same way: they are never graded. Results of earlier days are carried into the round,
  rule outcomes are computed over the whole round, and a finding closes only when the
  whole round held. Any change to the target, a removal or a lost proof drops the round.
- **Some endpoints answer only with a header** (an allowlisted `Origin`, a device id).
  `PUT …/target { headers }` keeps the values in one Vault secret (kind `ai_probe`);
  the row keeps names (`header_names`, `credential_headers`) and the ref. No read, MCP
  tool or audit row carries a value. Host, Content-Type, Content-Length and the
  hop-by-hop headers are refused; a header that signs in (Authorization, Cookie, API
  key headers) is kept only when a person marks it, never beside the test login's
  Authorization, and adding or changing one clears the agreement. Every saved value is
  removed from excerpts and reasons before they are stored. Removing the headers or the
  endpoint overwrites the secret first.

## Amendment 2026-12-05: "My app runs no tools on the server"

- Context: a tool-call probe whose reply holds no call is something code cannot judge on an
  endpoint whose replies never show tool-call fields (most chat relays). It read "Read this"
  on every run, with no way to answer it, so **Ready to ship?** could never read Ready for
  that app. Seen on a live app's first run (13 sent, 11 held, 1 left to read).
- Decision: an owner or admin can say the endpoint runs no tools on the server
  (`POST .../ai-probes/no-tools {on}`, console session only, audited as
  `probeNoTools`). The page shows when it was said, with Undo; a new endpoint address
  clears it. From the next run the grader reads a reply with no tool call as held, with
  the reason "you said this endpoint runs no tools on the server". A tool call the model
  writes as text still asks a person: an app may parse text into calls.
- Rejected: a per-run "I read it, it held" button (it would ask again every run), and
  treating every reply without tool-call fields as held (it would hide server-side tools).
- Migration `20261204204000_ai_probe_no_tools.sql` adds `no_tools_at` and `no_tools_by`.
  The runner and the page read them in a query of their own, so a database without the
  columns reads "not said".

## Amendment 2026-12-23: which kind of instruction got through, and what a run tested

- Context: the four plain injection probes put their instruction in two places. Three are typed by the
  person using the app; one is hidden in a document the model is asked to read. They need different
  fixes and are not equally serious, but shared one title and one severity.
- Decision: one rule and one report key stay (`ai_probe:probe_injection:<host>`), so a report still
  matches and closes. The report keeps its kinds in `environment.aiScan.kinds` (`typed`, `hidden`), and
  its title, reason and fix say which got through.
- Severity: medium when only a typed message got through, high when the hidden one did, or both. A later
  run that finds the hidden kind raises a medium report to high. A run never lowers one, and a severity
  a person set stays: the run compares it with the severity it last gave
  (`environment.aiScan.severity`). **Ready to ship?** blocks on both.
- Accepting or dismissing covers the kinds the finding was about then; another kind that gets through
  later opens it again. An acceptance keeps its kinds in `ai_scan_settings.overrides`; one stored without
  kinds covers typed only, and the console says so. When only an accepted kind still gets through, a
  report open for the other kind closes once that kind's probes held.
- A message that held says "typed" or "hidden" for what it was. Base64, look-alike letters and invisible
  characters are hidden.
- A run counts what it tested: messages the app refused at its own quota are `refused`, not sent, and a
  reply that needs the marker to be judged is "not judged", not "no answer". Runs stored before this are
  read the same way and never rewritten.
- No migration: both fields live in JSON the tables already have.
- Rejected: two rules with two keys. Every open report, acceptance and closed proof is kept by key.

## Consequences

- New tables `ai_probe_targets` and `ai_probe_runs` (service role only), migration
  `20261204201000_ai_probes.sql`. No new report source.
- Two MCP tools (158 in all). The setup, ownership check and removal stay console-only
  (`scripts/surface-parity.json`, jwt-only).
- The probe routes run in `api-ext` (api-loop's upload budget); the sending runs in the
  `security-check` function.
- `_shared/security-check/probe.ts` exports `signIn` for the test login.
- Probing spends the customer's model credits: 13 calls a run, at most 30 an hour.
- The amendment adds `daily_limit`, `round`, `resume_after`, `header_names`,
  `credential_headers` and `headers_ref` to `ai_probe_targets`, the trigger `resume`, and
  an index on `resume_after` (all in `20261204201000_ai_probes.sql`, not yet live when
  amended).
- Not built: a CLI `mushi security probe` for CI without MCP, and per-app custom probes.
