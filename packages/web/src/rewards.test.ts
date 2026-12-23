import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createApiClient } from '@mushi-mushi/core';
import { enqueue, flush, getTier, initRewards, teardown, type RewardsContext } from './rewards';
import { keepAnswer } from './rewards-answer';

/** They said yes to the question. */
const YES = { yes: true, proof: { textVersion: 't1', how: 'question' as const } };

describe('rewards flush — 4xx backoff', () => {
  const ctx: RewardsContext = {
    client: {
      submitActivity: vi.fn(),
      getMyTier: vi.fn(),
    } as unknown as RewardsContext['client'],
    config: {
      enabled: true,
      trackActivity: true,
      // explicit + pre-granted consent avoids the auto-init submitActivity ping
      consentMode: 'explicit',
      flushIntervalMs: 30_000,
    },
    projectId: 'proj_test',
    userId: 'user_test',
  };

  beforeEach(() => {
    teardown();
    vi.clearAllMocks();
    keepAnswer('proj_test', null, YES);
    initRewards(ctx);
    enqueue({ action: 'screen_view', metadata: { route: '/home' } });
  });

  it('drops the batch and backs off after HTTP_422 (no re-queue storm)', async () => {
    vi.mocked(ctx.client.submitActivity).mockResolvedValueOnce({
      ok: false,
      error: { code: 'HTTP_422', message: 'validation failed' },
    });

    await flush(ctx);
    expect(ctx.client.submitActivity).toHaveBeenCalledTimes(1);

    enqueue({ action: 'screen_view', metadata: { route: '/practice' } });
    await flush(ctx);
    // Still backed off — second flush should not hit the API.
    expect(ctx.client.submitActivity).toHaveBeenCalledTimes(1);
  });

  it('re-queues on transient 5xx failures', async () => {
    vi.mocked(ctx.client.submitActivity)
      .mockResolvedValueOnce({ ok: false, error: { code: 'HTTP_500', message: 'server error' } })
      .mockResolvedValueOnce({ ok: true, data: { accepted: 1, total: 1 } });

    await flush(ctx);
    await flush(ctx);
    expect(ctx.client.submitActivity).toHaveBeenCalledTimes(2);
  });
});

describe('rewards pushState — idempotent install', () => {
  const ctx: RewardsContext = {
    client: {
      submitActivity: vi.fn(),
      getMyTier: vi.fn(),
    } as unknown as RewardsContext['client'],
    config: {
      enabled: true,
      trackActivity: true,
      consentMode: 'explicit',
      flushIntervalMs: 30_000,
    },
    projectId: 'proj_pushstate',
    userId: 'user_pushstate',
  };

  beforeEach(() => {
    teardown();
    vi.clearAllMocks();
    keepAnswer('proj_pushstate', null, YES);
  });

  afterEach(() => {
    teardown();
  });

  it('survives teardown → re-init and 100× pushState without stack overflow', () => {
    initRewards(ctx);
    expect(() => {
      for (let i = 0; i < 100; i++) {
        history.pushState({}, '', `/route-${i}`);
      }
    }).not.toThrow();

    teardown();
    initRewards(ctx);
    expect(() => {
      for (let i = 0; i < 100; i++) {
        history.pushState({}, '', `/reinit-${i}`);
      }
    }).not.toThrow();
  });

  it('double initRewards does not double-wrap pushState', () => {
    initRewards(ctx);
    const wrappedOnce = history.pushState;
    initRewards(ctx);
    expect(history.pushState).toBe(wrappedOnce);
    expect(() => history.pushState({}, '', '/double-init')).not.toThrow();
  });

  it('double initRewards attaches one click listener (one element_selected per click)', async () => {
    vi.mocked(ctx.client.submitActivity).mockResolvedValue({ ok: true, data: { accepted: 1, total: 1 } });
    initRewards(ctx);
    initRewards(ctx);
    const button = document.createElement('button');
    button.dataset.testid = 'save';
    document.body.appendChild(button);
    try {
      button.click();
      await flush(ctx);
      const batch = vi.mocked(ctx.client.submitActivity).mock.calls.flatMap((c) => c[1] ?? []);
      expect(batch.filter((e) => e.action === 'element_selected')).toHaveLength(1);
    } finally {
      button.remove();
    }
  });

  it('a setup throw leaves nothing half-installed, so the next init attaches the click listener', async () => {
    vi.mocked(ctx.client.submitActivity).mockResolvedValue({ ok: true, data: { accepted: 1, total: 1 } });
    const observe = vi.spyOn(MutationObserver.prototype, 'observe').mockImplementationOnce(() => {
      throw new TypeError("Failed to execute 'observe': parameter 1 is not of type 'Node'.");
    });
    expect(() => initRewards(ctx)).toThrow(TypeError);
    observe.mockRestore();

    initRewards(ctx);
    const button = document.createElement('button');
    button.dataset.testid = 'retry';
    document.body.appendChild(button);
    try {
      button.click();
      await flush(ctx);
      const batch = vi.mocked(ctx.client.submitActivity).mock.calls.flatMap((c) => c[1] ?? []);
      expect(batch.filter((e) => e.action === 'element_selected')).toHaveLength(1);
    } finally {
      button.remove();
    }
  });

  it('re-init after stale hub wrapper left on history does not stack-overflow', () => {
    initRewards(ctx);
    const hubWrapper = history.pushState;
    expect(hubWrapper).not.toBe(History.prototype.pushState);

    teardown();
    history.pushState = hubWrapper;

    expect(() => initRewards(ctx)).not.toThrow();
    expect(() => {
      for (let i = 0; i < 50; i++) {
        history.pushState({}, '', `/partial-state-${i}`);
      }
    }).not.toThrow();
  });

  it('replaceState does not emit screen_view_unique_per_day (pre-hub behavior)', async () => {
    initRewards(ctx);
    vi.mocked(ctx.client.submitActivity).mockResolvedValue({
      ok: true,
      data: { accepted: 1, total: 1 },
    });

    history.pushState({}, '', '/via-push');
    history.replaceState({}, '', '/via-replace');

    await flush(ctx);

    expect(ctx.client.submitActivity).toHaveBeenCalledTimes(1);
    const batch = vi.mocked(ctx.client.submitActivity).mock.calls[0]?.[1] ?? [];
    const routes = batch
      .filter((e) => e.action === 'screen_view_unique_per_day')
      .map((e) => e.metadata?.route);
    expect(routes).toEqual(['/via-push']);
  });
});

