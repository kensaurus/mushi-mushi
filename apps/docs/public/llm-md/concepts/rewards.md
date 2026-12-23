# Rewards & contributor identity

Source: https://kensaur.us/mushi-mushi/docs/concepts/rewards

---
title: Rewards & contributor identity
description: How the Mushi Mushi rewards program works. Reporters earn points for reports and triage, climb project-defined tiers, and get perks from your app via webhooks.
---

# Rewards & contributor identity

Reporters earn points when they submit and when triage completes. Points
climb a project-defined tier ladder and can grant host-app perks (roles,
credits) via signed webhooks — so good reports pay off without inventing a
second product.

---

## Design principles

1. **Identity is optional for reports, not for points.** Anyone can send a report.
   Points belong to a person, so they start once your app calls `identify()`.
   Reports and actions from before that call earn no rewards points.

2. **Awards are server-authoritative.** Points are never computed in the SDK.
   The SDK sends raw events. The server picks the rule, checks the caps and
   writes the points. A PostgreSQL trigger (`private.apply_activity_points`)
   then adds them to the person's totals in the same transaction.

3. **Points can follow reputation.** The server keeps a score from 0.1 to 1 for
   each reporter, based on how many of their reports were confirmed and how many
   were dismissed. A rule marked `multiplier_eligible` pays its base points times
   that score. Every other rule pays its full base points.

4. **Privacy first.** No PII is required. If `identify()` is called without
   `email` or `name` traits, `end_users.email_hash` and `display_name` stay null.
   An email you do pass is stored in `end_users` only as a SHA-256 hash. Without
   a name, the console shows a short label (`Tester #23ba`) for an ID that is a
   UUID, and otherwise the `external_user_id` you sent.

---

## Data model

```
end_users
  id                   uuid PK
  organization_id      uuid FK → organizations
  external_user_id     text   — the ID from your auth provider
  email_hash           text?  — SHA-256 of the email, never the email itself
  display_name         text?
  jwt_provider         text?  — 'google' | 'apple' | 'supabase' | …
  jwt_subject          text?
  jwt_verified_at      timestamptz? — set when a host JWT is verified
  opted_in_to_rewards  boolean — counts only with the two fields below
  rewards_consent_at   timestamptz? — when they answered; empty = never asked
  rewards_consent_text text?  — version of the text they answered
  anti_fraud_flags     text[]
  traits               jsonb
  first_seen_at        timestamptz
  last_seen_at         timestamptz
  created_at           timestamptz
  updated_at           timestamptz

end_user_activity
  id                   uuid PK
  end_user_id          uuid FK → end_users
  organization_id      uuid FK → organizations
  project_id           uuid? FK → projects
  action               text   — matches a reward_rules.action
  points_awarded       int    — 0 when the award was refused
  rule_id              uuid? FK → reward_rules
  rejected_reason      text?  — why an award was refused, such as a daily cap
  metadata             jsonb
  created_at           timestamptz
  retain_until         timestamptz — 90 days after created_at, then deleted

end_user_points
  end_user_id          uuid PK FK → end_users (1:1)
  organization_id      uuid
  total_points         int   — always ≥ 0; decides the tier
  points_30d           int   — earned in the last 30 days: counted again daily
                               (04:00 UTC), plus the awards since
  points_lifetime      int   — everything ever earned
  current_tier_id      uuid? FK → reward_tiers
  last_evaluated_at    timestamptz
  created_at           timestamptz
  updated_at           timestamptz

reward_rules
  id                   uuid PK
  organization_id      uuid FK → organizations
  project_id           uuid? FK → projects; empty = every app of the team without its own rule
  action               text   — e.g. 'page_view', 'report_submit'
  base_points          int
  max_per_day          int?
  max_per_user_lifetime int?
  multiplier_eligible  boolean
  requires_jwt_verification boolean
  enabled              boolean — off = no points for this action

reward_tiers
  id                   uuid PK
  organization_id      uuid FK → organizations
  slug                 text   — 'free' | 'explorer' | 'contributor' | 'champion'
  display_name         text
  display_order        int
  points_threshold     int
  perks                jsonb
  monetary_reward_usd  numeric?
  host_credit_payload  jsonb? — sent to your webhook when the tier is reached
  enabled              boolean
```

---

## Server-side award flow

```mermaid
flowchart TD
  A["POST /v1/sdk/activity"] --> B{API key valid?}
  B -- no --> X1[401]
  B -- yes --> C{rewards on for the project?}
  C -- no --> X2["200, nothing accepted"]
  C -- yes --> D["resolveEndUser: find or create"]
  D --> E{said yes to rewards?}
  E -- no --> X2
  E -- yes --> F{"project can verify its users, and this batch has no proof?"}
  F -- yes --> X2
  F -- no --> G["awardPointsForEndUser: project rule, else built-in default"]
  G --> H{rule needs a verified user, and this one is not?}
  H -- yes --> K["insert 0-pt activity row with the reason"]
  H -- no --> J{daily or lifetime cap reached?}
  J -- yes --> K
  J -- no --> M["base points, times the reputation score if the rule is eligible"]
  M --> N[INSERT end_user_activity]
  N --> O[trigger: apply_activity_points]
  O --> P[UPSERT end_user_points]
  P --> Q{new tier?}
  Q -- yes --> R[send reward.tier_changed]
  Q -- no --> S[done]
```

