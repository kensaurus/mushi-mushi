# Single sign-on

Source: https://kensaur.us/mushi-mushi/docs/admin/sso

---
title: Single sign-on
description: Single sign-on with a SAML 2.0 identity provider is set up on request on the Enterprise plan. How to register a provider and prove your email domains.
---

# Single sign-on

**Route:** `/team?view=sso` (**Team → Single sign-on**; the old `/sso` address redirects there)

The Single sign-on view registers identity providers
for the active project in the Supabase Auth instance behind Mushi Mushi. Settings are
stored per project.

On Mushi Mushi Cloud, single sign-on is on the **Enterprise** plan, on request: [write to us](mailto:kensaurus@gmail.com?subject=Mushi%20Mushi%20single%20sign-on) before you start the steps below. On your own server, turn SAML on in Supabase Auth first.

Without the plan (the `sso` entitlement) the Team tab is
hidden, and opening the address shows which plan includes it. The API also checks the Enterprise license: without one it runs in
evaluation mode, which is licensed for development and testing only.

---

## Supported protocols

| Protocol | Use when |
|----------|---------|
| **SAML 2.0** | Your IdP exposes a metadata URL (Okta, Azure AD, Google Workspace) |
| **OpenID Connect** | Saved for audit only. Supabase's Auth Admin API has no OIDC endpoint, so Mushi Mushi cannot register it; the issuer and client ID are kept so you can quote them in a Supabase support ticket |

---

## Registering an identity provider

1. Press **Add a provider** and select **Provider type** — SAML 2.0 or OIDC.
2. Enter a **Provider name** — a human-readable label (e.g. "Acme Okta").
3. For **SAML**: enter the **Metadata URL** (the IdP's XML metadata endpoint). Its
   **Entity ID** is read from the metadata. If your IdP asks for our ACS URL first, the form shows it.
4. For **OIDC**: enter the **Issuer URL** and **Client ID** (the client secret is never stored).
5. Enter the **Email domains** that belong to this provider
   (e.g. `acme.com, acme.io`).
6. Click **Add provider**.
7. Prove each domain (next section). Until a domain is verified it does not
   send anyone to your provider.

For SAML, Mushi Mushi saves the row as `pending`, calls the Supabase Auth Admin API, and
on success shows:
- **ACS URL (Reply URL)**: paste this into your IdP's service-provider configuration
- **Audience / Entity ID**, ending in `/auth/v1/sso/saml/metadata`: paste this into your IdP as the service-provider entity ID

You need both values in your IdP's dashboard to complete the configuration. They stay on
the provider's row: open it to copy them again.

---

## Verifying a domain

Mushi Mushi sends a domain to Supabase Auth only after your team proves it owns
it. Every domain you enter gets a DNS record to add, shown under
**Sign-in domains**:

| Record | Value |
|--------|-------|
| Name | `_mushi-verification.<your domain>` |
| Type | `TXT` |
| Value | `mushi-domain-verification=<token>` |

Add the record at your DNS host, then press **Check**. DNS changes can take up
to an hour to show. Once the record is found the domain shows **Verified** and
routes sign-in to your provider.

- A domain can be verified by one team only. If another team verified it
  first, adding it answers `DOMAIN_CLAIMED`; contact support if you own it.
- Mushi Mushi reads every verified record again each day. If it is missing
  three days in a row the domain shows **Record missing** and stops routing
  sign-in until you press **Check** again.
- Domains entered before verification existed start as **Not verified**.
- Members see each domain's status; only owners and admins see the token and
  can add, check or remove domains.

---

## Identity providers

Each provider is a row; open it for its details:

| Column | Description |
|--------|-------------|
| **Provider** | Label you set at registration |
| **Type** | SAML or OIDC |
| **Domains** | The email domains you entered (only verified ones route sign-in) |
| **Status** | Registered, Pending, Failed, Waits for Supabase support or Disconnected |
| **Provider ID** | The Supabase Auth provider ID, for support reference |

If registration failed, an inline error appears below the provider name.

---

## Disconnecting a provider

Click **Disconnect** on a provider row and confirm. This removes the provider from
Supabase Auth and marks the row `disabled`; the row stays for the audit trail.

---

## Signing in

On the console sign-in page, type your work email and press **Sign in with SSO**.
Mushi Mushi sends the email's domain to Supabase Auth, which opens your identity
provider. A domain with no verified provider answers "Single sign-on is not set
up for" that domain.

If your team requires two-step sign-in, SSO users also enter a code from an
authenticator app (see [Sign-in and roles](/security/identity)).

Mushi Mushi does not offer SCIM provisioning. Invite and remove people from
**Team**.

---

## API

```bash
GET    /v1/admin/sso
GET    /v1/admin/sso/stats
POST   /v1/admin/sso   { providerType, providerName, metadataUrl, entityId, domains, issuerUrl, clientId }
DELETE /v1/admin/sso/:id
GET    /v1/admin/sso/domains
POST   /v1/admin/sso/domains          { domain }
POST   /v1/admin/sso/domains/verify   { domain }
DELETE /v1/admin/sso/domains/:domain
```

---

## Related pages

- [Sign-in and roles](/security/identity): two-step sign-in and who can change setup
- [Team members](/admin/teams): manage roles
- [Settings](/admin/settings): other project configuration
- [Billing](/admin/billing): single sign-on is on request on Enterprise