describe('rewards tier cache — per user', () => {
  function ctxFor(userId: string, getMyTier: ReturnType<typeof vi.fn>): RewardsContext {
    return {
      client: { submitActivity: vi.fn(), getMyTier } as unknown as RewardsContext['client'],
      config: { enabled: true, consentMode: 'explicit' },
      projectId: 'proj_tier',
      userId,
    };
  }

  beforeEach(() => {
    teardown();
    keepAnswer('proj_tier', null, YES);
  });

  it("never answers one user's tier for another user who signs in on the same page", async () => {
    const getMyTier = vi.fn(async (userId: string) => ({ ok: true, data: { tier: { slug: `tier-of-${userId}` } } }));
    initRewards(ctxFor('alice', getMyTier));
    const alice = await getTier('alice');
    expect((alice as { tier: { slug: string } }).tier.slug).toBe('tier-of-alice');

    // Same tab, inside the 5 min TTL: alice signs out, bob signs in.
    initRewards(ctxFor('bob', getMyTier));
    const bob = await getTier('bob');
    expect((bob as { tier: { slug: string } }).tier.slug).toBe('tier-of-bob');
    expect(getMyTier).toHaveBeenCalledWith('bob');
  })
})

describe('the tier badge', () => {
  const row = (display_name: string | undefined) => ({ id: 't', slug: 's', display_name, points_threshold: 5, perks: {} });
  const show = async (display_name: string | undefined) => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify({ ok: true, data: row(display_name) }), { status: 200 }));
    const attach = vi.spyOn(Element.prototype, 'attachShadow');
    keepAnswer('p', null, YES);
    initRewards({ client: createApiClient({ projectId: 'p', apiKey: 'k' }), config: { enabled: true, showInWidget: true }, projectId: 'p', userId: 'u' });
    // The badge is loaded on demand.
    if (display_name) await vi.waitFor(() => expect(document.getElementById('mushi-tier-badge')).not.toBeNull());
    else await new Promise((r) => setTimeout(r, 100));
    return attach.mock.results.at(-1)?.value as ShadowRoot | undefined;
  };
  afterEach(() => {
    teardown();
    vi.restoreAllMocks();
  });

  it('shows the name the server sends', async () => {
    expect((await show('Champion'))!.querySelector('.badge')!.textContent!.trim()).toBe('Champion');
  });

  it('shows markup in a name as plain text', async () => {
    const root = (await show('<img src=x onerror=alert(1)>'))!;
    expect(root.querySelector('img')).toBeNull();
    expect(root.querySelector('.badge')!.textContent).toContain('<img src=x');
  });

  it('shows nothing without a name', async () => {
    await show(undefined);
    expect(document.getElementById('mushi-tier-badge')).toBeNull();
  });
});
