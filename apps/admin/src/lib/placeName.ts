/**
 * FILE: apps/admin/src/lib/placeName.ts
 * PURPOSE: The short name of a part of the app that a report names by its file. A path is told apart by its
 *          end, and a cut path shows only its start: "src/features/admin…" three times over.
 */

/** File names that say nothing without their folder. */
const NAMELESS = /^(index|page|layout|route|loading|error)\.\w+$/i

interface PlaceName {
  short: string
  /** The folder it is in; null where the name is not a file path, or is whole already. */
  folder: string | null
}

export function placeName(name: string): PlaceName {
  const parts = name.split('/')
  // Only a file: "/settings" is a page, "Save / Cancel" is a name somebody wrote.
  if (name.startsWith('/') || parts.length < 3 || /\s|:/.test(name) || !/\.\w{1,6}$/.test(name)) return { short: name, folder: null }
  const keep = NAMELESS.test(parts[parts.length - 1]!) ? 2 : 1
  return { short: parts.slice(-keep).join('/'), folder: parts.slice(0, -keep).join('/') || null }
}
