/**
 * FILE: packages/server/supabase/functions/_shared/fix-verify-settings.ts
 * PURPOSE: The verified-merge settings of an app: defaults, bounds, columns and the patch schema.
 */

import { z } from 'npm:zod@3'
import { boundedArray } from './bounded-array.ts'

// ─────────────────────────────────────────────────────────────────────────────
// Settings (project_settings columns, Settings → General → Fixes and CI → Verified merge)
// ─────────────────────────────────────────────────────────────────────────────

export const SECOND_JUDGE_CHOICES = ['auto', 'openai', 'openrouter', 'off'] as const
export type SecondJudgeChoice = (typeof SECOND_JUDGE_CHOICES)[number]
export const AUTO_REVERT_CHOICES = ['off', 'pr'] as const
export type AutoRevertChoice = (typeof AUTO_REVERT_CHOICES)[number]

export const VERIFY_LIMITS = {
  dailyLimit: { min: 1, max: 50 },
  runsOn: { maxItems: 8, label: /^[A-Za-z0-9._-]{1,64}$/ },
  testCommand: { max: 300 },
  maxFiles: { min: 1, max: 20 },
  maxLines: { min: 10, max: 1000 },
  protectedGlobs: { maxItems: 30, maxLength: 200 },
  secondJudgeModel: { max: 200 },
} as const

export interface VerifySettings {
  verifiedAutoMerge: boolean
  verifiedAutoMergeDailyLimit: number
  verifyRunsOn: string[]
  verifyTestCommand: string | null
  verifyMaxFiles: number
  verifyMaxLines: number
  verifyProtectedGlobs: string[]
  verifySecondJudge: SecondJudgeChoice
  verifySecondJudgeModel: string | null
  autoRevert: AutoRevertChoice
}

export const VERIFY_SETTINGS_DEFAULTS: VerifySettings = {
  verifiedAutoMerge: false,
  verifiedAutoMergeDailyLimit: 5,
  verifyRunsOn: ['ubuntu-latest'],
  verifyTestCommand: null,
  verifyMaxFiles: 3,
  verifyMaxLines: 150,
  verifyProtectedGlobs: [],
  verifySecondJudge: 'auto',
  verifySecondJudgeModel: null,
  autoRevert: 'pr',
}

/** API field → project_settings column. */
export const VERIFY_SETTINGS_FIELDS: Record<keyof VerifySettings, string> = {
  verifiedAutoMerge: 'verified_auto_merge',
  verifiedAutoMergeDailyLimit: 'verified_auto_merge_daily_limit',
  verifyRunsOn: 'verify_runs_on',
  verifyTestCommand: 'verify_test_command',
  verifyMaxFiles: 'verify_max_files',
  verifyMaxLines: 'verify_max_lines',
  verifyProtectedGlobs: 'verify_protected_globs',
  verifySecondJudge: 'verify_second_judge',
  verifySecondJudgeModel: 'verify_second_judge_model',
  autoRevert: 'auto_revert',
}

export const VERIFY_SETTINGS_COLUMNS = Object.values(VERIFY_SETTINGS_FIELDS).join(', ')

function intIn(v: unknown, min: number, max: number, fallback: number): number {
  return typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max ? v : fallback
}

function stringList(v: unknown): string[] | null {
  return Array.isArray(v) && v.every((x) => typeof x === 'string') ? (v as string[]) : null
}

/** A project_settings row (or none) → settings, every field defaulted when missing or out of bounds. */
export function verifySettingsFromRow(row: Record<string, unknown> | null | undefined): VerifySettings {
  const r = row ?? {}
  const d = VERIFY_SETTINGS_DEFAULTS
  const runsOn = stringList(r.verify_runs_on)?.filter((l) => VERIFY_LIMITS.runsOn.label.test(l)) ?? []
  const globs = stringList(r.verify_protected_globs) ?? d.verifyProtectedGlobs
  const cmd = typeof r.verify_test_command === 'string' && r.verify_test_command.includes('{files}') ? r.verify_test_command : null
  const model = typeof r.verify_second_judge_model === 'string' && r.verify_second_judge_model.trim() ? r.verify_second_judge_model.trim() : null
  return {
    verifiedAutoMerge: r.verified_auto_merge === true,
    verifiedAutoMergeDailyLimit: intIn(r.verified_auto_merge_daily_limit, VERIFY_LIMITS.dailyLimit.min, VERIFY_LIMITS.dailyLimit.max, d.verifiedAutoMergeDailyLimit),
    verifyRunsOn: runsOn.length > 0 ? runsOn.slice(0, VERIFY_LIMITS.runsOn.maxItems) : [...d.verifyRunsOn],
    verifyTestCommand: cmd,
    verifyMaxFiles: intIn(r.verify_max_files, VERIFY_LIMITS.maxFiles.min, VERIFY_LIMITS.maxFiles.max, d.verifyMaxFiles),
    verifyMaxLines: intIn(r.verify_max_lines, VERIFY_LIMITS.maxLines.min, VERIFY_LIMITS.maxLines.max, d.verifyMaxLines),
    verifyProtectedGlobs: globs.slice(0, VERIFY_LIMITS.protectedGlobs.maxItems),
    verifySecondJudge: (SECOND_JUDGE_CHOICES as readonly string[]).includes(String(r.verify_second_judge))
      ? (r.verify_second_judge as SecondJudgeChoice)
      : d.verifySecondJudge,
    verifySecondJudgeModel: model,
    autoRevert: r.auto_revert === 'off' ? 'off' : 'pr',
  }
}

