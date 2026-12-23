<!-- SPDX-License-Identifier: CC-BY-4.0 -->
# 0155. A JSON body can be sent encoded

Status: Accepted 2026-12-23 by the lead agent; Kenji has not reviewed it.
Date: 2026-12-23
Serves promise: N1 (ADR [0131](0131-the-experience-promise-and-seven-promises.md))

## Context

A bug report may contain any text: a stack trace, a command, a piece of code. Base64 has only letters, digits and
three signs, so a JSON body in that form is the same bytes everywhere on its way. To us the text is data either way:
it is stored, cleaned and shown, never run.

## Decision

1. **One format.** `{"mushiBase64":"<base64 of the JSON body>"}`, written exactly so, with
   `Content-Type: application/json; encoded=base64`. Same address, same key, same headers.
2. **The server decodes while a route reads** (`_shared/encoded-body.ts`, in every API function). Nothing is
   read before the route's key check. The limits are those of `body-limit.ts`, counted on the plain text; at most
   4/3 of a limit is read from the wire. Cleaning and secret scan get the plain text and trust it no more than
   before. A request without that type is not touched. An encoded body that can't be decoded, is encoded twice or
   has a second field is answered with 400 while the route still waits for it, so the route does nothing.
3. **Between our functions a body goes on as it came**, unread. The function that uses it decodes it.
4. **What is computed over a body uses the plain text**, so a report sent in both forms is one report.
5. **The server says that it reads this form**: `encoded_body` on `/health` and `encodedBody` in
   `/v1/sdk/config`. A server that does not say so may be an older one.

This decision is about the server. Plain JSON stays the normal form.

## Consequences

- **Deploy order:** the functions behind `api` and `classify-report`, then `api` and `fast-filter`. `api` answers
  `/health` and `/v1/sdk/config` for the functions behind it, so it must not say yes before they can read the form.
- **Rollback:** the other way round, `api` first.
- An encoded body is a third larger. At 32 MB, the largest JSON body of any route, reading
  it encoded took 0.1 to 0.2 seconds of CPU more than reading it plain.

## Rejected

- **Looking for the field in every body.** It would put new code in the path of every request.
- **Decoding before the routes.** Anyone without a key could make the server read and decode.
