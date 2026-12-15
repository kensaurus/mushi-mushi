/**
 * FILE: apps/admin/src/components/graph/groupName.ts
 * PURPOSE: A bug group's name for a one-line slot (text walls round 3). Stored
 *          group titles start "Group: " (report-groups.ts, embeddings.ts) and
 *          run to 100 characters, so the map and the cluster list read as
 *          sentences. The prefix goes (the section already says "group") and
 *          the name is cut at `max` characters; callers keep the full name in a
 *          title and screen-reader copy.
 */

/** "Group: Cloud API failure…" → "Cloud API failure…", cut to `max` characters. */
export function shortGroupName(label: string, max = 44): string {
  const text = label.replace(/^Group:\s*/i, '').replace(/\s+/g, ' ').trim()
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text
}

/** A map label "Name… (2 reports)" split into its name and report count. */
export function splitReportCount(label: string): { name: string; count: number | null } {
  const m = /^(.*?)\s*\((\d+) reports?\)$/.exec(label.trim())
  return m ? { name: m[1], count: Number(m[2]) } : { name: label, count: null }
}
