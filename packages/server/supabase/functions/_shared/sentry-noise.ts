/**
 * FILE: sentry-noise.ts
 * PURPOSE: Which imported Sentry issues are bugs, which are signals, and which
 *          a project chose not to file at all (ADR 0076, amending ADR 0075 §7).
 *
 * Many Sentry issues are not bugs anyone can fix from a stack: the app's own
 * rage/dead-click detector ("Rage click: 3x on …"), Sentry's web-vital issues
 * ("Poor INP: 624.0 on /x", "Poor CLS"), and whatever a project names as noise
 * (OTA "Failed to download from …", "Gateway Timeout"). They go to the Signals
 * lane: listed, not diagnosed, not counted against the plan, gone after 14
 * days unless a person promotes one.
 *
 * Defaults keep an existing project's intake as it was, except the two kinds
 * that are clearly not bugs (behaviour guesses were already signals; web
 * vitals are new, and can be turned off). The level floor, the environment
 * allowlist and the event/user threshold are off until a project sets them.
 * Every issue not filed as a bug is counted (`sentry_intake_counts`).
 *
 * Pure apart from `loadSentryNoisePolicy`.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';
import { BEHAVIOUR_GUESS_TITLE } from './report-signal.ts';
import type { SentryIntakeReason } from './sentry-tenant.ts';

export type SentrySignalKind = 'behaviour' | 'web_vital' | 'title_pattern' | 'below_threshold';

export interface SentryNoisePolicy {
  webVitalsAsSignals: boolean;
  titlePatterns: string[];
  minLevel: SentryLevel | null;
  minEvents: number | null;
  minUsers: number | null;
  environments: string[];
}

export const DEFAULT_SENTRY_NOISE_POLICY: SentryNoisePolicy = {
  webVitalsAsSignals: true,
  titlePatterns: [],
  minLevel: null,
  minEvents: null,
  minUsers: null,
  environments: [],
};

export const SENTRY_LEVELS = ['debug', 'info', 'warning', 'error', 'fatal'] as const;
export type SentryLevel = (typeof SENTRY_LEVELS)[number];

/** Sentry's web-vital issues: "Poor INP: 624.0 on /x", "Poor CLS", "Poor LCP …". */
const WEB_VITAL_TITLE = /^poor (inp|lcp|cls|fcp|ttfb|fid)\b/i;

/** Mirrors the CHECKs on project_settings. */
export const MAX_TITLE_PATTERNS = 20;
export const MAX_TITLE_PATTERN_LENGTH = 120;
export const MAX_ENVIRONMENTS = 20;

export type SentryNoiseDecision =
  | { file: 'bug' }
  | { file: 'signal'; kind: SentrySignalKind; reason: SentryIntakeReason }
  | { file: 'none'; reason: Extract<SentryIntakeReason, 'below_min_level' | 'environment_filtered'> };

function levelRank(level: string | null | undefined): number {
  const i = SENTRY_LEVELS.indexOf(String(level ?? '').toLowerCase() as SentryLevel);
  // Sentry's default level is error; an unknown level is filed.
  return i === -1 ? SENTRY_LEVELS.indexOf('error') : i;
}

function toCount(v: unknown): number | null {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/** Whether a known count is under a set minimum. An unknown count passes (event alerts carry none). */
function underMinimum(count: unknown, min: number | null): boolean {
  if (min == null) return false;
  const n = toCount(count);
  return n != null && n < min;
}

/** Whether the payload says how often the issue was seen. An event alert does not. */
export function sentryCountsKnown(issue: { count?: unknown; userCount?: unknown } | null | undefined): boolean {
  return toCount(issue?.count) != null || toCount(issue?.userCount) != null;
}

/** Whether the issue has reached the project's event/user threshold. */
export function meetsSentryThreshold(
  issue: { count?: unknown; userCount?: unknown },
  policy: Pick<SentryNoisePolicy, 'minEvents' | 'minUsers'>,
): boolean {
  return !underMinimum(issue.count, policy.minEvents) && !underMinimum(issue.userCount, policy.minUsers);
}

/**
 * What to do with one Sentry issue. Order: the project's hard filters
 * (environment, level), then signal kinds, then the threshold. A behaviour
 * guess stays a signal whatever the project set (ADR 0075 §7).
 */
export function classifySentryNoise(
  input: {
    title: string | null | undefined;
    level?: string | null;
    environment?: string | null;
    count?: unknown;
    userCount?: unknown;
  },
  policy: SentryNoisePolicy = DEFAULT_SENTRY_NOISE_POLICY,
): SentryNoiseDecision {
  const title = (input.title ?? '').trim();
  if (policy.environments.length > 0) {
    const env = (input.environment ?? '').trim().toLowerCase();
    if (env && !policy.environments.some((e) => e.toLowerCase() === env)) return { file: 'none', reason: 'environment_filtered' };
  }
  if (policy.minLevel && levelRank(input.level) < levelRank(policy.minLevel)) return { file: 'none', reason: 'below_min_level' };
  // The app's own tap detector: the same regex as report-signal.ts and the `lane` column.
  if (BEHAVIOUR_GUESS_TITLE.test(title)) return { file: 'signal', kind: 'behaviour', reason: 'signal_behaviour' };
  if (policy.webVitalsAsSignals && WEB_VITAL_TITLE.test(title)) return { file: 'signal', kind: 'web_vital', reason: 'signal_web_vital' };
  const lower = title.toLowerCase();
  if (policy.titlePatterns.some((p) => p && lower.includes(p.toLowerCase()))) {
    return { file: 'signal', kind: 'title_pattern', reason: 'signal_title_pattern' };
  }
  if (!meetsSentryThreshold(input, policy)) return { file: 'signal', kind: 'below_threshold', reason: 'signal_below_threshold' };
  return { file: 'bug' };
}

function stringList(v: unknown, max: number, maxLen: number): string[] {
  if (!Array.isArray(v)) return [];
  const out = v
    .filter((s): s is string => typeof s === 'string')
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && s.length <= maxLen);
  return [...new Set(out)].slice(0, max);
}

