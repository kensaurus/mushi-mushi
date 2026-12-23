<!-- SPDX-License-Identifier: CC-BY-4.0 -->
# 0152. A link with new words on the same address is a note, not a hold

Status: Accepted 2026-12-23 by the lead agent, under Kenji's general go-ahead of 2026-12-22. Kenji has
not reviewed it and can reverse it.
Date: 2026-12-23
Amends: ADR [0116](0116-mushi-check-on-every-pull-request.md) §2 (measured signals: "a button or
link of the base is gone").
Serves promise: N4 (ADR [0131](0131-the-experience-promise-and-seven-promises.md): what is shown agrees with reality)

## Context

The screen check compared buttons and links by their words alone. A link renamed on purpose, or one
whose words the page picks at random, read as "a button or link is gone" and held the pull request.
On 2026-12-22 a guide page renamed on purpose was held this way, and other sessions reported more
pages like it. The person who looked could only pass a hold that was not one, and a hold people
learn to pass protects nothing.

## Decision

1. A capture keeps the address behind each link's words, as a keyed fingerprint (the first 16
   characters of an HMAC-SHA-256). Never the address: it can carry a token. The key is random, made
   by the worker for one pair of captures, given to both on their input and then forgotten. It is
   not stored and not sent to Mushi Mushi, so a guessed address cannot be looked up in what is kept.
   A capture that is not compared with another gets no key and keeps no link addresses at all.
   What the page returns while it is read has another field name, and the server drops it.
2. A link whose words are gone is **renamed** when every address those words led to is still on the
   page under words that address did not have before. One new name accounts for one old one.
3. A renamed link does not hold. The check's detail names it: *Renamed link on /guide, same
   address: "New year" is now "Year-end money".* It shows on a pass too: in the pull request's open row
   and in the fix's checks in the console, and in the check's table on GitHub.
4. A link whose address left the page still holds. So does one of two links to an address when it is
   removed and nothing has new words.
5. A button has no address, so its new words hold as before. The same goes for a placeholder link
   (`#`), for `mailto:` links and for words a button and a link share.
6. When either capture has no addresses (an older CLI), links are compared by words, as before.

## Rejected

- **A plain hash of the address.** Most addresses of an app can be guessed, and so looked up.
- **Match by similar words.** "Delete" and "Deselect" are close, and a full rename is far.
- **Match by place on the page.** A new layout moves everything.
- **Ignore the address's query.** `?tab=a` and `?tab=b` are two places; a query that changes on
  every load holds, as it does today.

## Consequences

- A link that now says something wrong no longer holds by itself. The note names it, and the judge
  still scores the page.
- It works once the worker runs the CLI and `@mushi-mushi/ux` released with this change. With only one
  of the two, links are compared by words, as before.
- Fingerprints of two different runs never match. Nothing compares them.
