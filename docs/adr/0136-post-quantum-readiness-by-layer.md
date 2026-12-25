# 0136. Post-quantum readiness is a check by layer, never a layer Mushi Mushi adds

Status: Accepted (2026-12-09). The owner asked for "an encryption feature on our mushi console to
prepare vibe coders and code repos for the post-quantum world"; the lead decided the shape on the
owner's delegation after the research of 2026-12-09.
Date: 2026-12-09
Serves promise: N3 (useful seams show: each layer says what it is and what to do) and N4 (displays
agree with reality: a layer that could not look says Not checked, never OK), ADR
[0131](0131-the-experience-promise-and-seven-promises.md)

Related: ADR [0017](0017-strike-the-plan-019-020-sequencing-gate.md) (Plan 020, the radar),
[0095](0095-security-check-for-supabase-apps.md) (the security check),
[0118](0118-one-status-vocabulary-and-a-comprehension-guard.md) (four status words),
[0122](0122-hosted-changes-ship-in-rings-with-a-widget-switch-and-one-step-rollback.md) (release flags).

## Context

Facts read on 2026-12-09:

- The ONCD/NSA/CISA joint statement of 2026-12-02 says recent disclosures "do not present an
  immediate and widespread threat" (https://www.whitehouse.gov/wp-content/uploads/2026/12/Encryption-Statement.pdf).
- NIST IR 8547 (final, 2026-10-27) deprecates quantum-vulnerable signatures and key establishment
  after 2030 and disallows them after 2035 (https://csrc.nist.gov/pubs/ir/8547/final).
- Chrome distrusts certificate chains with an ECDSA P-256 CA key, intermediates included, from
  2027-03-15 (https://blog.google/security/keeping-https-connections-safe-in-chrome/). Both of
  Mushi Mushi's own Supabase hosts chain P-256 leaf → GTS WE1 (P-256) → GTS Root R4: that is
  Supabase's to replace. The apps' own CloudFront hosts use RSA chains.
- Node offers X25519MLKEM768 by default from 22.20 and 24.5 (OpenSSL 3.5); WebCrypto ML-KEM from
  24.7.0 (https://nodejs.org/api/webcrypto.json).
- Supabase's guidance (https://supabase.com/blog/post-quantum-cryptography-and-your-supabase-project,
  2026-12-04): enforce SSL with sslmode=verify-full; move off the legacy HS256 JWT secret to
  asymmetric signing keys verified through the JWKS by kid; do not switch to HS256, rush a
  rotation, re-encrypt stored data or put a quantum-safe proxy in front.
- Android's platform TLS does not offer the hybrid group by default (issuetracker 543499043, Won't
  Fix); bundled Conscrypt 2.7 or later does, in a store build. A Capacitor WebView is Chromium and
  does. iOS 26 URLSession does by default.
- The edge runtime (Deno 2.1.4, rustls with `ring`) can neither negotiate nor report
  X25519MLKEM768; `Deno.connectTls` returns only the ALPN protocol.

A vibe coder cannot act on "be quantum-ready". They can act on one layer at a time: turn a CDN
setting on, change a connection string, move to signing keys, ship an app update.

## Decision

1. **Mushi Mushi checks; it never encrypts, proxies, rotates keys or changes a setting.** Each
   connected app gets one row per layer: the site's key exchange, its certificate chain, Supabase
   sign-in keys, Supabase SSL enforcement, database connections in the code, the server runtime,
   the mobile app's network stack, certificate pins, and keys the code makes itself. Each row is
   one of ADR 0118's words, one plain sentence, "Copy fix prompt" when there is something to do,
   and "Check it yourself" with the manual steps (Chrome DevTools, `nscurl`, `openssl s_client`,
   an Android debug build, the Supabase dashboard).
2. **Severity is never critical.** A `warn` finding is something to do (Needs you); an `info`
   finding is something to know and keeps the row OK. Supabase's own P-256 chain is information
   ("Supabase has to replace it; nothing for you to do yet"). An app's OWN P-256 chain turns Needs
   you 60 days before 2027-03-15. Every constant carries its date and source URL
   (`packages/server/supabase/functions/_shared/pq-check/rules.ts`).
3. **The TLS layers are read with two raw handshakes per host**, because the runtime's TLS cannot:
   a TLS 1.3 ClientHello offering only X25519MLKEM768 with an empty key share (a HelloRetryRequest
   naming 0x11EC means offered; an alert means not; a dropped connection is Not checked), and a
   TLS 1.2 ClientHello that gets the Certificate message in plaintext to find a P-256 CA. Only the
   app's declared site hosts (at most 3) and `<ref>.supabase.co`, each resolved once and checked
   public before connecting (`_shared/public-url-guard.ts`), 5 s per connection, 2 connections
   per host. A server that speaks only TLS 1.3 encrypts its certificates: Not checked.
4. **The repo layers are a pattern scan** over at most 80 files at the default-branch head (up to
   40 config and runtime files, the rest code named for databases, keys or TLS), never `.env*` or
   key files, through the radar's GitHub reads. Hits are path and line only, never the line (a
   connection string can carry a password). An OK names the files it covers; a scan cut short by
   the cap never reads OK, so a large monorepo usually reads "Not checked fully". Deploy-time Node
   pins (Lambda `Runtime:`, CI `node-version`) are read by a separate opt-in reader, so
   vuln-watch's end-of-life check is unchanged.