function positiveInt(v: unknown): number | null {
  return typeof v === 'number' && Number.isInteger(v) && v >= 1 ? v : null;
}

/** A project_settings row (or a request body) as a policy. Unknown values fall back to the defaults. */
export function noisePolicyFromRow(row: Record<string, unknown> | null | undefined): SentryNoisePolicy {
  if (!row) return { ...DEFAULT_SENTRY_NOISE_POLICY };
  const level = typeof row.sentry_min_level === 'string' && (SENTRY_LEVELS as readonly string[]).includes(row.sentry_min_level)
    ? (row.sentry_min_level as SentryLevel)
    : null;
  return {
    webVitalsAsSignals: row.sentry_signal_web_vitals !== false,
    titlePatterns: stringList(row.sentry_signal_title_patterns, MAX_TITLE_PATTERNS, MAX_TITLE_PATTERN_LENGTH),
    minLevel: level,
    minEvents: positiveInt(row.sentry_min_events),
    minUsers: positiveInt(row.sentry_min_users),
    environments: stringList(row.sentry_environments, MAX_ENVIRONMENTS, 64),
  };
}

/** Mirrors CHECK project_settings_sentry_assignee_check. */
export const SENTRY_ASSIGNEE_RE = /^((user|team):[0-9]{1,20}|[A-Za-z0-9._%+@-]{1,254})$/;
const ENVIRONMENT_RE = /^[A-Za-z0-9._\/-]{1,64}$/;

/** The Sentry card's settings, as GET/PUT /v1/admin/projects/:id/sentry/policy speak them. */
export interface SentryPolicySettings {
  verdictComments: boolean;
  archiveNotActionable: boolean;
  assignee: string | null;
  webVitalsAsSignals: boolean;
  titlePatterns: string[];
  minLevel: SentryLevel | null;
  minEvents: number | null;
  minUsers: number | null;
  environments: string[];
}

export const SENTRY_POLICY_COLUMNS =
  'sentry_verdict_comments, sentry_archive_not_actionable, sentry_assignee, sentry_signal_web_vitals, sentry_signal_title_patterns, sentry_min_level, sentry_min_events, sentry_min_users, sentry_environments';

export function sentryPolicyFromRow(row: Record<string, unknown> | null | undefined): SentryPolicySettings {
  const noise = noisePolicyFromRow(row);
  return {
    verdictComments: row?.sentry_verdict_comments !== false,
    archiveNotActionable: row?.sentry_archive_not_actionable !== false,
    assignee: typeof row?.sentry_assignee === 'string' && row.sentry_assignee.trim() ? row.sentry_assignee.trim() : null,
    webVitalsAsSignals: noise.webVitalsAsSignals,
    titlePatterns: noise.titlePatterns,
    minLevel: noise.minLevel,
    minEvents: noise.minEvents,
    minUsers: noise.minUsers,
    environments: noise.environments,
  };
}

/**
 * A PUT body → the project_settings columns to write. Only the keys present
 * are written; `null` (or `''`, `[]`) clears an optional one. Pure.
 */
