-- 20261212600100_probe_consent_company
--
-- Endpoint probes (ADR 0107): the agreement names the company or person that
-- runs the app, and the person who agrees says they may agree for it (legal
-- review L8, 2026-12-07). An agreement without a name no longer counts, so
-- earlier ones are asked again. No row is changed.
--
-- Apply before the functions that read the column.
-- Rollback: alter table public.ai_probe_targets drop column consent_company;
set lock_timeout = '3s';

alter table public.ai_probe_targets
  add column if not exists consent_company text
  check (consent_company is null or char_length(btrim(consent_company)) between 2 and 200);

comment on column public.ai_probe_targets.consent_company is
  'The company or person that runs the app, as typed by the person in consent_by, who said they may agree for it. Null: nobody has agreed under these rules, and nothing is sent.';

reset lock_timeout;
