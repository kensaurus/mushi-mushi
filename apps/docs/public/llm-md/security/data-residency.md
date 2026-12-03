# Data residency

Source: https://kensaur.us/mushi-mushi/docs/security/data-residency

---
title: Data residency
description: Where Mushi Mushi Cloud stores data (Tokyo, ap-northeast-1), why there is no region picker, and what the SDK does about regions.
---

# Data residency

> **Scenario:** Your EU customers' data must stay in the EU. You need to know where report ingestion, embeddings, screenshots, and AI calls actually go today.

Mushi Mushi Cloud stores every project in Tokyo, Japan: one Supabase project in `ap-northeast-1` (`dxptnwrhwsqckaftyymj`). There is no other region to choose. The console used to show a region picker (US / EU / JP); it moved no data, so it was removed. A region label already saved on a project changes nothing. US and EU clusters are planned, not live. Model calls go to the US-based providers listed in the [Privacy Policy](/legal/privacy#5-sub-processors), unless you self-host and choose otherwise.

## Regions

| Region label on a project | Where the data lives | Planned dedicated cluster |
| --- | --- | --- |
| none, **US**, **EU** or **JP** | Tokyo (`ap-northeast-1`), the single hosted project | `us-east-1`, `eu-central-1`, none for JP |

  If your data must stay in a particular region today, self-host Mushi Mushi there. When a regional cluster ships, moving an existing project to it will need an export and restore.

## How the SDK routes

The browser SDK has no `region` option. It sends everything to `apiEndpoint`,
which defaults to `https://dxptnwrhwsqckaftyymj.supabase.co/functions/v1/api`,
and every region resolves to that endpoint today. API keys use one `mushi_…`
format in every region.

`mushi-mushi/core` also exports `resolveRegionEndpoint`, which asks the
gateway which endpoint serves a project and caches the answer in
`localStorage` for 24 hours. Until regional clusters ship it returns the same
endpoint.

```ts
import { resolveRegionEndpoint } from 'mushi-mushi/core'

const endpoint = await resolveRegionEndpoint({
  projectId: 'YOUR_PROJECT_ID',
  apiEndpoint: 'https://dxptnwrhwsqckaftyymj.supabase.co/functions/v1/api',
})
```

## Attestation

There is no cross-region attestation yet. With one hosted project there is nothing to compare against. A region label saved before the picker was removed stays in `projects.data_residency_region` and `region_routing`; nothing reads it to move or route data. **Compliance** shows where data is stored.

Screenshots and session replays are stored in the same Tokyo project as their report and are deleted with it: by the report retention window, project deletion or a subject erasure.

## Self-hosting

If you self-host on your own Supabase project, you control the region entirely — pick any Supabase-supported region at project creation.

## GDPR notes

- Data is encrypted at rest by Supabase's disk encryption. Report columns are not encrypted separately.
- DSARs (data subject access requests) are tracked in the `data_subject_requests` table via `POST /v1/admin/compliance/dsars`; see [SOC 2 readiness](/security/soc2#dsar-data-subject-access-request).
- Transfers from the EEA and UK to Japan rely on the EU's adequacy decision for Japan; transfers to US model providers are covered in the [Privacy Policy](/legal/privacy).