export function parseSentryPolicyPatch(
  body: unknown,
): { ok: true; patch: Record<string, unknown> } | { ok: false; message: string } {
  const b = body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
  if (!b) return { ok: false, message: 'Send a JSON object.' };
  const patch: Record<string, unknown> = {};
  const bool = (key: string, column: string): string | null => {
    if (!(key in b)) return null;
    if (typeof b[key] !== 'boolean') return `${key} must be true or false.`;
    patch[column] = b[key];
    return null;
  };
  const count = (key: string, column: string): string | null => {
    if (!(key in b)) return null;
    const v = b[key];
    if (v === null || v === '') {
      patch[column] = null;
      return null;
    }
    const n = Number(v);
    if (!Number.isInteger(n) || n < 1 || n > 100000) return `${key} must be a whole number from 1 to 100000, or empty.`;
    patch[column] = n;
    return null;
  };
  const list = (key: string, column: string, max: number, valid: (s: string) => boolean, what: string): string | null => {
    if (!(key in b)) return null;
    const v = b[key];
    if (v === null || v === '') {
      patch[column] = [];
      return null;
    }
    if (!Array.isArray(v) || v.some((s) => typeof s !== 'string')) return `${key} must be a list of text.`;
    const items = [...new Set((v as string[]).map((s) => s.trim()).filter(Boolean))];
    if (items.length > max) return `At most ${max} ${what}.`;
    const bad = items.find((s) => !valid(s));
    if (bad !== undefined) return `"${bad.slice(0, 60)}" is not a valid ${what.replace(/s$/, '')}.`;
    patch[column] = items;
    return null;
  };
  const errors = [
    bool('verdictComments', 'sentry_verdict_comments'),
    bool('archiveNotActionable', 'sentry_archive_not_actionable'),
    bool('webVitalsAsSignals', 'sentry_signal_web_vitals'),
    count('minEvents', 'sentry_min_events'),
    count('minUsers', 'sentry_min_users'),
    list('titlePatterns', 'sentry_signal_title_patterns', MAX_TITLE_PATTERNS, (s) => s.length <= MAX_TITLE_PATTERN_LENGTH, 'title patterns'),
    list('environments', 'sentry_environments', MAX_ENVIRONMENTS, (s) => ENVIRONMENT_RE.test(s), 'environments'),
  ];
  if ('assignee' in b) {
    const v = b.assignee;
    if (v === null || v === '') patch.sentry_assignee = null;
    else if (typeof v !== 'string' || !SENTRY_ASSIGNEE_RE.test(v.trim())) {
      errors.push('assignee must be user:<id>, team:<id>, a Sentry username or an email.');
    } else patch.sentry_assignee = v.trim();
  }
  if ('minLevel' in b) {
    const v = b.minLevel;
    if (v === null || v === '') patch.sentry_min_level = null;
    else if (typeof v !== 'string' || !(SENTRY_LEVELS as readonly string[]).includes(v)) {
      errors.push(`minLevel must be one of ${SENTRY_LEVELS.join(', ')}, or empty.`);
    } else patch.sentry_min_level = v;
  }
  const first = errors.find((e): e is string => typeof e === 'string');
  if (first) return { ok: false, message: first };
  if (Object.keys(patch).length === 0) return { ok: false, message: 'Nothing to change.' };
  return { ok: true, patch };
}

/** Rows of sentry_intake_counts → totals per reason, largest first. */
export function summarizeIntakeCounts(rows: Array<{ reason?: unknown; n?: unknown }>): Array<{ reason: string; count: number }> {
  const totals = new Map<string, number>();
  for (const r of rows) {
    if (typeof r.reason !== 'string') continue;
    const n = typeof r.n === 'number' ? r.n : Number(r.n);
    if (!Number.isFinite(n) || n <= 0) continue;
    totals.set(r.reason, (totals.get(r.reason) ?? 0) + n);
  }
  return [...totals.entries()].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count);
}

export const NOISE_POLICY_COLUMNS =
  'sentry_signal_web_vitals, sentry_signal_title_patterns, sentry_min_level, sentry_min_events, sentry_min_users, sentry_environments';

/**
 * The project's policy. A failed read (or the columns before their migration)
 * gives the defaults, so ingest never fails on it and files as it did before.
 */
export async function loadSentryNoisePolicy(db: SupabaseClient, projectId: string): Promise<SentryNoisePolicy> {
  try {
    const { data, error } = await db.from('project_settings').select(NOISE_POLICY_COLUMNS).eq('project_id', projectId).maybeSingle();
    if (error) return { ...DEFAULT_SENTRY_NOISE_POLICY };
    return noisePolicyFromRow((data ?? null) as Record<string, unknown> | null);
  } catch {
    return { ...DEFAULT_SENTRY_NOISE_POLICY };
  }
}
