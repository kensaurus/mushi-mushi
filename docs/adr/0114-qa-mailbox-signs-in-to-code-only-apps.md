# 0114. A Mushi QA mailbox signs in to apps that sign in by emailed code

Status: Accepted (2026-12-04). The lead of the 2026-12-04 run asked for a way to probe
apps whose users sign in only with an emailed code, preferring no long-lived token; the
owner delegated design and approval to the lead and its agents.
Date: 2026-12-04

Extends ADR [0107](0107-endpoint-probes-and-ready-to-ship.md) (endpoint probes; its
amendment added "send as a new guest") and the test logins of ADR
[0095](0095-security-check-for-supabase-apps.md).

## Context

Endpoint probes that need a signed-in user send as the app's saved test login A (email and
password) or as a new anonymous guest. Many Supabase apps have neither: their users sign in
only with an emailed code or link (`signInWithOtp`), so no password exists, and anonymous
sign-ins are off. Mushi could not probe them signed in at all.

Two ways were weighed.

**A. A Mushi QA mailbox.** Mushi gives each app one receiving address on a domain Mushi
owns (`qa-<random>@<Mushi's receiving domain>`, Resend receiving). At each run Mushi asks
the app's own Supabase for a code for that address (`POST /auth/v1/otp`, the same call the
app's sign-in screen makes), reads the mail that arrives within a minute
(`GET /emails/receiving?to=`), takes the code or the link's `token_hash`, and verifies it
(`POST /auth/v1/verify`). The session lives only for that run.

**B. A stored refresh token.** A person signs in as the QA user, copies the session's
refresh token into Mushi, and Mushi stores it encrypted, rotates it on every use, and
drops it after a short maximum age.

### Threat model

| Threat | A. QA mailbox | B. Refresh token |
|---|---|---|
| Mushi's database or Vault leaks | Nothing to replay: only the address and its project are stored. Codes are used once, within minutes, and never stored | A live session for the QA user until it expires or is revoked |
| Someone learns the address | Cannot read it (only Mushi's Resend key lists that mailbox). A code they mail to it is only ever checked by the app itself, so a forged code fails | Not applicable |
| A forged mail with a link | Mushi never opens links. It reads only a code or a `token_hash` and sends it to the connected project's own `/auth/v1/verify` | Not applicable |
| Another tenant uses the address | Mushi mints the address; a person cannot type one. Mail is read only for the address stored on that app | Not applicable |
| Mushi reads more mail than it should | It lists only its own QA domain, filtered to one address, and only mail newer than the code it just asked for | Not applicable |
| The address used as a free inbox (sign up to another service with it, read the code back) | Mushi shows or uses a code only inside a window it opens with its own code request to the app's project, which the app's Supabase token must be able to read: a new code, or HTTP 429 because the app sent one for this address in the last minute (then mail of the last 2 minutes). Mail must pass SPF or DKIM as measured by the receiving server. Owners and admins only, 20 an hour, audited. Residual: an owner of a proved project could time another service's mail into that window; each reveal is audited and tied to their organization | Not applicable |
| A typed-in project ref | Every sign-in (test login, guest, QA mailbox) and every code request first checks that the app's Supabase token under AI keys can read the ref, so Mushi never makes users or asks for codes on another organization's project | The same check would apply |
| The token stops working | A fresh code each run, so nothing goes stale | Rotation races between two runs, and Supabase's reuse detection signs the QA user out everywhere |
| What a person has to do | Turn it on and, once, sign in to the app with the address to finish any first-run setup (the console shows the latest code for that) | Copy a refresh token out of browser storage: hard to explain, easy to get wrong, easy to paste a real account's token |

**Decision: A.** It stores nothing that signs in, needs no copying of secrets, and is the
same sign-in an app's own users do. B keeps a working credential in Mushi's database for the
token's whole life.

## Decision

1. **Send as "A Mushi QA mailbox"** (`ai_probe_targets.auth_mode = 'qa_mailbox'`). The first
   time it is chosen, Mushi mints the app's address (`ai_qa_mailboxes.local_part`: `qa-`
   and 20 random letters and digits, unique, service role only). It is kept when the
   endpoint is removed, so a QA user registered with it keeps working. The console shows
   it with a copy button. It is never typed.
2. **At each run**: `POST https://<ref>.supabase.co/auth/v1/otp` with the app's publishable
   key (saved, else read from the connected project) and `{ email, create_user: true }`; then
   up to 60 s of reading Mushi's mailbox for that address, newest first, only mail received
   after the request; the first 6 to 10 digit code, else a `token_hash` in a link; then
   `POST /auth/v1/verify` (`type: 'email'` with the code, or `type: 'magiclink'` with the
   hash). A miss names its step ("No mail arrived within a minute", "The mail held no code",
   "The app refused the code") and nothing is sent to the endpoint.
3. **Nothing that signs in is stored.** Codes, hashes and the session stay in memory for that
   run. Mushi keeps no copy of the mail.
4. **First-run setup by a person.** Some apps need a consent or a workspace before their AI
   answers. The person enters the address in their app and asks for a code; the console's
   "Show the latest code" (owners and admins, 20 an hour, audited as `settings.updated`
   with no code) runs in the security-check function: it asks the app's proved project for
   a code for the address and shows the one that arrives, or, when the app answers HTTP 429
   because it just sent one, the code mailed in the last 2 minutes. Never older mail.
5. **Only real mail from a proved project.** A code is read only from mail that passes SPF
   or DKIM (the receiving server's results), and every request and sign-in first checks
   that the app's Supabase token can read the connected ref.
6. **Server setting.** `MUSHI_QA_MAIL_DOMAIN` names the receiving domain (Resend's managed
   `<id>.resend.app` subdomain or a domain with Resend's receiving MX record). Without it the
   option says "Mushi's QA mailbox is not set up on this server" and cannot be saved. It uses
   `RESEND_RECEIVING_API_KEY` (a full-access Resend key kept apart from the sending key),
   else `RESEND_API_KEY`. Mushi's own instance receives on `qa-inbox.kensaur.us`, a
   receiving-only Resend domain (sending off) with its own MX and DKIM records; the apex
   and `mail.kensaur.us` are untouched.

## Consequences

- Apps that sign in only by emailed code can be probed signed in, with no password and no
  token kept anywhere.
- Each run asks the app to send one sign-in mail. The app's own email rate limits apply, and
  the daily limit and resume of ADR 0107 cover an app that refuses.
- The address receives the app's other mail too (welcome mail). Mushi reads only the newest
  mail after its own request and ignores the rest.
- A self-hosted Mushi needs its own receiving domain and Resend key; without them the option
  stays off and says why.

## Rejected

- **B, a stored refresh token** (above).
- **Mushi's own SMTP server**: a new public service to run and secure, for what Resend's
  receiving already does.
- **The customer forwards codes to Mushi**: a person in the loop on every run.