5. **Supabase is read with what Mushi Mushi already has**: the public JWKS, and, only when the app
   already saved a Supabase access token, two read-only Management API GETs (SSL enforcement,
   signing keys). A 401/403 reads "Not checked: the saved token needs Database: Read only" (or
   Auth). Mushi Mushi never asks for a new secret for this.
6. **It runs with the daily radar (cron only) and on demand**, stored as the radar stores runs,
   on its own gate `portfolio_radar_pq` with no commit SHA (migration
   `20261215120000_pq_readiness_rules.sql` adds the gate value; `gate_findings` needed nothing).
   A manual radar run does not start it (members and `mcp:write` keys can start one). It is kept
   out of the radar's view and status, the portfolio cards and "Ready to ship?" on Security, so a
   layer that is not checked never blocks Ready.
   `GET /v1/admin/projects/:id/pq-readiness` (any member) and
   `POST /v1/admin/projects/:id/pq-readiness/run` (owner or admin, 6 an hour) live in `api-more`.
7. **Release flag `pq_readiness`**, ring 0, owner only (new outbound connections from Mushi
   Mushi's servers), added 2026-12-09, removed by 2027-01-08. With it off the tab is hidden and
   neither the daily run nor the route runs the check.

## Rejected

- **Cloudflare Radar's API** for the key-exchange answer: its data is CC BY-NC and needs a
  credential; Mushi Mushi is a commercial product and would add a vendor key for one bit.
- **SSL Labs**: its terms restrict commercial and automated use.
- **A Browserbase session (Chrome DevTools Protocol) per host**: it would read Chrome's own answer,
  but every check is a paid session.
- **A proxy or "quantum-safe layer" in front of the app**: Supabase advises against it, it adds a
  hop Mushi Mushi would have to run forever, and it is not what a vibe coder needs.
- **Rotating keys or changing settings for the user**: Supabase advises against rushing rotation,
  and a person decides when their sign-ins change.
- **A score or a grade**: a number hides which layer to fix (N4); the rows say it.
- **Asking for GitHub "Secrets: Read"** to see connection strings: it is a new secret scope for a
  check that file patterns and the saved Supabase token already answer.

## Consequences

- Nine new rule ids (`pq_https_kex`, `pq_cert_p256_ca`, `pq_jwt_legacy_secret`, `pq_db_tls`,
  `pq_db_ssl_enforcement`, `pq_runtime`, `pq_mobile_stack`, `pq_pinning`, `pq_own_keys`) in
  `_shared/radar/types.ts`, outside `RADAR_RULE_IDS`.
- The probe reads one address per host; a middlebox can answer for the server, and a root the
  server does not send is not read. The repo scan can miss a connection built from parts.
- When the flag moves to everyone, the outbound probes run for every app with a declared site.

## Amendment 2026-12-22: open to every app; a tested version is not a running one

- **The flag moved to everyone** after 13 days on our own apps. The new outbound traffic is one daily
  run per app: two TLS handshakes for each site address the app itself declares (at most 3) and for
  its Supabase host, and up to 80 repo files through the GitHub access it already gave. The flag and
  its off branch are deleted by 2027-01-08 (ADR 0122). *2026-12-24: done; decision 7 no longer applies.*
- **A workflow's `node-version` counts only when nothing else in the repo names a version.** Our own
  repo read "Needs you" because CI also smoke-tests Node 20.19.0, the lowest version our packages
  support; `.nvmrc` and the Dockerfile say 22.
