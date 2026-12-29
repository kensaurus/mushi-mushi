/**
 * FILE: packages/server/supabase/functions/_shared/bounded-array.ts
 * PURPOSE: An array schema whose length cap is checked before any element is.
 *
 * `z.array(item).max(n)` is not enough on its own: zod 3 still validates
 * every element after the length check fails and keeps one issue per
 * failing field. 20,000 empty objects against a 3-field item gave 60,001
 * issues with `.max(500)` (measured 2026-11-26, zod 3.25.76). That is the
 * memory exhaustion in GHSA-mrhx-c7xc-m3w5, and there is no patched 3.x.
 *
 * Here a cheap `z.unknown()` array checks the length first. `.pipe()` stops
 * at that first failure, so an oversized body costs one issue. Arrays within
 * the cap get the usual per-element issues. `min` is checked in the same
 * cheap first step.
 */
import { z } from 'npm:zod@3'

export function boundedArray<T extends z.ZodTypeAny>(
  item: T,
  max: number,
  opts: { min?: number; minMessage?: string; maxMessage?: string } = {},
) {
  const all = z.array(z.unknown())
  const outer = opts.min === undefined ? all : all.min(opts.min, opts.minMessage)
  return outer.max(max, opts.maxMessage).pipe(z.array(item))
}

/**
 * A list that comes along with a report (steps, console lines). It is never a reason to refuse the
 * report: the newest `max` entries stay, one that cannot be read is left out, and a value that is no
 * list counts as not sent. At most `max` entries are looked at, and no issue is kept.
 */
export function newestOf<T extends z.ZodTypeAny>(item: T, max: number) {
  return z.unknown().transform((value): z.output<T>[] | undefined => {
    if (!Array.isArray(value)) return undefined
    return value.slice(-max).flatMap((entry) => {
      const read = item.safeParse(entry)
      return read.success ? [read.data as z.output<T>] : []
    })
  })
}

/**
 * The same for an object used as a map: `z.record(key, value)` checks every
 * key and value (one issue each) before any `.refine()` on the count runs.
 * Here the key count is checked first, on a `z.unknown()` record that cannot
 * fail per entry, and `.pipe()` stops there when it is over.
 */
export function boundedRecord<K extends z.ZodType<string, z.ZodTypeDef, string>, V extends z.ZodTypeAny>(
  key: K,
  value: V,
  maxKeys: number,
  message = `at most ${maxKeys} keys`,
) {
  return z
    .record(z.unknown())
    .refine((o) => Object.keys(o).length <= maxKeys, { message })
    .pipe(z.record(key, value))
}
