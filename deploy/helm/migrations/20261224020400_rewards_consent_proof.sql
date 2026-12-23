-- 20261224020400_rewards_consent_proof
--
-- What a person answered about rewards, with its proof: when, to which text,
-- through which SDK, and how (the SDK's question, or the app's own).
-- end_users.opted_in_to_rewards alone cannot say whether anybody was asked.
-- From now on (functions/_shared/rewards-consent.ts):
--   yes      opted_in_to_rewards, with a time and a text version;
--   no       not opted_in_to_rewards, with a time;
--   unasked  anything else, so also a yes from before these columns.
-- Nothing is filled in for older rows, and nobody's points change.
-- Additive and idempotent. export_end_user_data() exports the whole row, so
-- the new columns are in a person's export, and they go with the row.
-- Rollback: alter table public.end_users drop column rewards_consent_at,
--   drop column rewards_consent_text, drop column rewards_consent_sdk,
--   drop column rewards_consent_how;

alter table public.end_users
  add column if not exists rewards_consent_at   timestamptz,
  add column if not exists rewards_consent_text text check (length(rewards_consent_text) between 1 and 64),
  add column if not exists rewards_consent_sdk  text check (length(rewards_consent_sdk) between 1 and 96),
  add column if not exists rewards_consent_how  text check (rewards_consent_how in ('question', 'app'));

comment on column public.end_users.rewards_consent_at is
  'When this person last answered the rewards question. Null: never asked.';
comment on column public.end_users.rewards_consent_text is
  'Version of the question text they answered. A yes without it does not count.';
comment on column public.end_users.rewards_consent_sdk is
  'SDK package and version that sent the answer.';
comment on column public.end_users.rewards_consent_how is
  'question: the SDK asked. app: the host app asked and passed its own text version.';
