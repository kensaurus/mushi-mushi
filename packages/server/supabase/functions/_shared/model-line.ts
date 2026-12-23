/**
 * FILE: packages/server/supabase/functions/_shared/model-line.ts
 * PURPOSE: Which model follows which, read from the ids alone (ADR 0039, amendment 2026-12-23). A new
 *          release is recognised by its shape, so no file has to name it first.
 *
 *          An id is split on "-". The numbers are its version; every other word, in order, is its
 *          line. `claude-opus-5-6` is line `claude-opus`, version 5.6; `gpt-6.2-sol` is line
 *          `gpt-sol`, version 6.2; `gpt-6.3-astra-healthcare` is a line of its own. A successor has
 *          the same line and a higher version, costs no more in any price field, and can do no less.
 *          Dated snapshots, previews and fast variants never follow anything.
 *
 *          The repository that moves the shared routes to a newer model has its own copy of this rule
 *          and its own tests; a change here is a change there. Pure.
 */

export interface ModelLine {
  /** The id's words without its version: `claude-opus`, `gpt-sol`. */
  line: string;
  version: number[];
  /** A dated snapshot, a preview, a "latest" alias or a fast variant. */
  special: boolean;
}

const SPECIAL_WORD =
  /^(preview|latest|fast|alpha|beta|exp|experimental|snapshot|rc\d*|batch|free)$/;

/** The id without a `vendor/` prefix or query params, in lower case. */
function bareId(id: string): string {
  return id.trim().toLowerCase().split('?')[0]!.split('/').slice(-1)[0]!;
}

/** An id's line and version, or null when it carries no version or its numbers are not side by side. */
export function parseModelLine(id: string | null | undefined): ModelLine | null {
  const words: string[] = [];
  const version: number[] = [];
  let special = false;
  let lastNumberAt = -1;
  const tokens = bareId(id ?? '').split('-');
  for (const [i, token] of tokens.entries()) {
    if (!token) return null;
    if (!/^\d+(\.\d+)*$/.test(token)) {
      if (SPECIAL_WORD.test(token)) special = true;
      words.push(token);
      continue;
    }
    // 20251001, 0613, or the year that opens 2026-04-23: a snapshot's date, not a version.
    if (/^\d{4,}$/.test(token)) {
      special = true;
      break;
    }
    if (version.length > 0 && lastNumberAt !== i - 1) return null;
    lastNumberAt = i;
    version.push(...token.split('.').map(Number));
  }
  return version.length > 0 && words.length > 0
    ? { line: words.join('-'), version, special }
    : null;
}

/** Negative when `a` is the older version, 0 when equal (5 equals 5.0), positive when newer. */
export function compareVersions(a: readonly number[], b: readonly number[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/** True when `next` is a later release of `prev`'s line, by id alone. */
export function isLaterOnLine(next: string, prev: string): boolean {
  const n = parseModelLine(next);
  const p = parseModelLine(prev);
  return (
    !!n &&
    !!p &&
    !n.special &&
    !p.special &&
    n.line === p.line &&
    compareVersions(n.version, p.version) > 0
  );
}

/** Published rates by field; null or absent = the price list has none. */
export type PriceFields = Readonly<Record<string, number | null | undefined>>;

/** True when every rate `prev` has is known for `next` and not higher. An unknown price is never "no dearer". */
export function noDearer(
  next: PriceFields | null | undefined,
  prev: PriceFields | null | undefined,
): boolean {
  if (!next || !prev) return false;
  const known = Object.entries(prev).filter((e): e is [string, number] => typeof e[1] === 'number');
  return (
    known.length > 0 &&
    known.every(([field, rate]) => {
      const mine = next[field];
      return typeof mine === 'number' && mine <= rate;
    })
  );
}

export interface ModelFacts {
  id: string;
  prices?: PriceFields | null;
  contextTokens?: number | null;
}

/**
 * The successor rule: same line, higher version, no price higher, context no smaller where both are
 * known. An unknown context passes here and not in the shared routes' copy of this rule: this one only
 * decides what is tried on our own apps, theirs moves a route.
 */
export function isSuccessor(next: ModelFacts, prev: ModelFacts): boolean {
  if (!isLaterOnLine(next.id, prev.id) || !noDearer(next.prices, prev.prices)) return false;
  return (
    typeof next.contextTokens !== 'number' ||
    typeof prev.contextTokens !== 'number' ||
    next.contextTokens >= prev.contextTokens
  );
}

/** The newest release of each line, in the order the lines first appear. Snapshots and previews are left out. */
export function newestPerLine(ids: Iterable<string>): string[] {
  const best = new Map<string, { id: string; version: number[] }>();
  for (const id of ids) {
    const p = parseModelLine(id);
    if (!p || p.special) continue;
    const held = best.get(p.line);
    if (!held || compareVersions(p.version, held.version) > 0)
      best.set(p.line, { id, version: p.version });
  }
  return [...best.values()].map((b) => b.id);
}
