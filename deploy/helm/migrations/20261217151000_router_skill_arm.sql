-- 20261217151000_router_skill_arm
--
-- ADR 0140: a skill's own arm in the role router. A read-only skill step (an audit) is a plan-role
-- pick; how each model did on THAT skill joins the role's outcomes for the next pick
-- (_shared/model-router-skill-arm.ts). A model that refuses the skill (security discovery) loses
-- that arm on the evidence, with no list of models anywhere, and recovers as it starts answering.
--
--   model_router_decisions.skill_slug      the read-only skill the pick was for (null for fixes).
--   model_router_decisions.audit_outcome   accepted | refused | empty | failed, written when the step
--                                          ends (skill-audit-steps.ts classifyAuditAnswer). refused and
--                                          failed count as failures, accepted as a success, empty as
--                                          no evidence.
--
-- Service role only, as before. Additive. Rollback: drop the two columns and the index.
set lock_timeout = '3s';

alter table public.model_router_decisions
  add column if not exists skill_slug text check (skill_slug is null or char_length(skill_slug) <= 80),
  add column if not exists audit_outcome text check (audit_outcome is null or audit_outcome in ('accepted', 'refused', 'empty', 'failed'));

create index if not exists model_router_decisions_skill_arm_idx
  on public.model_router_decisions (role, skill_slug, created_at)
  where skill_slug is not null and audit_outcome is not null;
