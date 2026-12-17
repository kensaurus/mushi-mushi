/** The replay buffer holds the last 30 seconds of the screen: it starts again for the next person. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const made = vi.hoisted(() => [] as Array<{ start: () => void; destroy: ReturnType<typeof vi.fn> }>);
vi.mock('./capture/replay', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createReplayCapture: vi.fn(async () => {
    const cap = { start: vi.fn(), stop: vi.fn(), flush: () => [], destroy: vi.fn() };
    made.push(cap);
    return cap;
  }),
}));
import { Mushi } from './mushi';

beforeEach(() => {
  Object.defineProperty(window, 'matchMedia', { writable: true, configurable: true, value: vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }) });
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify({ ok: true, data: {} }), { status: 200 }));
});
afterEach(() => {
  Mushi.destroy();
  vi.restoreAllMocks();
});

it('destroys the last person\'s buffer and records into a new one', async () => {
  const sdk = Mushi.init({ projectId: '00000000-0000-0000-0000-0000000000f1', apiKey: 'mushi_test_key_abcdefghijklmnop', runtimeConfig: false, capture: { replay: 'lite' } }); // gitleaks:allow
  await vi.waitFor(() => expect(made).toHaveLength(1));
  await Promise.resolve();
  sdk.identify('person-a');
  sdk.reset();
  expect(made[0]!.destroy).toHaveBeenCalled();
  await vi.waitFor(() => expect(made).toHaveLength(2));
  expect(made[1]!.destroy).not.toHaveBeenCalled();
});
