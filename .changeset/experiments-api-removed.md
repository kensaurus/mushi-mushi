---
"mushi-mushi": minor
---

Self-hosted servers deployed with `mushi-mushi selfhost up` no longer include the Experiments API. No published Mushi Mushi SDK, CLI or MCP called it, and no hosted app had assigned a visitor.

- Removed routes (they answer 404): `GET` and `POST /v1/admin/experiments`, `GET /v1/admin/experiments/stats`, `GET`, `PATCH` and `DELETE /v1/admin/experiments/:id`, `POST /v1/admin/experiments/:id/variants`, `PATCH` and `DELETE /v1/admin/experiments/:id/variants/:vid`, `POST /v1/admin/experiments/:id/analyze`, `/launch` and `/stop`, and `POST /v1/sdk/experiment/assign` and `/v1/sdk/experiment/convert`.
- Removed function: `experiment-analyzer`. `selfhost up` no longer deploys it; one already deployed stays until you run `supabase functions delete experiment-analyzer`.
- The tables `experiments`, `experiment_variants` and `experiment_assignments` stay in this release, unread. The next release drops them. Export their rows before you upgrade to it if you want to keep them: [Upgrade notes](https://kensaur.us/mushi-mushi/docs/self-hosting/operate#upgrade-notes).
