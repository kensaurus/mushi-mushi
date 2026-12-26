# Post-quantum encryption

Source: https://kensaur.us/mushi-mushi/docs/security/post-quantum

---
title: Post-quantum encryption
description: What is ready in Mushi Mushi for quantum computers, what is not, what to do in your own app, and which dates matter.
---

# Post-quantum encryption

A large enough quantum computer could break the key exchange and signatures
that most of the web uses today. Nobody is known to have one. Two things still
make it worth a look now:

- **Someone can record traffic today and read it later.** This matters for data
  that must stay secret for many years.
- **Certificates are changing, with dates.** An old certificate chain or a
  pinned certificate can stop your app from connecting.

  **Short version.** Browsers that support it already reach Mushi Mushi over the
  new key exchange. Signatures and some server-to-server calls still use today's
  methods. Mushi Mushi is not "quantum-safe", and we don't say it is.

## Where Mushi Mushi stands

Checked on 22 December 2026.

| Part | Status |
| --- | --- |
| Your browser to the console, the docs and the API | **Ready.** `mushi.kensaur.us`, `kensaur.us` and the API's Supabase address all agreed on X25519MLKEM768 over TLS 1.3 |
| Data stored on disk | Encrypted by Supabase on AWS. Symmetric encryption is not what a quantum computer breaks |
| Webhook signatures | HMAC-SHA-256, a symmetric method. No change needed |
| Calls from our servers to AI providers, GitHub and others | **Not ready.** The runtime our functions run on (Supabase Edge Functions) does not offer the new key exchange yet. Supabase has to update it |
| The API's certificate | **Not ready.** Its chain uses a P-256 key. Chrome plans to stop trusting such chains on 15 March 2027, and Supabase has to replace it first |
| Sign-in tokens and package signatures | **Not ready.** They use today's signatures. A signature can't be broken in the past, so this can wait for the platforms |
| Android apps that use our SDK | It depends on your app. Android's built-in TLS does not offer the new key exchange |

What we hold also matters. Reports are deleted when your plan's window ends
(30 days on Free), and the SDK removes secrets before it sends anything. So
there is less to read later.

## What to do in your own app

Not urgent: start with the first row, and stop where it stops being easy.

| Do this | Why |
| --- | --- |
| Turn on TLS 1.3 at your host or CDN, and check for X25519MLKEM768 | Protects traffic someone may be recording. Many hosts have it on already |
| Look for certificate pins in your mobile app, and add a backup pin | A pin on an old certificate stops the app when your host changes it. This is the row that can break your app |
| Move Supabase sign-ins from the legacy shared secret to signing keys | You can then change keys without signing everyone out |
| Use Node.js 22.20, 24.5 or later | From those versions Node offers the new key exchange on its own requests |
| Don't write your own encryption or add a "quantum-safe" proxy | It adds something that can break, and your platforms are doing this work |

**Is it safe to ship? › Encryption** in the console checks these for you, one row per
layer, and gives your editor a prompt when there is something to do. It only
checks: it changes no key and no setting. [How each row is
checked](/admin/security#encryption).

## The dates

| Date | What happens | Source |
| --- | --- | --- |
| 15 March 2027 | Chrome intends to stop trusting public certificate chains with a P-256 CA key. Visitors would see a full-page warning | [Google](https://blog.google/security/keeping-https-connections-safe-in-chrome/) |
| After 2030 | NIST deprecates today's key exchange and signatures (RSA, ECDSA, EdDSA, Diffie-Hellman) | [NIST IR 8547](https://csrc.nist.gov/pubs/ir/8547/final) |
| After 2035 | NIST disallows them | [NIST IR 8547](https://csrc.nist.gov/pubs/ir/8547/final) |

The NIST dates bind US federal systems. For everyone else they are a good guide
to when platforms will move.

## Check it yourself

```bash
# OpenSSL 3.5 or later
openssl s_client -connect your-app.com:443 -servername your-app.com \
  -groups X25519MLKEM768 -tls1_3 </dev/null
```

Look for `Negotiated TLS1.3 group: X25519MLKEM768`. In Chrome, open DevTools →
Security and look for the same name.
