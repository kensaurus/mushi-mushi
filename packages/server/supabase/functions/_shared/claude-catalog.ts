/**
 * FILE: packages/server/supabase/functions/_shared/claude-catalog.ts
 * PURPOSE: The Claude models the console's pickers list, with list prices, read from the daily model
 *          registry and the price list (ADR 0039, amendment 2026-12-23). A new release appears, priced,
 *          with no edit in the console. Without the registry the ids are the list in `llm-cost.ts`;
 *          a model the price list does not have is listed without a price, never with a guess.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';
import { resolveClaudeModel } from './claude-request.ts';
import { KNOWN_MODEL_IDS, listRatesUsd, noDearerModel } from './llm-cost.ts';
import { compareVersions, isLaterOnLine, newestPerLine, parseModelLine } from './model-line.ts';
import { createTtlCache } from './ttl-cache.ts';

export interface ClaudeCatalogModel {
  id: string;
  /** The words after "claude": `opus`, `sonnet`. */
  line: string;
  /** The newest release of its line. */
  current: boolean;
  /** USD per million tokens, or null when the price list has no row for it. */
  price: { input: number; output: number } | null;
  /** Earlier releases it can stand in for: the same line, no price higher, no smaller context. */
  follows: string[];
}

const cache = createTtlCache<ClaudeCatalogModel[]>(10 * 60_000, 1);

/** Never throws. Newest first within each line. */
export async function loadClaudeCatalog(db: SupabaseClient): Promise<ClaudeCatalogModel[]> {
  const hit = cache.get('claude');
  if (hit) return hit.value;
  const context = await registryContext(db);
  const ids = [...(context.size > 0 ? context.keys() : KNOWN_MODEL_IDS)].filter((id) => {
    const line = parseModelLine(id);
    // A retired id runs the job's default (resolveClaudeModel), so it is not a choice.
    return line?.line.startsWith('claude-') && !line.special && resolveClaudeModel(id, '') !== '';
  });
  const current = new Set(newestPerLine(ids));
  const rates = new Map(
    await Promise.all(ids.map(async (id) => [id, await listRatesUsd(id)] as const)),
  );
  const models = await Promise.all(
    ids.map(async (id): Promise<ClaudeCatalogModel> => {
      const follows: string[] = [];
      for (const prev of ids) {
        // Without a price for both there is nothing to compare, and a price list that hangs is not asked again.
        if (!isLaterOnLine(id, prev) || !rates.get(id) || !rates.get(prev)) continue;
        const smaller = (context.get(id) ?? Infinity) < (context.get(prev) ?? 0);
        if (!smaller && (await noDearerModel(id, prev))) follows.push(prev);
      }
      const line = parseModelLine(id)!.line.slice('claude-'.length);
      return { id, line, current: current.has(id), price: rates.get(id) ?? null, follows };
    }),
  );
  models.sort(
    (a, b) =>
      a.line.localeCompare(b.line) ||
      compareVersions(parseModelLine(b.id)!.version, parseModelLine(a.id)!.version),
  );
  // A price list that could not be read is asked again on the next request.
  if (context.size > 0 && models.some((m) => m.price)) cache.set('claude', models);
  return models;
}

/** The registry's Claude ids with their context sizes; empty when it cannot be read. */
async function registryContext(db: SupabaseClient): Promise<Map<string, number | undefined>> {
  try {
    const { data } = await db
      .from('model_registry')
      .select('model_id, context_tokens')
      .eq('provider', 'anthropic')
      .limit(200);
    const rows = Array.isArray(data)
      ? (data as Array<{ model_id: string; context_tokens: number | null }>)
      : [];
    return new Map(rows.map((r) => [r.model_id.toLowerCase(), r.context_tokens ?? undefined]));
  } catch {
    return new Map();
  }
}
