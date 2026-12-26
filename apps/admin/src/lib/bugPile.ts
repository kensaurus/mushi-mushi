/**
 * FILE: apps/admin/src/lib/bugPile.ts
 * PURPOSE: How many marks stand for how many bugs in a drawn pile. One mark is one bug while every pile of
 *          the picture has room for that. When one has not, a mark stands for the next round number, the same
 *          number in the whole picture, and the picture says so. A group that has a bug always has a mark.
 */

const UNITS = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10_000] as const

const marks = (groups: readonly number[], unit: number) => groups.reduce((n, g) => n + Math.ceil(g / unit), 0)

/** Bugs per mark. `piles`: the groups lying in each pile, and how many marks the pile has room for. */
export function bugsPerMark(piles: ReadonlyArray<{ groups: readonly number[]; room: number }>): number {
  return UNITS.find((unit) => piles.every((p) => marks(p.groups, unit) <= p.room)) ?? UNITS[UNITS.length - 1]!
}

/** "One mark is up to 5 bugs.", or null while one mark is one bug and nothing has to be said. */
export function markRule(unit: number): string | null {
  return unit === 1 ? null : `One mark is up to ${unit.toLocaleString('en-US')} bugs.`
}
