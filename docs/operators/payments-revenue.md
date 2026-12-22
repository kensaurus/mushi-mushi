# Payments & revenue: operator notes

`/revenue` (operators only) shows every payment of every Kensaurus app and Tsumagoi: the web from Stripe, the App Store and Google Play from RevenueCat's events. It reads `kensaurus-ops?view=revenue` on kenji (yen-yen `docs/kensaurus-provider-watch.md`, "Payments and revenue").

- **Server:** `GET /v1/admin/kensaurus/revenue` in `api-ext` (`api/routes/kensaurus-ops.ts`), behind `jwtAuth` and `MUSHI_OPERATOR_USER_IDS`. It uses the same two secrets as Providers & AI routes, `KENSAURUS_OPS_URL` and `KENSAURUS_OPS_CONSOLE_TOKEN`. Without them it answers 404.
- **Order of deploy:** kenji's `kensaurus-ops` first. Against an older one the route answers 502 `upstream_invalid` and the page says the payments API is not deployed yet.
- **Caching:** 60 s per isolate. The page's Refresh reads again.
- **Money:** amounts stay in the currency they were paid in. "Kept" is paid minus refunded, before card and store fees. Test purchases are marked and left out of totals.
- **Privacy:** no customer name, email, card or receipt link reaches the console. Rows carry the Stripe payment id or the store order number.
- **Read only:** refunds are made in Stripe or the store.
