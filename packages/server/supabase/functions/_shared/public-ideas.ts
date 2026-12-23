/**
 * FILE: packages/server/supabase/functions/_shared/public-ideas.ts
 * PURPOSE: What strangers may read of an app's feature requests: nothing until
 *          its owner publishes the app, and never the console page a request
 *          was written on. Used by the public roadmap and the SDK widget.
 */
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'

/** Whether the owner published this project's app, which is what opens its roadmap. */
export async function hasPublicRoadmap(
  db: SupabaseClient,
  projectId: string,
): Promise<{ published: boolean; error: { message: string; code?: string } | null }> {
  const { data, error } = await db
    .from('published_apps')
    .select('id')
    .eq('project_id', projectId)
    .eq('visibility', 'public')
    .limit(1)
  return { published: (data ?? []).length > 0, error }
}

const PAGE_LINE = '\n---\nPage: '

/** The person's own words, without the heading and page line the console wraps around them (feedbackBody.ts). */
export function publicIdeaBody(body: string | null | undefined): string {
  const stored = (body ?? '').replace(/^\[Feature Request\]\s*/, '').trimEnd()
  // Found by position: a pattern for "blank lines, then the page line" gets slow on a long run of blank lines.
  const at = stored.lastIndexOf(PAGE_LINE)
  const isLastLine = at >= 0 && !stored.includes('\n', at + PAGE_LINE.length)
  const text = (isLastLine ? stored.slice(0, at) : stored).trim()
  return text === '(no description provided)' ? '' : text
}
