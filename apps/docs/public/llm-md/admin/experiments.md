# Experiments

Source: https://kensaur.us/mushi-mushi/docs/admin/experiments

---
title: Experiments
description: Experiments (A/B tests) was a Mushi Mushi console page. It is retired, and its API is removed.
robots:
  index: false
  follow: true
---

# Experiments

**Route:** `/experiments` now redirects to Settings, keeping the app you had open.

This page is retired. It left the sidebar on 2026-12-06 after 90 days with no use: no app ever assigned a visitor to a variant. Its console code and its API were removed in the following releases.

## What was removed

- The console page (Summary, Experiments and New tabs, and the experiment drawer).
- The admin API under `/v1/admin/experiments`.
- The SDK endpoints `POST /v1/sdk/experiment/assign` and `POST /v1/sdk/experiment/convert`. No published Mushi Mushi SDK called them, and the REST reference listed them as not yet a stable contract.

Experiments you created stay in your database for now. If you self-host Mushi Mushi and used these endpoints, open an issue on [GitHub](https://github.com/kensaurus/mushi-mushi/issues).

## Related pages

- [AI prompts](/admin/prompt-lab): A/B test the prompts behind Mushi Mushi's own AI steps (a separate feature)
