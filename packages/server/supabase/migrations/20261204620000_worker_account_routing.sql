-- ============================================================================
-- 20261204620000_worker_account_routing
--
-- Who pays on a local worker (ADR 0109, amending ADR 0048's one Cursor
-- account per machine). A worker may list several Cursor accounts, each by
-- the environment variable that holds its key; it sends each new Cursor run
-- to the account with included usage left, in the order its owner sets.
--
--   work_hosts.account_routing   the owner's settings for that machine's
--                                accounts: { paused, allowUnmetered,
--                                accounts: [{ id, priority, enabled,
--                                capFirst, capOther }] }. Sent to the worker
--                                in the heartbeat answer. Written only by
--                                PUT /v1/admin/work/hosts/:id/accounts, after
--                                its audit row (ADR 0090). Never a key.
--   work_claims.cursor_account_id  the account a run billed (the worker's own
--                                short id for it, never an e-mail or key).
--   work_claims.account_spent    that account refused the run as spent: the
--                                report went back to the front, and the run
--                                counts against neither the lane's machine
--                                failure streak nor the report's.
--
-- The meters themselves ride in work_hosts.status.accounts (telemetry,
-- cleaned field by field in _shared/work-telemetry.ts cleanAccounts).
--
-- The same rules for the keys in Settings > AI keys (cloud agents and
-- spend-down):
--   byok_keys.usage_reading     the key's account meter (used percents,
--                               reset date, on-demand state and spend),
--                               refreshed every 10 minutes by the
--                               spend-down cron (_shared/cursor-usage-db.ts).
--                               Never the key or a token.
--   byok_keys.usage_read_at     when it was last read (or tried).
--   byok_keys.usage_read_error  why the last read failed (refused,
--                               rate_limited, unavailable, unreadable,
--                               no_secret), else null.
--   byok_keys.usage_meter       true = read this key's meter. OFF by default
--                               (opt-in, audited): the call is Cursor's own
--                               but undocumented, so Mushi never reads a
--                               customer's account without being asked.
--   byok_keys.usage_cap_first / usage_cap_other
--                               where new fixes stop using the key (used
--                               percent of Cursor's own models / Other
--                               models, 50..100); null = 98 (97 with
--                               on-demand billing on).
--
-- ADDITIVE: nullable columns and columns with safe defaults. Safe
-- before or after deploying api: the routes read the new columns with a
-- fallback and answer 409 MIGRATION_PENDING on a write until they exist. RLS
-- is unchanged (work_hosts and work_claims stay service role only).
-- ============================================================================

ALTER TABLE public.work_hosts
  ADD COLUMN IF NOT EXISTS account_routing jsonb
    CHECK (
      account_routing IS NULL
      OR (
        jsonb_typeof(account_routing) = 'object'
        AND jsonb_typeof(account_routing -> 'accounts') = 'array'
        AND jsonb_array_length(account_routing -> 'accounts') <= 8
        AND pg_column_size(account_routing) <= 4096
      )
    );

ALTER TABLE public.work_claims
  ADD COLUMN IF NOT EXISTS cursor_account_id text
    CHECK (cursor_account_id IS NULL OR cursor_account_id ~ '^[a-z0-9][a-z0-9-]{0,31}$'),
  ADD COLUMN IF NOT EXISTS account_spent boolean NOT NULL DEFAULT false;

ALTER TABLE public.byok_keys
  ADD COLUMN IF NOT EXISTS usage_reading jsonb
    CHECK (usage_reading IS NULL OR (jsonb_typeof(usage_reading) = 'object' AND pg_column_size(usage_reading) <= 16384)),
  ADD COLUMN IF NOT EXISTS usage_read_at timestamptz,
  ADD COLUMN IF NOT EXISTS usage_read_error text
    CHECK (usage_read_error IS NULL OR usage_read_error IN ('refused', 'rate_limited', 'unavailable', 'unreadable', 'no_secret')),
  ADD COLUMN IF NOT EXISTS usage_meter boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS usage_cap_first numeric
    CHECK (usage_cap_first IS NULL OR (usage_cap_first >= 50 AND usage_cap_first <= 100)),
  ADD COLUMN IF NOT EXISTS usage_cap_other numeric
    CHECK (usage_cap_other IS NULL OR (usage_cap_other >= 50 AND usage_cap_other <= 100));

COMMENT ON COLUMN public.byok_keys.usage_reading IS
  'ADR 0109: the key''s Cursor account meter (used percents, reset, on-demand), read every 10 minutes by the spend-down cron. Never the key or a token.';
COMMENT ON COLUMN public.byok_keys.usage_meter IS
  'ADR 0109: true = read this key''s usage meter (off by default; turned on in the console, audited, with a reason).';
COMMENT ON COLUMN public.byok_keys.usage_cap_first IS
  'ADR 0109: new fixes stop using this key at this used percent of Cursor''s own models (null = 98).';
COMMENT ON COLUMN public.byok_keys.usage_cap_other IS
  'ADR 0109: new fixes stop using this key at this used percent of Other models (null = 98).';

COMMENT ON COLUMN public.work_hosts.account_routing IS
  'Who pays on this worker (ADR 0109): the order, caps and stops of its Cursor accounts, set by the machine''s owner in the console and sent in the heartbeat answer. Never a key.';
COMMENT ON COLUMN public.work_claims.cursor_account_id IS
  'The worker''s Cursor account this run billed (its short id from worker.json), ADR 0109.';
COMMENT ON COLUMN public.work_claims.account_spent IS
  'The run''s Cursor account refused it as spent (ADR 0109): not counted against the lane or the report; the report went back to the front.';
