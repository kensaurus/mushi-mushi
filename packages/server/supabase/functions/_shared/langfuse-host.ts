/**
 * FILE: packages/server/supabase/functions/_shared/langfuse-host.ts
 * PURPOSE: The deployment's own Langfuse host, one rule for every reader.
 *
 * The tracer (observability.ts) read LANGFUSE_BASE_URL, then LANGFUSE_HOST;
 * the health probe and the Integrations card read LANGFUSE_BASE_URL only. A
 * deployment that set only LANGFUSE_HOST traced to its region but probed the
 * default (EU) host with keys from another region, and read "not connected".
 * Langfuse Cloud regions: https://cloud.langfuse.com (EU),
 * https://us.cloud.langfuse.com, https://jp.cloud.langfuse.com,
 * https://hipaa.cloud.langfuse.com. Keys belong to one region.
 *
 * With no host set, traces go to the Japan region (ap-northeast-1), the
 * region the privacy page names. A deployment with keys from another region
 * sets LANGFUSE_BASE_URL; with the wrong region the keys are refused and
 * nothing is traced, so traces never land in a region nobody chose.
 *
 * Dependency-free so observability.ts can import it.
 */

/** The env vars that name the deployment's Langfuse host, first wins. */
export const LANGFUSE_HOST_ENV_VARS = ['LANGFUSE_BASE_URL', 'LANGFUSE_HOST'] as const

export const LANGFUSE_DEFAULT_HOST = 'https://jp.cloud.langfuse.com'

/** The deployment's Langfuse host (no trailing slash). */
export function platformLangfuseHost(get: (name: string) => string | undefined = (n) => Deno.env.get(n)): string {
  for (const name of LANGFUSE_HOST_ENV_VARS) {
    const v = get(name)?.trim()
    if (v) return v.replace(/\/+$/, '')
  }
  return LANGFUSE_DEFAULT_HOST
}