// Control characters (newlines included) would break the YAML line the
// command is written into; `${{` would be read as a GitHub expression.
// deno-lint-ignore no-control-regex
const CONTROL_RE = /[\u0000-\u001f\u007f]/
const testCommandSchema = z
  .string()
  .trim()
  .min(1)
  .max(VERIFY_LIMITS.testCommand.max, `verify_test_command is at most ${VERIFY_LIMITS.testCommand.max} characters`)
  .refine((s) => s.includes('{files}'), 'verify_test_command must contain {files}, where the changed test files go')
  .refine((s) => !CONTROL_RE.test(s), 'verify_test_command must be one line')
  .refine((s) => !s.includes('${{'), 'verify_test_command must not contain a GitHub expression (${{ … }})')

/**
 * PUT /v1/admin/projects/:id/verify-settings body: any subset of the
 * settings, keyed by their project_settings column (as the console sends
 * and GET returns them), each within its bounds.
 */
export const verifySettingsPatchSchema = z
  .object({
    verified_auto_merge: z.boolean(),
    verified_auto_merge_daily_limit: z.number().int().min(VERIFY_LIMITS.dailyLimit.min).max(VERIFY_LIMITS.dailyLimit.max),
    verify_runs_on: boundedArray(z.string().regex(VERIFY_LIMITS.runsOn.label, 'each runner label is 1-64 letters, digits, ".", "_" or "-"'), VERIFY_LIMITS.runsOn.maxItems, { min: 1, minMessage: 'verify_runs_on needs at least one label', maxMessage: `verify_runs_on has at most ${VERIFY_LIMITS.runsOn.maxItems} labels` }),
    verify_test_command: testCommandSchema.nullable(),
    verify_max_files: z.number().int().min(VERIFY_LIMITS.maxFiles.min).max(VERIFY_LIMITS.maxFiles.max),
    verify_max_lines: z.number().int().min(VERIFY_LIMITS.maxLines.min).max(VERIFY_LIMITS.maxLines.max),
    verify_protected_globs: boundedArray(
      z
        .string()
        .trim()
        .min(1)
        .max(VERIFY_LIMITS.protectedGlobs.maxLength)
        .refine((s) => !CONTROL_RE.test(s), 'a glob must be one line'),
      VERIFY_LIMITS.protectedGlobs.maxItems,
      { maxMessage: `verify_protected_globs has at most ${VERIFY_LIMITS.protectedGlobs.maxItems} globs` },
    ),
    verify_second_judge: z.enum(SECOND_JUDGE_CHOICES),
    verify_second_judge_model: z
      .string()
      .trim()
      .min(1)
      .max(VERIFY_LIMITS.secondJudgeModel.max)
      .regex(/^[A-Za-z0-9._:/@+-]+$/, 'verify_second_judge_model is a model id such as gpt-5.4 or openai/gpt-5.4')
      .nullable(),
    auto_revert: z.enum(AUTO_REVERT_CHOICES),
  })
  .partial()
  .strict()

export type VerifySettingsPatch = z.infer<typeof verifySettingsPatchSchema>

/** A validated patch → the project_settings columns it changes (the keys already are columns). */
export function verifySettingsPatchToRow(patch: VerifySettingsPatch): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [column, value] of Object.entries(patch)) {
    if (value !== undefined) out[column] = value
  }
  return out
}

/** Settings → the project_settings columns, as GET verify-settings returns them. */
export function verifySettingsToRow(settings: VerifySettings): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [field, column] of Object.entries(VERIFY_SETTINGS_FIELDS)) out[column] = settings[field as keyof VerifySettings]
  return out
}
