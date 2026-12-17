/** Text inside (or around) an area the app marked private never leaves the page with a click. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Mushi } from './mushi';

const CONFIG = {
  projectId: '00000000-0000-0000-0000-0000000000e1',
  apiKey: 'mushi_test_key_abcdefghijklmnop', // gitleaks:allow
  runtimeConfig: false as const,
  privacy: { redactSelectors: ['[data-mushi-redact]', '.salary'], blockSelectors: ['.blocked'], maskSelectors: ['.masked'] },
};
let sent: Array<Record<string, any>>;

beforeEach(() => {
  try { Mushi.destroy(); } catch { /* none */ }
  sent = [];
  document.body.innerHTML = '';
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

async function reportAfterClick(html: string, privacy: Record<string, unknown> = CONFIG.privacy) {
  const sdk = Mushi.init({ ...CONFIG, privacy });
  document.body.insertAdjacentHTML('beforeend', html);
  document.getElementById('go')!.click();
  await sdk.captureEvent({ description: 'Something went wrong on this page' });
  const body = sent.at(-1)!;
  return { body, click: body.timeline.find((e: { kind: string }) => e.kind === 'click') };
}

describe('clicks', () => {
  it.each(['data-mushi-private', 'data-private', 'data-mushi-mask', 'data-mushi-redact', 'class="salary"', 'class="blocked"', 'class="masked"'])('inside %s: the tag, never the text', async (attr) => {
    const { body, click } = await reportAfterClick(`<section ${attr}><button id="go" data-testid="open">Jane Doe owes 4,200</button></section>`);
    expect(click.payload.tag).toBe('button');
    expect(click.payload.text).toBeUndefined();
    expect(JSON.stringify(body)).not.toContain('Jane Doe');
    expect(JSON.stringify(body.breadcrumbs)).toContain('clicked open');
  });

  it('data-mushi-redact stays private when the host lists its own redact selectors', async () => {
    const { body } = await reportAfterClick('<section data-mushi-redact><button id="go">Jane Doe owes 4,200</button></section>', { redactSelectors: ['.other'] });
    expect(JSON.stringify(body)).not.toContain('Jane Doe');
  });

  it('around a private area: no text either', async () => {
    const { body } = await reportAfterClick('<div id="go" data-testid="card">Card <b data-private>Jane Doe</b></div>');
    expect(JSON.stringify(body)).not.toContain('Jane Doe');
  });

  it('elsewhere: the text, with emails taken out', async () => {
    const { body, click } = await reportAfterClick('<button id="go" data-testid="mail">Write to  jane@example.com</button>');
    expect(click.payload.text).toMatch(/^Write to \[/);
    expect(JSON.stringify(body)).not.toContain('jane@example.com');
  });
});
