# Providers & AI routes: operator notes

`/providers` (operators only) shows the shared AI provider accounts, spend and model routes of every Kensaurus app, read from `kensaurus-ops` on kenji (yen-yen `docs/kensaurus-provider-watch.md`, "Operator console API").

- **Server:** `GET`/`POST /v1/admin/kensaurus/ops` in `api-ext` (`api/routes/kensaurus-ops.ts`), behind `jwtAuth` and `MUSHI_OPERATOR_USER_IDS`. It needs the secrets `KENSAURUS_OPS_URL` and `KENSAURUS_OPS_CONSOLE_TOKEN`. Without them the route answers 404, so a self-hosted install shows nothing.
- **Caching:** the server holds each snapshot for 60 s. The page's Refresh and every write read again with `?fresh=1`.
- **Writes:** the server sets `actor` to `console:<user id>`, and kenji audits every change (History tab). An upstream 401 becomes 502 `upstream_auth`, which means the token here and on kenji differ.
- **Guards:** the page will not turn off or delete an app's last enabled default route (upstream answers 409). It offers only models that have a price row.

## When a vendor releases a model

Nothing has to be edited for a new release to work (ADR 0039, amendment 2026-12-23). What happens, and where to look:

| Step | Where it comes from | What you see |
| --- | --- | --- |
| Known | `model-registry-sync`, daily | The id is accepted for improvement runs and named in cost rows |
| Priced | the shared price list | Pickers show the price. Until the row exists the model is listed without one, its calls count as unpriced, and nothing follows an older model |
| In the pickers | `GET /v1/admin/byok/anthropic/models` | Settings and improvement runs list it, and recommend it when it costs no more than the model it follows |
| Tried for fixes | Cursor's model list, read daily | The pick's reason says "evidence inherited from ..." until the model has results of its own. After five of them in a role it is compared like any other |
| Costed in Langfuse | the same price as the `llm_invocations` row | One generation per call, joined by `langfuse_trace_id`. Embeddings are left out |

- **Move a route:** when kenji has tested a newer release for a route and leaves the choice to a person, the Routes tab lists it under "Newer model ready". Switch sends the whole tested change as one save, so kenji can put the old model back if the new one is refused.
- **A refused model:** a vendor's 400 or 404 about the model or one of its settings is reported to kenji with its status, and the next step of the route answers. A 400 about the content of a call is not reported.
- **Keep a role on one model:** choose it in Settings → General → Fixes. A saved model is never replaced.
- **Langfuse totals leave embeddings out.** Read those on the Costs page, or in `llm_invocations` under the stage `embedding`. `LANGFUSE_TRACE_EMBEDDINGS=on` sends them too, one unit each.
- **Stage defaults do not move.** Changing one in `_shared/models.ts` needs a new prompt eval record (ADR 0089).
