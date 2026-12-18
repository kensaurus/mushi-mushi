# 0093. Identity controls: verified SSO domains, required two-step sign-in, owner/admin setup writes, people behind approvals, agent identity

Status: Accepted 2026-12-02 by team-lead (Claude) under the owner's approval of
the security release ("please proceed ... complete everything thoroughly").
Date: 2026-12-02

Related: ADR [0048](0048-local-workers.md) (local workers, whose commits this
labels), ADR [0013](0013-cloud-coding-agents-run-through-edge-adapters.md) (cloud agents run under their
vendor's identity). Code: `_shared/org-role.ts`, `_shared/mfa-policy.ts`,
`_shared/sso-domains.ts`, `_shared/auth.ts` (jwtAuth), `api/routes/identity.ts`,
`api/routes/sso-audit.ts`, `sso-domain-check/`, `packages/cli/src/commands/agent-identity.ts`,
console `lib/mfa.ts`, `lib/ssoSignIn.ts`, `components/security/*`,
`components/sso/SsoDomainsCard.tsx`. Migration
`20261202240000_identity_controls.sql`. Tests: `identity-role-gates.test.ts`,
`identity-mfa-enforcement.test.ts`, `identity-sso-domains.test.ts`,
`github-connect.test.ts`, `agent-identity.test.ts`, `ssoSignIn.test.ts`,
`identity-slack-link.test.ts`, `identity-slack-link-routes.test.ts`,
`identity-slack-approval.test.ts`, `identity-slack-interactions-gate.test.ts`,
`slackLink.test.ts`.

## Context

A security review of Mushi's identity story found:

- `POST /v1/admin/sso` sent any email domains straight to the shared Supabase
  Auth instance. Nothing proved the team owned them, so one team could hold a
  domain another company needs for its own sign-in routing.
- No sign-in page used `signInWithSSO`: a registered provider could not be used.
- A tooltip said members could be "provisioned through SCIM/OIDC" and the
  Enterprise plan listed `scim`. Mushi has no SCIM endpoint.
- No two-step sign-in, and no way for a team to require it.
- Prompt Lab writes and most project settings checked membership, not role.
- Agent commits used the person's git identity; only a sentence in the body
  said an agent made them.

## Decision

1. **SSO domains need DNS proof.** A domain gets a per-team token
   (`sso_domain_verifications`). It routes sign-in only after
   `_mushi-verification.<domain>` has the TXT value
   `mushi-domain-verification=<token>`. Only verified domains are sent to
   Supabase Auth; unverified ones stay in Mushi's table. A domain is verified
   for at most one team (partial unique index). `sso-domain-check` re-reads
   every verified record daily and lapses a domain after three misses in a
   row (a resolver outage is not a miss), then sets every provider's domains
   to exactly its team's verified ones. That run also removes domains that
   were routed before this ADR. DNS is read over HTTPS (Cloudflare, then
   Google).
2. **Sign in with SSO** on the console sign-in page: the email's domain goes to
   `supabase.auth.signInWithSSO`. Because Supabase Auth only knows verified
   domains, an unverified one cannot route anyone.
3. **Two-step sign-in.** People add an authenticator app (Supabase MFA, TOTP)
   in Settings. A team can set `organizations.require_mfa`. Then `jwtAuth`
   refuses every console call from an `aal1` session of any member of that
   team with `403 MFA_REQUIRED` and a sentence saying what to do; the console
   shows one dialog that asks for the code or sets the app up. Only an owner
   or admin, from an `aal2` session, can change the rule; a trigger stops a
   browser session changing the column directly. A failed read of the rule
   is a 503, never a pass. Two-step is required for SSO sign-ins too: Mushi
   cannot see whether the identity provider asked for a second factor.
   Amended 2026-12-18 (Proposed, written by an agent on the lead's decision):
   **a person who has a verified second factor needs an `aal2` session too,
   whatever their team says.** `user_requires_mfa` (migration 20261218340000)
   answers for both cases, so `jwtAuth` refuses a one-step session of either
   kind. A factor that was started and never verified counts for nothing.
   Someone with no factor and no such team is unchanged.
4. **Owner/admin for setup writes.** `requireOrgRole` (one pure helper) guards
   project settings, Prompt Lab writes, SSO and its domains, the team sign-in
   rule, connecting GitHub, and Telegram connect. API keys were already
   owner/admin only, and integrations already used `requireProjectAdmin`.
   Members keep read access.
5. **No SCIM.** Mushi does not offer SCIM provisioning. The claim is gone from
   the console, the docs and the Enterprise plan's flags. People are invited
   and removed from Team.
6. **Slack buttons are tied to people.** A Slack user is linked to a Mushi
   member through a one-time link the Slack user starts (an unlinked click
   answers, only to them, with a console link that works once for 15
   minutes; only its sha256 is stored in `slack_link_requests`) and the
   member confirms in the console after seeing which Slack user and
   workspace it names (`slack_user_links`, one member per Slack user and
   workspace, service role only). Every button that changes something
   (dispatch, resolve, dismiss, reply to reporter, QA story pause/improve,
   voice confirm/cancel, approval approve/decline) then runs as that member:
   the clicked workspace must be the project's `slack_team_id`, the member
   must be on the project (`project_access_role`) and not a viewer, and an
   audit row (`slack.action`) records the member before anything runs. Any
   failed read refuses the click. Approve/Decline on ADR 0088's approvals
   record the member as `approver_user_id` with `decided_via = 'slack'`;
   approving calls the API's service-only approve route as that member, so
   the console's executor and every merge gate run again. A dispatch from
   Slack runs as the member with the membership check on, instead of the
   system actor. Linking and unlinking write `slack.linked` /
   `slack.unlinked` on the member's apps in that workspace. Code:
   `_shared/slack-identity.ts`, `_shared/slack-approval.ts`,
   `slack-interactions/index.ts`, `api/routes/slack-link.ts` (api-loop),
   console `SlackLinkPage`, `SlackLinksCard`.
7. **Agent identity on commits.** A local agent's commit is authored by
   `Mushi local agent (<agent>) <local-agent@mushi-mushi.invalid>`; the
   person who runs the worker stays committer (their signing key and
   accountability do not change). Trailers: `Mushi-Report`, `Mushi-Agent`,
   and from the worker `Mushi-Host` (the hashed machine id it registers with,
   never the host name) and `Mushi-Lane`. The PR body names the hashed host
   and lane. `MUSHI_AGENT_AUTHOR=operator` keeps the person as author for
   repositories whose CLA or author rules refuse unknown addresses; the
   trailers stay. Cloud fix agents keep their vendor's bot identity and the
   `Mushi report:` line.

## Consequences

- Existing SSO domains become "not verified" until their TXT record is added;
  the console says so and shows the record. Until then those domains stop
  routing sign-in (after the first daily run).
- Turning the team rule on signs every member without an authenticator app
  into the setup dialog on their next request. The card shows how many
  members have none before an admin turns it on.
- Members who used to change project settings, prompts or Telegram now get a
  sentence asking an owner or admin.
- The MFA rule is cached per worker for 60 s, so turning it on takes up to a
  minute to reach every worker. The same holds for a person who verifies a
  factor or removes their last one.
- Entering the code, setting up an app and signing out talk to Supabase Auth,
  not to the API, so a refused session can do them. A new password is
  different: Supabase Auth takes it from a one-step session only when the
  account has no factor, so the reset page asks for the code first.
- The database asks the same question for what a person's own token reaches
  without the API (tables, Realtime, functions run with their owner's
  rights): one restrictive policy per public table, and new tables must add
  it (`check:second-step-policy`).
- Someone who loses their only authenticator cannot reach the console until an
  operator removes that factor in Supabase (Authentication > Users). A second
  authenticator app avoids it: the console accepts a code from any of a
  person's apps.
- Slack buttons stop acting for unlinked Slack users. The first click after
  the release answers with a one-time link instead; after linking, the same
  click works. Viewers can no longer press Dispatch, Resolve or Dismiss in
  Slack (they could not in the console either).
- API keys are not sessions and are not affected by the two-step rule; minting
  one already needs an owner or admin, who must be two-step in such a team.

## Rejected

- **Accept an SSO sign-in as two-step.** Mushi cannot see the identity
  provider's factors; trusting it would make the rule depend on settings
  Mushi cannot check.
- **Verify domains by email to postmaster@.** Weaker than DNS and slower to
  re-check.
- **Implement SCIM now.** Not asked for by any customer yet; an honest "not
  offered" beats a half-built endpoint.
- **Agent as committer too.** It would break the person's commit signing and
  hide who ran the worker.
