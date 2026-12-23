/**
 * FILE: packages/server/supabase/functions/_shared/known-models.ts
 * PURPOSE: The model ids Mushi Mushi knows today: the daily model registry (`model_registry`, filled by
 *          model-registry-sync) plus the list in `llm-cost.ts`. A model released after this code
 *          shipped is known the day the registry holds it (ADR 0039, amendment 2026-12-23); the list
 *          in the code is what is left when the registry is empty or cannot be read, as on a
 *          self-hosted server that does not run the daily job.
 *
 *          Dated snapshots and previews are left out: no price row carries them, so a call recorded
 *          under one would read as unpriced.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';
import { KNOWN_MODEL_IDS } from './llm-cost.ts';
import { parseModelLine } from './model-line.ts';
import { createTtlCache } from './ttl-cache.ts';

const cache = createTtlCache<ReadonlySet<string>>(10 * 60_000, 1);

/** Never throws: without the registry this is the list in the code. */
export async function loadKnownModelIds(
  db: SupabaseClient | null | undefined,
): Promise<ReadonlySet<string>> {
  const hit = cache.get('ids');
  if (hit) return hit.value;
  try {
    const { data, error } = await db!
      .from('model_registry')
      .select('model_id')
      .in('provider', ['anthropic', 'openai'])
      .limit(1000);
    if (error || !Array.isArray(data) || data.length === 0) return KNOWN_MODEL_IDS;
    const ids = new Set(KNOWN_MODEL_IDS);
    for (const { model_id } of data as Array<{ model_id: string }>) {
      const line = parseModelLine(model_id);
      if (line && !line.special) ids.add(model_id.toLowerCase());
    }
    cache.set('ids', ids);
    return ids;
  } catch {
    return KNOWN_MODEL_IDS;
  }
}
