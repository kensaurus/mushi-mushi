---
"mushi-mushi": minor
---

From this release (1.43.0), self-hosted servers deployed with `mushi-mushi selfhost up` no longer include the Experiments API. No published Mushi Mushi SDK, CLI or MCP called it, and no hosted app had assigned a visitor.

- Removed routes (they answer 404): `GET` and `POST /v1/admin/experiments`, `GET /v1/admin/experiments/stats`, `GET`, `PATCH` and `DELETE /v1/admin/experiments/:id`, `POST /v1/admin/experiments/:id/variants`, `PATCH` and `DELETE /v1/admin/experiments/:id/variants/:vid`, `POST /v1/admin/experiments/:id/analyze`, `/launch` and `/stop`, and `POST /v1/sdk/experiment/assign` and `/v1/sdk/experiment/convert`.
- Removed function: `experiment-analyzer`. `selfhost up` no longer deploys it; one already deployed stays until you run `supabase functions delete experiment-analyzer`.
- The tables `experiments`, `experiment_variants` and `experiment_assignments` stay through 1.43.x, unread, and 1.44.0 drops them. Export their rows before you upgrade to 1.44.0 or later if you want to keep them: [Upgrade notes](https://kensaur.us/mushi-mushi/docs/self-hosting/operate#upgrade-notes).
