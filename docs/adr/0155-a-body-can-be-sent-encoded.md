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
   before. A request without that type is not touched. A body encoded twice, or with a second field, is refused
   while the route still waits for it, so a route that goes on with an empty body when it can't read one does nothing.
3. **Between our functions a body goes on as it came**, unread. The function that uses it decodes it.
4. **What is computed over a body uses the plain text**, so a report sent in both forms is one report.
5. **The server says that it reads this form**: `encoded_body` on `/health` and `encodedBody` in
   `/v1/sdk/config`. A server that does not say so may be an older one.
6. **SDKs, the CLI and the MCP server send plain JSON first.** An answer 403 that is not JSON is not ours: then the
   same body goes out once more, encoded. A page can't read such an answer, so there a lost connection counts too.
7. **Only a report goes out encoded unasked.** A server too old for this form sees an object with an unknown field.
   As a report it refuses that; some of its other routes would act without what was sent. So for those a client first
   needs the server's yes (point 5).
8. **A report that did not get through is kept.** It waits 10 minutes, the next try is plain again, and it ends after
   24 hours. A 400 or 415 to an encoded report never ends it. The code is `HOST_REFUSED`, never a wrong key.

## Consequences

- **Deploy order:** the functions behind `api` and `classify-report`, then `api` and `fast-filter`, then the SDKs.
  `api` answers `/health` and `/v1/sdk/config` for the functions behind it, so it must not say yes before they can
  read the form.
- **Rollback:** the other way round, `api` first. SDKs try plain again by themselves.
- An encoded body is a third larger. At 32 MB, the largest JSON body of any route, reading
  it encoded took 0.1 to 0.2 seconds of CPU more than reading it plain.

## Rejected

- **Encoding everything from the SDKs.** An older self-hosted server would not read it.
- **A mark on the answer to an encoded body.** It comes too late: an older route has acted by then.
- **Looking for the field in every body.** It would put new code in the path of every request.
- **Decoding before the routes.** Anyone without a key could make the server read and decode.
