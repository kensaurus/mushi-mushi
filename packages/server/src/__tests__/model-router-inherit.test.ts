/**
 * ADR 0140 with ADR 0039's amendment of 2026-12-23: a model Cursor starts to list is a router
 * candidate the same day, on the evidence of the release it follows. `claude-opus-5-7` and
 * `gpt-6.9-terra` are invented; no file names them.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createFakeDb } from './__stubs__/fake-query-recorder.ts';
import { fixturePriceSource } from './fixtures/price-book.ts';
import type { CursorModelInfo } from '../../supabase/functions/_shared/cursor-cloud.ts';
import type { PriceBookRow } from '../../supabase/functions/_shared/kensaurus-spine/price.ts';

const keys = vi.hoisted(() => ({
  resolveLlmKeys: vi.fn(async () => [{ keyId: 'k1', key: 'crsr_k1', source: 'byok', hint: 'x' }]),
}));
vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const l: Record<string, unknown> = {};
  for (const k of ['debug', 'info', 'warn', 'error']) l[k] = () => {};
  l.child = () => l;
  return { log: l };
});
vi.mock('../../supabase/functions/_shared/byok.ts', () => keys);
vi.mock('../../supabase/functions/_shared/rollout.ts', () => ({
  releaseFlagOn: vi.fn(async () => true),
}));

const { benchmarkSkill, chooseModel, costIn, inheritPriors, INHERITED_TRIAL_OUTCOMES } =
  await import('../../supabase/functions/_shared/model-router.ts');
type Prior = import('../../supabase/functions/_shared/model-router.ts').RouterPriorRow;
type Input = import('../../supabase/functions/_shared/model-router.ts').RouterInput;
const { pickRoleModel, withInheritedPriors, recordRouterDecision } =
  await import('../../supabase/functions/_shared/model-router-db.ts');
const { noDearerModel, setLlmPriceSource } =
  await import('../../supabase/functions/_shared/llm-cost.ts');

afterEach(() => setLlmPriceSource(null));

const NOW = new Date('2026-12-23T12:00:00Z');
const model = (id: string, params: Record<string, string>): CursorModelInfo => ({
  id,
  parameters: Object.entries(params).map(([pid, value]) => ({ id: pid, values: [{ value }] })),
  variants: [
    { params: Object.entries(params).map(([pid, value]) => ({ id: pid, value })), isDefault: true },
  ],
});
const OPUS_5_5 = model('claude-opus-5-5', { context: '1m', effort: 'medium', fast: 'false' });
const OPUS_5_7 = model('claude-opus-5-7', { context: '1m', reasoning_effort: 'high' });
const TERRA = model('gpt-6.1-terra', { reasoning: 'high' });
const TERRA_NEXT = model('gpt-6.9-terra', { reasoning: 'high' });
const CATALOG = [OPUS_5_5, OPUS_5_7, TERRA, TERRA_NEXT];

const row = (
  roles: Prior['roles'],
  model_id: string | null,
  metric: string,
  value: number,
  weight: number | null = 5,
): Prior => ({
  roles,
  model_id,
  metric,
  value,
  weight,
  params: null,
  source: 'test',
  source_url: null,
  observed_on: '2026-12-15',
});
const PRIORS: Prior[] = [
  { ...row(['plan', 'write'], 'claude-opus-5-5', 'cursorbench', 58.1), params: 'effort=medium' },
  row(['plan', 'write'], 'gpt-6.1-terra', 'cursorbench', 54.6),
  row(['review'], 'claude-opus-5-5', 'review_recall', 30, 2),
  row(['review'], 'claude-opus-5-5', 'review_precision', 80, 2),
  row(['review'], 'claude-opus-5-5', 'usd_per_run', 0.72, null),
  row(['write'], null, 'tokens_in', 1_000_000, null),
  row(['write'], null, 'tokens_out', 10_000, null),
  row(['review'], null, 'tokens_in', 400_000, null),
  row(['review'], null, 'tokens_out', 6_000, null),
];
const price = (provider: string, id: string, input: number, output: number): PriceBookRow => ({
  provider,
  model: id,
  unit_kind: 'tokens',
  source: 'pricing_page',
  effective_from: '2026-01-01T00:00:00Z',
  input_per_mtok_micro: input,
  output_per_mtok_micro: output,
  cached_input_per_mtok_micro: 200_000,
  cache_write_5m_per_mtok_micro: provider === 'anthropic' ? 5_000_000 : null,
});
const NEW_PRICES = [
  price('anthropic', 'claude-opus-5-7', 4_000_000, 20_000_000),
  price('openai', 'gpt-6.1-terra', 2_000_000, 10_000_000),
  price('openai', 'gpt-6.9-terra', 2_000_000, 10_000_000),
];
const yes = async () => true;

describe('inheritPriors', () => {
  it("copies the nearest earlier release's evidence, per role, at the lowest weight, and says from whom", async () => {
    const got = (await inheritPriors(PRIORS, CATALOG, yes)).filter(
      (p) => p.model_id === 'claude-opus-5-7',
    );
    expect(got.map((p) => [p.roles.join(), p.metric, p.value]).sort()).toEqual([
      ['plan', 'cursorbench', 58.1],
      ['review', 'review_precision', 80],
      ['review', 'review_recall', 30],
      ['review', 'usd_per_run', 0.72],
      ['write', 'cursorbench', 58.1],
    ]);
    for (const p of got)
      expect(p).toMatchObject({ params: null, inherited_from: 'claude-opus-5-5' });
    expect(got.filter((p) => p.metric !== 'usd_per_run').every((p) => p.weight === 1)).toBe(true);
  });

  it('a copy weighs the least even where the row it came from states no weight', async () => {
    const unweighted = PRIORS.map((p) => ({ ...p, weight: null }));
    const got = await inheritPriors(unweighted, CATALOG, yes);
    for (const role of ['write', 'review'] as const) {
      const skill = benchmarkSkill(role, got);
      expect(skill.get('claude-opus-5-7')!.weight, role).toBe(1);
      expect(skill.get('claude-opus-5-5')!.weight, role).toBe(5);
    }
  });

  it('leaves a model with its own evidence for a role alone', async () => {
    const own = [...PRIORS, row(['plan', 'write'], 'claude-opus-5-7', 'cursorbench', 61)];
    const got = (await inheritPriors(own, CATALOG, yes)).filter(
      (p) => p.model_id === 'claude-opus-5-7' && p.inherited_from,
    );
    expect(new Set(got.flatMap((p) => p.roles))).toEqual(new Set(['review']));
  });

  it.each([
    'claude-sonnet-5-7',
    'claude-opus-5-7-preview',
    'claude-opus-5-7-20270101',
    'claude-opus-5-7-fast',
    'claude-opus-5',
    'gpt-6.9-terra-healthcare',
  ])('%s inherits nothing', async (id) => {
    expect(await inheritPriors(PRIORS, [OPUS_5_5, TERRA, model(id, {})], yes)).toEqual(PRIORS);
  });

  it('asks the price list once per pair of models, for all roles, and all pairs at once', async () => {
    const asked: string[] = [];
    let open = 0;
    let most = 0;
    await inheritPriors(PRIORS, CATALOG, async (next, prev) => {
      asked.push(`${next}>${prev}`);
      most = Math.max(most, ++open);
      await new Promise((r) => setTimeout(r, 1));
      open--;
      return true;
    });
    expect(asked.sort()).toEqual([
      'claude-opus-5-7>claude-opus-5-5',
      'gpt-6.9-terra>gpt-6.1-terra',
    ]);
    expect(most).toBe(2);
  });

  it('refuses a dearer model and one with a smaller context', async () => {
    expect(await inheritPriors(PRIORS, CATALOG, async () => false)).toEqual(PRIORS);
    expect(
      await inheritPriors(PRIORS, [OPUS_5_5, model('claude-opus-5-7', { context: '300k' })], yes),
    ).toEqual(PRIORS);
  });
});

describe('noDearerModel', () => {
  it('compares every published rate, at every prompt size either model has a price for', async () => {
    const haiku = price('anthropic', 'claude-haiku-5-7', 100_000, 500_000);
    const cheap = {
      ...haiku,
      cached_input_per_mtok_micro: 10_000,
      cache_write_5m_per_mtok_micro: 125_000,
    };
    const long = (input: number) => [
      {
        when: { prompt_tokens_gt: 100_000 },
        input_per_mtok_micro: input,
        output_per_mtok_micro: 2_500_000,
        cached_input_per_mtok_micro: 50_000,
        cache_write_5m_per_mtok_micro: 625_000,
      },
    ];
    setLlmPriceSource(
      fixturePriceSource(
        [],
        [
          ...NEW_PRICES,
          { ...cheap, tiers: long(500_000) },
          { ...cheap, model: 'claude-haiku-5-8', tiers: long(600_000) },
          price('anthropic', 'claude-opus-5-8', 4_000_000, 21_000_000),
        ],
      ),
    );
    expect(await noDearerModel('claude-opus-5-7', 'claude-opus-5-5')).toBe(true);
    expect(await noDearerModel('claude-opus-5-8', 'claude-opus-5-5')).toBe(false);
    expect(await noDearerModel('claude-haiku-5-7', 'claude-haiku-5-5')).toBe(true);
    expect(await noDearerModel('claude-haiku-5-8', 'claude-haiku-5-5')).toBe(false);
  });

  it('an unpriced model, or a price list that cannot be read, is never "no dearer"', async () => {
    setLlmPriceSource(fixturePriceSource());
    expect(await noDearerModel('claude-opus-5-7', 'claude-opus-5-5')).toBe(false);
    setLlmPriceSource({ book: () => Promise.reject(new Error('down')) });
    expect(await noDearerModel('claude-opus-5-7', 'claude-opus-5-5')).toBe(false);
  });
});

describe('an inherited candidate in the pick', () => {
  const accounts = [{ keyId: 'k1', usage: null, caps: { first: 97, other: 98 } }];
  const usd = (v: Record<string, number>): Input['costs'] =>
    new Map(Object.entries(v).map(([k, n]) => [k, { usd: n, measured: null }]));
  const base = async (over: Partial<Input> = {}): Promise<Input> => ({
    role: 'write',
    catalog: CATALOG,
    priors: await inheritPriors(PRIORS, [OPUS_5_5, OPUS_5_7], yes),
    outcomes: [],
    costs: usd({ 'claude-opus-5-5': 4, 'claude-opus-5-7': 4 }),
    k: { first: null, other: null },
    accounts,
    now: NOW,
    seed: 1,
    ...over,
  });
  const WINNING = [
    { role: 'write' as const, model_id: 'claude-opus-5-5', successes: 60, failures: 20 },
  ];

  it('is tried although its predecessor has a winning record at the same price', async () => {
    let tried = 0;
    for (let seed = 1; seed <= 200; seed++) {
      const p = chooseModel(
        await base({
          priors: (await inheritPriors(PRIORS, [OPUS_5_5, OPUS_5_7], yes)).filter(
            (r) => r.model_id !== 'gpt-6.1-terra',
          ),
          outcomes: WINNING,
          seed,
        }),
      );
      if (p.ok && p.modelId === 'claude-opus-5-7') tried++;
    }
    expect(tried).toBeGreaterThan(5);
    expect(tried).toBeLessThan(150);
  });

  it('is tried although the release before it, itself inherited, has won since', async () => {
    const line = [
      OPUS_5_5,
      model('claude-opus-5-6', { context: '1m', reasoning_effort: 'high' }),
      OPUS_5_7,
    ];
    const priors = await inheritPriors(PRIORS, line, yes);
    const outcomes = [
      { role: 'write' as const, model_id: 'claude-opus-5-6', successes: 60, failures: 20 },
    ];
    const costs = usd({ 'claude-opus-5-5': 4, 'claude-opus-5-6': 4, 'claude-opus-5-7': 4 });
    const p = chooseModel(await base({ catalog: line, priors, outcomes, costs, draw: 'mean' }));
    expect(p.candidates.find((c) => c.modelId === 'claude-opus-5-7')!.excluded).toBeUndefined();
    let tried = 0;
    for (let seed = 1; seed <= 100; seed++) {
      const pick = chooseModel(await base({ catalog: line, priors, outcomes, costs, seed }));
      if (pick.ok && pick.modelId === 'claude-opus-5-7') tried++;
    }
    expect(tried).toBeGreaterThan(5);
  });

  it("runs with its own parameters, not the ones its predecessor's evidence names", async () => {
    const p = chooseModel(await base({ draw: 'mean' }));
    const c = p.candidates.find((x) => x.modelId === 'claude-opus-5-7')!;
    expect(c.spec).toBe('claude-opus-5-7?context=1m&reasoning_effort=high');
    expect(c.inheritedFrom).toBe('claude-opus-5-5');
    expect(
      p.candidates.find((x) => x.modelId === 'claude-opus-5-5')!.inheritedFrom,
    ).toBeUndefined();
  });

  it('keeps its place against the release before it for a fixed number of outcomes, then no longer', async () => {
    const priors = (await inheritPriors(PRIORS, [OPUS_5_5, OPUS_5_7], yes)).filter(
      (r) => r.model_id !== 'gpt-6.1-terra',
    );
    const excluded = async (successes: number, failures: number) => {
      const outcomes = [
        ...WINNING,
        { role: 'write' as const, model_id: 'claude-opus-5-7', successes, failures },
      ];
      const pick = chooseModel(await base({ priors, outcomes, draw: 'mean' }));
      return pick.candidates.find((c) => c.modelId === 'claude-opus-5-7')!.excluded;
    };
    const lost = 2;
    expect(await excluded(INHERITED_TRIAL_OUTCOMES - 1 - lost, lost)).toBeUndefined();
    expect(await excluded(INHERITED_TRIAL_OUTCOMES - lost, lost)).toMatch(/dominated/);
    // An unlucky start shuts it out no sooner, not even under the role's quality floor.
    priors.push(row(['write'], null, 'quality_floor_ratio', 0.5, null));
    for (let losses = 1; losses < INHERITED_TRIAL_OUTCOMES; losses++)
      expect(await excluded(0, losses), `${losses} lost`).toBeUndefined();
    expect(await excluded(0, INHERITED_TRIAL_OUTCOMES)).toBe('below the quality floor');
  });

  it('stops being picked when it keeps failing, within its trial', async () => {
    const priors = (await inheritPriors(PRIORS, [OPUS_5_5, OPUS_5_7], yes)).filter(
      (r) => r.model_id !== 'gpt-6.1-terra',
    );
    let failures = 0;
    let last = 0;
    for (let seed = 1; seed <= 400; seed++) {
      const outcomes = [
        ...WINNING,
        { role: 'write' as const, model_id: 'claude-opus-5-7', successes: 0, failures },
      ];
      const p = chooseModel(await base({ priors, outcomes, seed }));
      if (!p.ok || p.modelId !== 'claude-opus-5-7') continue;
      failures++;
      last = seed;
    }
    expect(failures).toBeGreaterThan(0);
    expect(failures).toBeLessThanOrEqual(INHERITED_TRIAL_OUTCOMES);
    expect(last).toBeLessThan(200);
  });

  it('a cost per run copied from the release before it says so, until the figure is only its own', () => {
    const c = { usd: 0.72, usdFrom: 'claude-opus-5-5', measured: null };
    expect(costIn(c, 'usd', null)).toEqual({
      value: 0.72,
      unit: 'usd',
      source: 'list_price',
      inheritedFrom: 'claude-opus-5-5',
    });
    const runs = { pct: 0.1, runs: 3 };
    expect(costIn({ ...c, measured: runs }, 'pct', 0.1)).toMatchObject({
      source: 'blend',
      inheritedFrom: 'claude-opus-5-5',
    });
    expect(costIn({ ...c, measured: runs }, 'pct', null)).toEqual({
      value: 0.1,
      unit: 'pct',
      source: 'measured',
    });
  });

  it('never pushes its predecessor out by being cheaper before it has a result of its own', async () => {
    const cheaper = usd({ 'claude-opus-5-5': 4, 'claude-opus-5-7': 3 });
    const find = async (outcomes: Input['outcomes'], id: string, prices = cheaper) =>
      chooseModel(await base({ costs: prices, outcomes, draw: 'mean' })).candidates.find(
        (c) => c.modelId === id,
      )!.excluded;
    expect(await find([], 'claude-opus-5-5')).toBeUndefined();
    // With results of its own the ordinary rule holds, both ways.
    const same = usd({ 'claude-opus-5-5': 4, 'claude-opus-5-7': 4 });
    expect(
      await find(
        [{ role: 'write', model_id: 'claude-opus-5-7', successes: 9, failures: 1 }],
        'claude-opus-5-5',
      ),
    ).toMatch(/dominated/);
    expect(
      await find(
        [{ role: 'write', model_id: 'claude-opus-5-7', successes: 1, failures: 9 }],
        'claude-opus-5-7',
        same,
      ),
    ).toMatch(/dominated/);
  });

  it("keeps the reviewer in another family than the writer's", async () => {
    const p = chooseModel(
      await base({
        role: 'review',
        writerModel: 'claude-opus-5-5',
        costs: usd({ 'claude-opus-5-5': 0.72, 'claude-opus-5-7': 0.72 }),
      }),
    );
    expect(p.ok).toBe(false);
    expect(p.candidates.find((c) => c.modelId === 'claude-opus-5-7')!.excluded).toBe(
      'same family as the writer (claude)',
    );
  });
});

describe('from the database to the stored decision', () => {
  const db = () =>
    createFakeDb((q) => {
      if (q.table === 'byok_keys')
        return {
          data: [
            {
              id: 'k1',
              status: 'active',
              spend_down_enabled: true,
              exhausted_until: null,
              usage_reading: null,
              usage_cap_first: null,
              usage_cap_other: null,
            },
          ],
        };
      if (q.table === 'model_router_catalog')
        return {
          data: CATALOG.map((info) => ({ model_id: info.id, info, fetched_at: NOW.toISOString() })),
        };
      if (q.table === 'model_router_priors') return { data: PRIORS };
      if (q.table === 'model_router_outcomes') return { data: [] };
      if (q.table === 'model_router_decisions')
        return { data: q.op === 'insert' ? { id: 'd1' } : [] };
      return { data: null };
    });

  it('both new models are candidates, priced like the models they follow, and `why` says where the evidence is from', async () => {
    setLlmPriceSource(fixturePriceSource([], NEW_PRICES));
    const { db: d, queries } = db();
    const found = new Set<string>();
    for (let i = 0; i < 60 && found.size < 2; i++) {
      const pick = await pickRoleModel(d, {
        projectId: 'p1',
        role: 'write',
        attemptId: `a${i}`,
        now: NOW,
      });
      expect(pick.ok).toBe(true);
      if (!pick.ok || pick.source !== 'optimiser' || !pick.inheritedFrom) continue;
      found.add(pick.modelId);
      expect(pick.why).toBe(`evidence inherited from ${pick.inheritedFrom}`);
      await recordRouterDecision(d, { projectId: 'p1', attemptId: null, pick });
    }
    expect(found).toEqual(new Set(['claude-opus-5-7', 'gpt-6.9-terra']));
    const stored = queries.filter((q) => q.table === 'model_router_decisions' && q.op === 'insert');
    expect(JSON.stringify(stored[0])).toContain('evidence inherited from');
  });

  it("a review's published cost per run is inherited too, so an equal price is not read as a dearer one", async () => {
    setLlmPriceSource(fixturePriceSource([], NEW_PRICES));
    const pick = await pickRoleModel(db().db, {
      projectId: 'p1',
      role: 'review',
      attemptId: 'a1',
      writerModel: 'gpt-6.1-terra',
      now: NOW,
    });
    const costOf = (id: string) =>
      pick.ok && pick.source === 'optimiser'
        ? pick.candidates.find((c) => c.modelId === id)?.cost.value
        : null;
    expect(costOf('claude-opus-5-7')).toBe(0.72);
    expect(costOf('claude-opus-5-5')).toBe(0.72);
    // The copied figure is marked where it is stored, for every model weighed.
    const { db: d, queries } = db();
    await recordRouterDecision(d, { projectId: 'p1', attemptId: null, pick });
    const stored = queries.find((q) => q.table === 'model_router_decisions' && q.op === 'insert');
    expect(JSON.stringify(stored).match(/"cost_inherited_from":"[^"]+"/g)).toEqual([
      '"cost_inherited_from":"claude-opus-5-5"',
    ]);
  });

  it('no price, no inheritance', async () => {
    setLlmPriceSource(fixturePriceSource());
    expect(await withInheritedPriors(PRIORS, CATALOG)).toEqual(PRIORS);
  });
});
