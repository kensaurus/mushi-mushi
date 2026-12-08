/**
 * ADR 0134: a lane, spend-down and automatic fixes start on their own only for a kind of report
 * whose fixes provably ship (fix_outcome_strata). Suites that exercise the other rules seed every
 * kind as certified, so a report fixture picks exactly as it did before the kinds existed. A suite
 * about the kinds themselves seeds its own rows.
 */
export const CERTIFIED_KINDS = ['rule', 'stage1', 'stage2'].flatMap((method) =>
  ['widget', 'api', 'sentry', 'alarm', 'check', 'other'].map((source_kind) => ({
    method,
    source_kind,
    n: 60,
    shipped_ok: 45,
    look_first: false,
    auto_certified: true,
    spend_certified: true,
  })),
)
