/**
 * Every web path ends in core's last scrub (report-scrub.ts): an email, a token and a sign-in code
 * in the description, the metadata or text a host's beforeSend added never leave the page; who the
 * report is about stays as the host set it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Mushi } from './mushi';

const EMAIL = 'jake@example.com';
const JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl';
const CODE = '4f9c2a71e8';
const TEXT = `Mail ${EMAIL}, token ${JWT}, back from https://app.example/callback?code=${CODE}`;
const CONFIG = {
  projectId: '00000000-0000-0000-0000-0000000000e2',
  apiKey: 'mushi_test_key_abcdefghijklmnop', // gitleaks:allow
  runtimeConfig: false as const,
};
let sent: Array<Record<string, any>>;

beforeEach(() => {
  try { Mushi.destroy(); } catch { /* none */ }
  sent = [];
  Object.defineProperty(window, 'matchMedia', { writable: true, configurable: true, value: vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }) });
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    if (String(url).endsWith('/v1/reports')) sent.push(JSON.parse(String(init?.body)));
    return new Response(JSON.stringify({ ok: true, data: { reportId: 'r' } }), { status: 200 });
  });
});
afterEach(() => {
  try { Mushi.destroy(); } catch { /* none */ }
  vi.restoreAllMocks();
});

function expectClean(body: Record<string, any>): void {
  const { user: _user, userEmail: _userEmail, ...meta } = body.metadata ?? {};
  for (const secret of [EMAIL, JWT, CODE]) {
    expect(JSON.stringify({ ...body, metadata: meta }), secret).not.toContain(secret);
  }
}

describe('what a web report sends', () => {
  it('captureEvent: description and metadata are scrubbed; the person is kept', async () => {
    const sdk = Mushi.init(CONFIG);
    sdk.setUser({ id: 'u1', email: EMAIL });
    await sdk.captureEvent({ description: TEXT, metadata: { note: TEXT, page: { title: TEXT } } });
    const body = sent.at(-1)!;
    expectClean(body);
    expect(body.metadata.user).toMatchObject({ id: 'u1', email: EMAIL });
  });

  it("text a host's hook adds after the SDK's own scrub is scrubbed too", async () => {
    // captureEvent runs beforeSendFeedback; the hook's text arrives after the per-field scrub.
    const sdk = Mushi.init({ ...CONFIG, beforeSendFeedback: (r) => ({ ...r, metadata: { ...r.metadata, extra: TEXT }, description: `${r.description} ${TEXT}` }) });
    await sdk.captureEvent({ description: 'Checkout does nothing' });
    const body = sent.at(-1)!;
    expect(body.metadata.extra).toBeDefined();
    expect(body.description).toContain('Checkout does nothing Mail [');
    expectClean(body);
  });
});
