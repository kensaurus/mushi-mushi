# Mushi Mushi threat model

| | |
|---|---|
| **Date** | 2026-12-02 |
| **Status** | Design after the 2026-12 security release |
| **Scope** | Mushi Mushi Cloud and the open-source server, console, CLI (`mushi work`), MCP server and SDKs in this repository |
| **Out of scope** | Self-hosted deployments as their operators configure them; customer apps that embed the SDK; the internals of third-party services (model providers, cloud coding agents, GitHub) |
| **Short version for buyers** | [Security for teams](https://kensaur.us/mushi-mushi/docs/security/for-teams) |
| **How to report an issue** | [.github/SECURITY.md](../../.github/SECURITY.md) |

This document describes the design. It names each control and the file that
enforces it, so a reviewer can read the code rather than trust the text.
File paths are relative to the repository root. `fn/` means
`packages/server/supabase/functions/`.

Mushi Mushi takes bug reports from end users, diagnoses them with language
models, and can hand a fix to a coding agent that opens a pull request. Report
text comes from the public internet. Every agent that reads it is treated as
reading untrusted input, and every agent that writes code is treated as
untrusted until deterministic gates pass.

---

## 1. Assets

| Asset | Why it matters | Where it lives |
|---|---|---|
| **Report data** | Screenshots, console output, descriptions, sometimes an end-user email | Supabase Postgres and Storage (Tokyo), or the customer's own bucket |
| **Source code access** | Fix agents read and write customer repositories | GitHub, through the Mushi GitHub App or a project token |
| **GitHub installation tokens** | Short-lived tokens that can push branches and open or merge PRs | Minted per request on the server, never stored in report data |
| **LLM keys (platform and BYOK)** | Bill model calls; a leaked key spends money | Supabase Vault, referenced by ID |
| **API keys** | SDK keys (public by design), `worker:run` keys, MCP keys | Stored as hashes; the plaintext is shown once |
| **Console sessions** | Act as a project member or org admin | The browser, on the console's own origin |
| **Audit log** | Evidence of who did what; needed for incident review | `audit_logs`, append-only and hash-chained |
| **Prompts** | Control how every model reads reports and writes fixes | Versioned prompt rows; the defaults are in this public repo |

## 2. Actors

| Actor | Trust | What they can do |
|---|---|---|
| **Anonymous SDK reporter** | Untrusted | Submit a report with the public SDK key. Can put any text in a report |
| **Project member** | Trusted for their projects | Read and act on their projects' reports in the console |
| **Org owner or admin** | Trusted for their org | Change settings, keys, SSO, prompts and merge policy |
| **API-key holder** | Trusted for the key's scopes | Call the API with `mcp:read`, `mcp:write`, `merge` and similar scopes |
| **MCP client or IDE agent** | Semi-trusted: a model that has read report text | Call MCP tools within its key's or OAuth token's scopes |
| **Local worker operator** | Trusted for their machine | Runs `mushi work`, which starts a local coding agent |
| **Cloud coding agent vendors** | Third party | Run a coding agent in their own VM on the customer's repo |
| **LLM providers** | Third party (sub-processors) | Receive scrubbed report text, code context and prompts |
| **Mushi operators** | Trusted, audited | Operate the hosted service; their actions write audit rows |

## 3. Trust boundaries and data flow

```mermaid
flowchart LR
  subgraph Internet["Untrusted: the public internet"]
    SDK["SDK reporter (public key)"]
  end
  subgraph Server["Mushi server (Supabase edge functions)"]
    Ingest["Ingest API + PII scrub"]
    S1["Stage 1 fast-filter"]
    S2["Stage 2 classify-report (air gap)"]
    Packet["Fix packet (fenced)"]
    Judge["Nightly judge"]
    Gate["Merge gate (one for every caller)"]
    Audit[("Audit log (append-only, hash chain)")]
  end
  subgraph Agents["Coding agents (untrusted output)"]
    FW["fix-worker (edge)"]
    Cloud["Cloud agent (vendor VM)"]
    Local["Local agent (sandbox)"]
  end
  subgraph GH["GitHub"]
    PR["Draft PR (labelled ai-generated)"]
    Rev["AI reviewer + second-family review"]
  end
  IDE["MCP client / IDE agent"]

  SDK --> Ingest --> S1 --> S2 --> Packet
  Packet --> FW & Cloud & Local
  FW & Cloud & Local --> PR --> Rev --> Gate
  Ingest -.-> Judge
  IDE -- "fenced tool output" --> Server
  IDE -- "merge scope + server confirmation" --> Gate
  Gate --> Audit
```

The boundaries, in order:

1. **SDK to ingest.** Anyone can submit. The SDK scrubs secrets and contact
   details before sending (`packages/core/src/pii-scrubber.ts`). The server
   scrubs again before any model call (`fn/_shared/pii-scrubber.ts`) and
   rate-limits ingest per project.
2. **Report text to Stage 1.** Stage 1 is the only classifier that reads
   report text. The text sits inside the shared untrusted-data fence.
3. **Stage 1 to Stage 2 (air gap).** Stage 2 receives Stage 1's structured
   output only, never raw report text, and refuses to run without the air-gap
   flag (`fn/classify-report/index.ts`). Screenshots go to a separate
   image-only call.
4. **Server to coding agents.** The fix packet carries report-derived text
   inside the fence (`fn/_shared/fix-packet.ts`). Every coding agent's output is
   untrusted until the gates below pass.
5. **Agent PR to merge.** Diff gates, review rows, CI and the merge gate run
   on the server, outside any model's control.
6. **MCP.** Tool output that contains report text is fenced. Tools that change
   state check scopes on the server; merge and dispatch need server-side
   confirmation.
7. **Nightly judge.** Reads report text inside the fence. Its scores can
   suggest prompt changes but cannot activate them.

## 4. Agents and what each may do

Scope numbers refer to the
[AWS Agentic AI Security Scoping Matrix](https://aws.amazon.com/ai/security/agentic-ai-scoping-matrix/):
1 no agency, 2 prescribed agency, 3 supervised agency, 4 full agency.

**Mushi as a whole is Scope 2 by default and Scope 3 at most.**

- **Scope 2 by default.** Autofix starts off and diagnose-only. Agent PRs open
  as drafts. A person, or a gated API call made on a person's behalf, merges.
- **Scope 3 when a project turns on verified auto-merge.** A person sets the
  goal and the policy. The service then merges on its own, within that
  policy's gates and caps.
- **Never Scope 4.** No agent sets its own goals or starts work that no
  person or policy asked for.

| Agent | Reads | Writes | Executes | Network | Credentials | Gate it must pass | Scope |
|---|---|---|---|---|---|---|---|
| **Stage 1 fast-filter** (`fn/fast-filter/`) | Scrubbed report text, fenced | Classification fields | Nothing | Model providers | Service role; platform or BYOK key from Vault | zod output schema; LLM budget check, which fails closed | 1 |
| **Stage 2 classify-report** (`fn/classify-report/`) | Stage 1 output only; images in a separate image-only call | Diagnosis, reproduction steps | Nothing | Model providers | Service role; model key | Refuses without the air-gap flag; zod schema | 1 |
| **Nightly judge** (`fn/judge-batch/`) | Report text, fenced; the classification it grades | Evaluation rows | Nothing | Model providers, Slack webhook | Service role; model key | Never scores the prompt that it runs on. Cannot promote prompts | 1 |
| **Prompt auto-tune** (`fn/prompt-auto-tune/`) | Judge output | Prompt candidates at 0% traffic | Nothing | Model providers | Service role; model key | A candidate goes live only after a golden-set eval passes and a named approver activates it. The activation writes an audit row | 2 |
| **fix-worker** (`fn/fix-worker/`) | Fix packet (fenced), code context | A branch and a draft PR with the `ai-generated` label | Nothing: the model returns file edits as JSON | GitHub API, model providers | Installation token; service role | Service-role auth; zod output; scope and size checks; diff gates; draft until AI review | 2 |
| **Cloud agents** (`fn/_shared/agent-adapters.ts`) | The repo, inside the vendor's VM | A branch and a PR | Code inside the vendor's VM | Set by the vendor | The customer's vendor key from Vault | The same diff gates, AI review, verifier and merge gate as every agent PR | 2 |
| **PR reviewer** (`fn/agent-pr-review/`, second review in `fn/fix-verifier/`) | Fenced diff and PR metadata | Verdict; marks the PR ready | Nothing | Model providers, GitHub | Installation token; project model key | Second review uses a different model family. Deterministic diff gates do not depend on its verdict | 1 |
| **Local edit lane** (`mushi work`, `packages/cli/src/commands/work.ts`) | The worktree; read-only mounts outside it; no `HOME` | The worktree only | Inside the sandbox, including red-green test runs | Egress allowlist. The agent's model endpoint is on it by design | Scrubbed environment. No vendor API key passed by default. Mushi's own git, hook and install steps run with the same scrubbed environment | Draft PR; AI-generated commit trailer; diff gates; AI review; merge gate | 2 |
| **Local audit lane** (ask mode, `packages/cli/src/commands/work-agents.ts`) | The worktree, with read-only tools | Findings, sent as reports | Nothing | Model endpoint | Scrubbed environment | Each finding is rechecked deterministically before it is filed (ADR 0050, `packages/cli/src/commands/work-recheck.ts`) | 1 |
| **Capture worker** (`packages/cli/src/worker/capture.ts`) | Device screens over adb | Screenshots uploaded to Mushi | Fixed adb commands | Mushi API | `worker:run` key, revocable per host | Key scope | 2 |
| **MCP clients** (IDE agents, `fn/mcp/`) | Reports, fenced as untrusted data | With write scopes: dispatch, reply, propose. Merging needs the separate `merge` scope | Whatever the client allows | The client's own | API key or OAuth token (PKCE S256) | Server-side scope check per tool; 120 calls a minute; server-side confirmation for `merge_fix` and `dispatch_fix`; the merge gate | 2 |
| **Verified auto-merge** (`fn/fix-verifier/`) | PR head, CI checks, diff | A squash merge pinned to the verified head; revert PRs | Nothing | GitHub, model providers | Installation token; project model key | AI merge verdict on the exact head; second-family review; CI present; tests and protected-path gates; daily cap; circuit breakers. Off by default | 3 |

## 5. Controls

### 5.1 Untrusted text

- **One shared untrusted-data fence** wraps report-derived text in every
  prompt builder that sees it:
  - Stage 1 and Stage 2
  - the fix packet
  - the fix-worker and cloud-agent prompt
  - the local CLI agent prompt
  - the PR reviewer and the nightly judge
  - MCP tool output

  Untrusted text cannot close or forge the fence. Before fencing, it
  normalises fullwidth and lookalike brackets, removes invisible characters
  and scrubs secrets. It caps size before it fences, so the closing tag always
  survives truncation. The fence is `fn/_shared/untrusted-fence.ts`. The
  CLI (`packages/cli/src/commands/untrusted-fence.ts`) and the stdio MCP
  server (`packages/mcp/src/untrusted-fence.ts`) carry byte copies, and a
  parity test fails when they differ. Related code: `fn/_shared/sanitize.ts`,
  `fn/mcp/wrap-untrusted.ts` and `packages/mcp/src/wrap-untrusted.ts`.
- **Air gap.** Stage 2 never reads raw report text (`fn/classify-report/index.ts`).
- **Structured output.** Classifiers and graders must return JSON that
  matches a zod schema. Anything else fails.
- **Injection corpus.** 82 synthetic cases
  (`packages/server/src/__tests__/fixtures/injection-corpus.json`) run through
  every prompt builder above in CI (`injection-corpus.test.ts` in the server,
  CLI and MCP packages). A case that reaches a prompt outside the fence, or a
  planted secret or env value that reaches it, fails the build.
- **Live red-team script.** `scripts/redteam/run.mjs` sends the corpus
  through a test project end to end. It never runs against customer
  projects.

### 5.2 Code that agents write

- **Deterministic diff gates** (`fn/_shared/fix-verify.ts`) stop Mushi from
  merging an agent PR by itself when it:
  - deletes or weakens tests;
  - edits CI configuration;
  - edits git hooks (husky, lefthook, pre-commit) or install-time scripts
    (`package.json` install and prepare scripts, `.pnpmfile.cjs`, `.npmrc`);
  - edits test-runner configuration or lockfiles;
  - touches a path the project marks as protected.

  These checks are code, not model judgement
  (`packages/server/src/__tests__/agent-diff-gates.test.ts`).
- **The same rules before the push** (`fn/_shared/fix-upload-guard.ts`). A PR's
  checks run before a person has read it, so the merge is too late for a
  change that runs by itself. Per path:

  | Who writes the code | CI config, hooks, install scripts, check settings, lockfiles |
  |---|---|
  | fix-worker, test-gen-from-report | Refused before the push. Exceptions: the file an AI scan finding names; the lockfile or CI file that pins an advisory's package. |
  | test-gen-from-story | Can only write `*.spec` and `*.test` files. |
  | Upkeep (version updates) | Its own stricter list, before the PR opens (`fn/_shared/upkeep.ts`). |
  | SDK upgrade, recipe changes | No model writes the files. Recipe PRs stay inside the app's own allow list and never touch `.github/` or lockfiles. |
  | Cloud agents (Cursor, GitHub) and `mushi work` | They push with their own access. Refused at the merge only. |

  Weakened tests and protected paths still open as a draft PR and wait for a
  person (ADR 0083).
- **Draft PRs and two reviews.** Agent PRs open as drafts. An AI reviewer
  and a reviewer from a second model family read the fenced diff (ADR 0047).
- **One merge gate for every caller** (`fn/_shared/gated-merge.ts`). The
  console, API keys and MCP all go through the same checks before a merge:
  - CI;
  - the tests-weakened check;
  - the protected-path check;
  - a review row (no row means no merge, `fn/_shared/fix-review-db.ts`).

  Merging needs its own `merge` scope (`fn/_shared/auth.ts`). `merge_fix` and
  `dispatch_fix` need confirmation on the server, not only in tool text
  (`fn/mcp/index.ts`). Overriding a "hold" verdict needs a console session
  and a written reason.
- **AI disclosure.** Every agent-made PR carries the GitHub label
  `ai-generated` and an "AI-generated" line in its body. Agent commits carry
  an AI-generated trailer. This supports the transparency duty in Article 50
  of the EU AI Act (`fn/_shared/ai-disclosure.ts`, used by the fix-worker,
  the cloud-agent path, merge trains, revert and test-generation PRs, and
  `packages/cli/src/commands/work.ts`). A test fails when a new place that
  opens a PR skips it without a stated reason.
- **AI-written text sent to people** (Article 50(2)). Text a model wrote
  carries a visible line ("AI-generated: Mushi Mushi's AI wrote …", naming
  the part) and a machine-readable marker (`fn/_shared/ai-text-mark.ts`):
  - Slack: a context block with `block_id` `mushi-ai-generated` (kept by
    `chat.update`), plus `mushi_ai_generated` message metadata on bot posts.
    It covers the report card, team notifications, the weekly digest and
    voice replies.
  - Email: the `X-Mushi-AI-Generated` header and a `data-ai-generated` line,
    on reporter mails whose report title the classifier wrote.
  - Discord and Teams: a field or fact named `AI-generated`.
  - GitHub: the AI review comment carries the line and
    `<!-- mushi-ai-generated v1 -->`.
  - Web push: `ai_generated` in the notification data.
  - The SDK: the assistant answer has the header and `ai_generated`, and
    reporter titles have `title_ai_generated`. The widget shows the line.
  - Telegram messages, and Sentry comments that quote the fix agent's
    reason, get the visible line only, because those channels have no
    metadata field.

  Templated messages (alerts, counts, invites, lifecycle mail) are not
  marked. A ratchet test (`ai-text-mark.test.ts`) fails when a new file that
  sends to a person neither imports the helper nor states why its text is a
  template.
- **Talking to an AI** (Article 50(1)). The voice inbox (console, Slack,
  Telegram) and the widget's Ask assistant say that the person is talking to
  an AI before or with the first answer. A host's own greeting cannot
  replace the line.
- **Not yet marked:** the console's Ask Mushi and natural-language query
  panels, which answer the signed-in operator inside the console. They are
  listed as a follow-up.

### 5.3 Local agents

- `mushi work` agents run in a container sandbox:
  - no `HOME`;
  - read-only mounts outside the worktree;
  - an egress allowlist.
- Mushi's own git, hook and dependency-install steps run with the scrubbed
  agent environment, so an agent-edited hook or install script never runs
  with the operator's tokens.
- No vendor API key is passed into the agent by default.

Enforced in `packages/cli/src/commands/work.ts` and
`packages/cli/src/commands/work-agents.ts`.

### 5.4 Prompt governance

- No prompt is promoted automatically. Activation needs a named approver and
  writes an audit row (`fn/_shared/prompt-ab.ts`, `fn/judge-batch/index.ts`).
- Prompt versions are immutable: an edit creates a new version
  (`fn/api/routes/prompt-lab.ts`).
- A golden-set eval runs in CI before a prompt is activated or a model is
  changed.
- The judge never scores its own prompt.

### 5.5 Audit, limits and circuit breakers

- **Audit log.** The log is append-only and hash-chained (`fn/_shared/audit.ts`).
  - Updates and deletes are refused.
  - Rows survive project deletion.
  - A failed audit write is visible; it is never dropped in silence.
- **Circuit breakers.** Autofix and auto-merge pause on any of these:
  - a spike in regressions or reverts;
  - a cost anomaly;
  - a streak of failures.

  Resetting a breaker writes an audit row.
- **Budgets.** Budget reads fail closed: if the budget cannot be read, the
  call does not run (`fn/_shared/llm-budget.ts`, `fn/_shared/autofix-budget.ts`).
- **Static caps.** Autofix and auto-merge have daily caps. MCP allows 120 calls
  a minute (`fn/_shared/mcp-rate-limit.ts`). A model key cools down after
  provider rate-limit errors (`fn/_shared/llm-failover.ts`).

### 5.6 Identity and sessions

- **Console origin.** The console runs on its own origin and shares it with
  no other app. Production CORS allows no localhost origins
  (`fn/api/index.ts`, `fn/_shared/cors.ts`).
- **SSO.** An SSO provider can claim an email domain only after the org
  proves it owns that domain (`fn/api/routes/sso-audit.ts`).
- **MFA and roles.** Org owners can require MFA. Settings, keys, SSO and
  Prompt Lab writes check for the owner or admin role
  (`fn/api/routes/organizations.ts`).
- **MCP OAuth.** PKCE with S256 is mandatory (`fn/api/routes/mcp-oauth.ts`).
- **API keys.** Keys are stored as hashes (`fn/_shared/api-key-mint.ts`). A
  browser-exposed key cannot use MCP scopes.

### 5.7 Data and platform

- **PII scrubbing** runs in the SDK and again on the server. Sentry runs with
  `sendDefaultPii: false` plus a scrubbing hook (`fn/_shared/sentry.ts`). Logs
  redact secrets by key (`fn/_shared/logger.ts`).
- **Secrets** sit in Supabase Vault, referenced by ID. Vault functions cannot
  be called by `anon` or `authenticated`.
- **Tenant isolation.** Routes scope every query to the caller's project or
  org. Row-level security is the second layer. Similarity search takes a
  project ID (`fn/_shared/embeddings.ts`).
- **Outbound fetches** go through `publicFetch` and `guardedFetch`
  (`fn/_shared/safe-fetch.ts`, `fn/_shared/public-url-guard.ts`):
  - https only;
  - private and metadata addresses blocked;
  - every redirect re-checked;
  - a size cap.
- **Inbound webhooks** are signature-checked (`fn/_shared/webhook-middleware.ts`
  and each webhook function).
- **Supply chain** (`.github/workflows/security.yml`, `secret-scan.yml`,
  `scorecard.yml`):
  - gitleaks and CodeQL;
  - OpenSSF Scorecard;
  - GitHub Actions pinned to commit SHAs;
  - Harden-Runner;
  - npm provenance.

  `.github/SECURITY.md` has the full list.

## 6. Threats and the controls that answer them

Framework columns use short names. Full titles are in the official lists:

- [OWASP Top 10 for LLM Applications 2025](https://genai.owasp.org/llm-top-10/) (LLM01–LLM10)
- [OWASP Top 10 for Agentic Applications for 2026](https://genai.owasp.org/resource/owasp-top-10-for-agentic-applications-for-2026/) (ASI01–ASI10)
- [OWASP MCP Top 10](https://owasp.org/www-project-mcp-top-10/) (MCP01–MCP10, 2025)
- [CSA MAESTRO](https://cloudsecurityalliance.org/blog/2025/02/06/agentic-ai-threat-modeling-framework-maestro)
  layers:
  - L1 Foundation Models
  - L2 Data Operations
  - L3 Agent Frameworks
  - L4 Deployment and Infrastructure
  - L5 Evaluation and Observability
  - L6 Security and Compliance. This layer cuts across the others; it is not
    stacked on top of them.
  - L7 Agent Ecosystem

| # | Threat | LLM | Agentic | MCP | MAESTRO | Control | Enforced in |
|---|---|---|---|---|---|---|---|
| T1 | Report text tries to steer a model or coding agent | LLM01 Prompt Injection | ASI01 Agent goal hijack | MCP06 Prompt injection via contextual payloads | L1, L3 | Shared fence; air gap; zod output; injection corpus in CI; live red-team script | `fn/_shared/untrusted-fence.ts`, `fn/_shared/sanitize.ts`, `fn/classify-report/index.ts`, `fn/_shared/fix-packet.ts`, `packages/cli/src/commands/work.ts`, `scripts/redteam/run.mjs` |
| T2 | Untrusted text forges or closes the fence (lookalike brackets, invisible characters, truncation) | LLM01 | ASI01 | MCP06 | L3 | Fence normalises and strips before wrapping; caps size before fencing | `fn/_shared/sanitize.ts`, `fn/mcp/wrap-untrusted.ts` |
| T3 | A coding agent reads credentials on the operator's machine | LLM02 Sensitive Information Disclosure | ASI03 Identity and privilege abuse; ASI05 Unexpected code execution | MCP01 Token mismanagement and secret exposure | L4 | Sandbox with no `HOME`, read-only mounts, egress allowlist; no vendor key by default | `packages/cli/src/commands/work.ts`, `packages/cli/src/commands/work-agents.ts` |
| T4 | Agent-edited hooks or install scripts run with real tokens | LLM05 Improper Output Handling | ASI05 | MCP05 Command injection and execution | L4 | Mushi's git, hook and install steps use the scrubbed environment; hook and lockfile edits are refused before the push (code Mushi writes) and at the merge (every agent) | `packages/cli/src/commands/work.ts`, `fn/_shared/fix-upload-guard.ts`, `fn/_shared/fix-verify.ts` |
| T5 | An agent weakens tests or CI so its change looks green | LLM05 | ASI10 Rogue agents | n/a | L5 | Deterministic diff gates on tests, CI config, hooks, runner config, lockfiles and protected paths | `fn/_shared/fix-verify.ts`, `fn/_shared/gated-merge.ts` |
| T6 | A merge skips CI or review through an API key or MCP | LLM06 Excessive Agency | ASI03; ASI09 Human-agent trust | MCP02 Privilege escalation via scope creep; MCP07 Insufficient authentication and authorization | L6, L7 | One merge gate for every caller; review row required; separate `merge` scope; server-side confirmation | `fn/_shared/gated-merge.ts`, `fn/_shared/fix-review-db.ts`, `fn/_shared/auth.ts`, `fn/mcp/index.ts`, `fn/api/routes/query-fixes-repo.ts` |
| T7 | Report text shapes a prompt that later goes live | LLM04 Data and Model Poisoning | ASI06 Memory and context poisoning | n/a | L2, L5 | Judge input fenced; no automatic promotion; named approver and audit row; immutable versions; golden-set eval in CI; judge never scores its own prompt | `fn/judge-batch/index.ts`, `fn/prompt-auto-tune/index.ts`, `fn/_shared/prompt-ab.ts`, `fn/api/routes/prompt-lab.ts` |
| T8 | The audit trail is edited, lost on project deletion, or silently incomplete | n/a | ASI10 | MCP08 Lack of audit and telemetry | L6 | Append-only, hash-chained log; rows survive project deletion; failed writes visible | `fn/_shared/audit.ts`, `fn/_shared/mcp-tool-audit.ts` |
| T9 | Script on another app's page reads a console session | n/a (web) | n/a | n/a | L4 | Console on its own origin; no localhost CORS in production | `apps/admin/src/lib/supabase.ts`, `fn/api/index.ts`, `fn/_shared/cors.ts` |
| T10 | Runaway spend, failure loops or a wave of regressions | LLM10 Unbounded Consumption | ASI08 Cascading failures | n/a | L5 | Circuit breakers; budgets fail closed; daily caps; 120 MCP calls a minute | `fn/_shared/llm-budget.ts`, `fn/_shared/autofix-budget.ts`, `fn/_shared/fix-verify.ts`, `fn/_shared/mcp-rate-limit.ts`, `packages/cli/src/worker/daemon.ts` |
| T11 | An org claims an email domain it does not own, or members sign in without a second factor | n/a | ASI03 | MCP07 | L6 | SSO domain verification; enforceable MFA; owner and admin role checks | `fn/api/routes/sso-audit.ts`, `fn/api/routes/organizations.ts` |
| T12 | Personal data reaches model providers | LLM02 | n/a | MCP10 Context injection and over-sharing | L2 | SDK and server PII scrub; air gap; fence scrubs secrets | `packages/core/src/pii-scrubber.ts`, `fn/_shared/pii-scrubber.ts` |
| T13 | One tenant's data shows up in another tenant's results | LLM08 Vector and Embedding Weaknesses | n/a | MCP10 | L2 | Per-project scoping on every route and on similarity search; RLS as a second layer | `fn/api/shared.ts`, `fn/_shared/embeddings.ts` |
| T14 | A tenant-supplied URL makes the server fetch an internal address | n/a | ASI02 Tool misuse | n/a | L4 | SSRF guard: https only, private and metadata IPs blocked, redirects re-checked | `fn/_shared/safe-fetch.ts`, `fn/_shared/public-url-guard.ts` |
| T15 | A tampered dependency, action or package changes behaviour | LLM03 Supply Chain | ASI04 Agentic supply chain | MCP04 Software supply chain and dependency tampering | L4 | SHA-pinned actions, release cooldown, gitleaks, CodeQL, Scorecard, npm provenance; server functions deploy with the package versions in `packages/server/deno.lock` | `.github/workflows/`, `.github/SECURITY.md`, `scripts/deploy-edge-function.mjs` |
| T16 | A forged webhook triggers work | n/a | n/a | MCP07 | L4 | Signature checks with timestamps and replay windows | `fn/_shared/webhook-middleware.ts` |
| T17 | The reviewer model is steered by text in the agent's own diff | LLM01 | ASI07 Insecure inter-agent communication | MCP06 | L3, L7 | Diff fenced for the reviewer; second model family; deterministic gates do not depend on the verdict | `fn/_shared/fix-review.ts`, `fn/fix-verifier/index.ts` |
| T18 | People trust an agent's PR more than they should | LLM09 Misinformation | ASI09 | n/a | L7 | `ai-generated` label, PR body line and commit trailer; draft PRs; review before merge | `fn/_shared/ai-disclosure.ts`, `packages/cli/src/commands/work.ts` |
| T19 | Prompt text leaks | LLM07 System Prompt Leakage | n/a | n/a | L1 | The default prompts are public in this repository by design. No secret is ever placed in a prompt; the fence scrubs secrets from untrusted text | `fn/_shared/sanitize.ts` |
| T20 | A planted repo setting starts a script when a coding agent or editor opens the folder (AI Hulud, 2026-12) | LLM03 Supply Chain | ASI04 Agentic supply chain; ASI05 | MCP04 Software supply chain attacks | L3, L7 | Fixed scan rule; no cloud or local agent starts on that repo; Claude lanes load no repo settings or hooks. Not covered: workflow files, Cursor hooks the rule does not know | `fn/_shared/ai-scan/core.ts`, `fn/fix-worker/fix-gates.ts`, `packages/cli/src/worker/run-store.ts`, `packages/cli/src/commands/work-agents.ts` |

## 7. Residual risks and what is not covered

These are limits of the current design. They are listed so a reviewer can
weigh them, not hidden behind the controls above.

- **No third-party penetration test** has been done yet. No SOC 2 report
  exists.
- **Prompt-injection controls reduce risk; they do not remove it.** The air
  gap is between two models, not a hard boundary. The fence and the corpus
  catch known patterns. The deterministic gates and human review are what a
  merge relies on.
- **The model endpoint is on the sandbox allowlist.** A local agent can send
  worktree content to its own model provider. That is how coding agents work.
- **Cloud agent sandboxes belong to the vendor.** Mushi does not verify the
  vendor's network or file isolation. It gates what comes back.
- **A PR's code runs in the customer's CI before a person reads it.** The
  rules before the push stop changes to CI, hooks and install scripts. They do
  not stop ordinary code, a new test or a new dependency from running there,
  and they do not cover agents that push by themselves. Customers should keep
  secrets out of workflows that run on branches and PRs, or put them behind a
  required approval.
- **Mushi's merge gate covers merges that Mushi performs.** A merge done in
  GitHub's own interface is governed by the customer's branch protection.
  Make CI and review required checks in GitHub as well.
- **GitHub installation tokens** are cut down per job to one repo and the
  permissions that job needs (ADR 0088, `fn/_shared/github-job-scope.ts`). A
  token a customer pastes keeps the access they gave it.
- **Local agent PRs** are opened with the operator's own git and GitHub
  identity. The AI-generated label, body line and trailer mark them; there is
  no separate signed agent identity.
- **Slack approvals** are attributed to the Slack user, not mapped to a Mushi
  member.
- **PII scrubbing is pattern-based.** It catches secrets, emails, phone
  numbers and card-shaped numbers. It does not detect names or postal
  addresses.
- **Model providers** are in the US. Mushi has no zero-retention terms with
  them. BYOK moves diagnosis, fix and review calls to the customer's own
  provider account. The console's built-in assistant can still run on Mushi's
  key.
- **Server packages are pinned one level deep.** The deploy names exact
  versions for the packages our code imports, and CI checks those and what they
  bring in for known advisories (`scripts/audit-deno-lock.mjs`). What they bring
  in is still resolved at deploy, so it can be newer than what CI read.
- **Data residency.** All hosted data is in Tokyo (`ap-northeast-1`),
  and there is no region choice.
- **No SCIM.** Users are invited and removed in the console.
- **Other MCP servers** that a customer's IDE runs (MCP03 tool poisoning,
  MCP09 shadow MCP servers) are outside Mushi's control.
- **Self-hosted deployments** are configured by their operators. The
  operator checklist in `.github/SECURITY.md` applies.

## 8. Reporting a security issue

Please do not open a public issue. Follow
[.github/SECURITY.md](../../.github/SECURITY.md), which has the private
channels, the disclosure timeline and the safe-harbor terms.