Each `end_user_activity` insert triggers `private.apply_activity_points` in the
same transaction, so `end_user_points` is updated with it. There is no separate
aggregation job to fall behind.

---

## SDK-side flow

```mermaid
sequenceDiagram
  participant Auth as Auth layer (your app)
  participant Mushi as Mushi Mushi SDK
  participant Buffer as Local buffer
  participant API as Mushi Mushi API

  Auth->>Mushi: identify(userId, { email, name })
  Note over Mushi: waits for the person's yes (consentMode)
  Note over Mushi: starts trackActivity (if enabled)
  Mushi->>Buffer: accumulate route / click / dwell events
  Mushi->>API: POST /v1/sdk/activity { user_id, user_traits, events }
  Note over Mushi: every flushIntervalMs (default 5 min)
```

On the web, the SDK captures these once a person is identified and has said yes. The
last two need `trackActivity: true` in `MushiRewardsConfig`:

- `session_minute`: once a minute while the page is open, up to 60 a day
- `screen_view_unique_per_day`: the first view of each route per day
- `element_selected`: clicks on elements with a `data-testid` attribute

For custom actions, call `Mushi.recordActivity('lesson_completed', { … })`. The SDK
batches these and sends them to `POST /v1/sdk/activity`. In React Native no action is
captured on its own: call `recordActivity()`, with `trackActivity: true` so the batches
are sent.

---

## Identity verification

A rule marked `requires_jwt_verification: true` awards points only when the
request proves who the person is, with a valid JWT from your app or a signed
`X-Mushi-User-Token`. Once your project has an identity provider or an identity
secret, `POST /v1/sdk/activity` accepts no batch without that proof.

```mermaid
sequenceDiagram
  SDK->>App: verifyUserToken() callback
  App-->>SDK: JWT (from your auth provider)
  SDK->>API: POST /v1/sdk/activity { host_jwt: "…", events }
  API->>JWKS: verify JWT signature + expiry
  JWKS-->>API: claims { sub, email }
  API->>DB: update end_users.jwt_verified_at
  API->>DB: award points
```

The JWKS endpoint for your auth provider is registered once in the admin
console under **Rewards → Settings → Identity verification**. Supported providers:
Supabase Auth, Apple Sign In, Google Sign In, and any provider that serves a
standard `/.well-known/jwks.json`.

---

## Reputation and points

Tiers do not change how many points an action earns. The only thing that scales
points is the reporter's reputation score, and only for rules marked
`multiplier_eligible`:

```
points_awarded = round(base_points × reputation score)
```

The score runs from 0.1 to 1. A new reporter starts at 1. Of the built-in
defaults, sending a report (`report.submitted`, `report_submit`) and the first
report on a component are scaled. An award never goes below 0.

---

## Checks on rewards

- **Caps.** A rule can cap an action per person per day (the last 24 hours) and
  over a lifetime. A refused award is still recorded, with `points_awarded = 0`
  and the reason in `rejected_reason`. A rule that is off records nothing.
- **Flags.** `end_users.anti_fraud_flags` holds `suspicious` or `cross_account` when the
  person's device was flagged by the [anti-gaming checks](/concepts/anti-gaming). It holds
  `velocity_anomaly` when the daily check (`private.detect_reward_anomalies()`,
  04:00 UTC) finds `points_30d` more than 5× their organization's median, in an
  organization with enough activity to compare. That check clears the flag when
  they are no longer above that line.
- **Payouts.** A monetary payout to a flagged person is held, not sent. Disputes
  are reviewed in `reward_disputes`.
- **Payout budget.** `rewards_monthly_payout_budget_usd` in `project_settings`
  limits what is paid out in a month, in US dollars. A payout over it is held and
  tried again in a later run. It does not limit points.

---

## Webhooks reference

Register webhook endpoints in the admin console on the **Rewards** page. All
payloads are `POST`, `Content-Type: application/json`, and signed with
`X-Mushi-Signature: sha256=<hex HMAC-SHA256 of the body>`. `mushi-mushi/node`
exports `createMushiRewardsHandler` to verify and route them.

Every payload carries `event`, `end_user_id`, `occurred_at` and `webhookId`, plus
the event's own fields. A webhook with an empty event list receives every event.

Two events are sent today:

### `reward.tier_changed`

```json
{
  "event": "reward.tier_changed",
  "end_user_id": "6f1c0d3e-…",
  "tier_before": { "slug": "explorer", "display_name": "Explorer" },
  "tier_after": { "slug": "contributor", "display_name": "Contributor", "perks": {} },
  "host_credit_payload": { "kind": "role", "role": "contributor" },
  "occurred_at": "2026-05-17T12:34:56Z",
  "webhookId": "…"
}
```

### `reward.quest_completed`

```json
{
  "event": "reward.quest_completed",
  "end_user_id": "6f1c0d3e-…",
  "quest_id": "quest_001",
  "quest_name": "First Feedback",
  "bonus_points": 100,
  "occurred_at": "2026-05-17T12:34:56Z",
  "webhookId": "…"
}
```

`reward.points_awarded`, `reward.payout_requested` and `reward.payout_paid` are
reserved event names you can subscribe to, but nothing sends them yet.
