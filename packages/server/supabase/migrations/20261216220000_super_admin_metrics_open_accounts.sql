-- =============================================================================
-- Review r9 NEW 2 (2026-12-11): /users "Total signups 26 … Every account ever created on Mushi
-- Mushi, all time" read 29 that morning. An all-time count cannot fall; this one did, because
-- super_admin_metrics counted every auth.users row, and two things delete rows:
--   1. the daily retention sweep deletes the 24-hour synthetic fresh-eyes accounts (ADR 0053,
--      _shared/fresh-eyes-cleanup.ts); 3 of the 27 rows were synthetic on 2026-12-11;
--   2. closing an account deletes its user (api/routes/account-close.ts).
-- Synthetic accounts are flagged so "no company count sees them" (synthetic-accounts.ts); this view
-- was the one count that did. Now total_users and both signup windows leave them out, and the console
-- names the number "Accounts open now" (closed accounts are gone, so it is not "ever created").
-- Same columns, same grants (service_role only); CREATE OR REPLACE keeps the privileges.
-- =============================================================================

create or replace view public.super_admin_metrics as
  with
    sub_user_count as (
      select count(distinct p.owner_id)::int as paid_users,
             coalesce(sum(pp.monthly_price_usd), 0)::int as mrr_usd
        from public.billing_subscriptions bs
        join public.projects p          on p.id = bs.project_id
        join public.pricing_plans pp    on pp.id = bs.plan_id
       where bs.status in ('active','trialing','past_due')
         and pp.id <> 'hobby'
    ),
    user_counts as (
      select count(*)::int                                       as total_users,
             count(*) filter (where u.created_at > now() - interval '7 days')::int  as signups_last_7d,
             count(*) filter (where u.created_at > now() - interval '30 days')::int as signups_last_30d
        from auth.users u
       where not exists (select 1 from public.synthetic_accounts s where s.user_id = u.id)
         and coalesce(u.raw_app_meta_data->>'synthetic', 'false') <> 'true'
    ),
    churn as (
      select count(distinct project_id)::int as churn_last_30d
        from public.billing_subscriptions
       where status = 'canceled'
         and updated_at > now() - interval '30 days'
    )
  select uc.total_users,
         suc.paid_users,
         suc.mrr_usd,
         uc.signups_last_7d,
         uc.signups_last_30d,
         c.churn_last_30d
    from user_counts uc, sub_user_count suc, churn c;

revoke all on public.super_admin_metrics from anon, authenticated, public;
grant select on public.super_admin_metrics to service_role;

comment on view public.super_admin_metrics is
  'Aggregate operator metrics (MRR, accounts open now, signups, churn). Synthetic test accounts left out. Service-role only.';
