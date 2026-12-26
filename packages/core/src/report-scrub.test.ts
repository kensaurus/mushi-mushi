/**
 * The last scrub before a report leaves the SDK or is stored to send later: an email, a token and a
 * sign-in code in any text field are gone; who the report is about stays as the host sent it.
 */
import { describe, expect, it } from 'vitest';
import { collectDiagnostics } from './diagnostics';
import { scrubPii } from './pii-scrubber';
import { scrubDiscovery, scrubReport } from './report-scrub';
import type { MushiReport } from './types';

const EMAIL = 'jake@example.com';
const JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl';
const CODE = '4f9c2a71e8';
const SECRETS = [EMAIL, JWT, CODE];
const TEXT = `Mail ${EMAIL}, token ${JWT}, back from https://app.example/callback?code=${CODE}&state=x`;

function report(): MushiReport {
  return {
    id: 'r1',
    projectId: 'p1',
    category: 'bug',
    description: TEXT,
    userIntent: TEXT,
    environment: { url: `https://app.example/cb?code=${CODE}`, referrer: `https://app.example/?email=${EMAIL}`, userAgent: 'ua', platform: 'web', language: 'en', viewport: { width: 1, height: 1 }, timestamp: 't', timezone: 'UTC' },
    consoleLogs: [{ level: 'error', message: TEXT, timestamp: 1, stack: TEXT }],
    networkLogs: [{ method: 'GET', url: `https://api.example/me?token=${JWT}`, status: 500, duration: 1, timestamp: 1, error: TEXT }],
    timeline: [{ ts: 1, kind: 'click', payload: { text: TEXT, nested: { deeper: [TEXT] } } }],
    breadcrumbs: [{ category: 'ui', level: 'info', message: TEXT, data: { note: TEXT }, timestamp: 1 }],
    selectedElement: { tagName: 'p', textContent: TEXT },
    metadata: { note: TEXT, page: { title: TEXT }, user: { id: 'u1', email: EMAIL }, userEmail: EMAIL, userName: 'Jake', plan: 'pro', count: 3 },
    reporterToken: 'tok',
  } as unknown as MushiReport;
}

describe('scrubReport', () => {
  it('takes the email, the token and the sign-in code out of every text field', () => {
    const out = scrubReport(report());
    const { metadata, ...rest } = out;
    // Identity keys keep their values by design (next test); everything else is scrubbed.
    const meta = { ...(metadata as Record<string, unknown>) };
    for (const key of ['user', 'userEmail', 'userName']) delete meta[key];
    for (const secret of SECRETS) {
      expect(JSON.stringify(rest), secret).not.toContain(secret);
      expect(JSON.stringify(meta), secret).not.toContain(secret);
    }
    expect(out.description).toContain('[REDACTED_EMAIL]');
    expect(out.description).toContain('code=[Scrubbed]');
    expect(out.environment.url).toBe('https://app.example/cb?code=[Scrubbed]');
  });

  it('keeps who the report is about, and values that are not text', () => {
    const out = scrubReport(report());
    expect(out.metadata).toMatchObject({ user: { id: 'u1', email: EMAIL }, userEmail: EMAIL, userName: 'Jake', plan: 'pro', count: 3 });
    expect(out.consoleLogs![0]).toMatchObject({ level: 'error', timestamp: 1 });
  });

  it('adds no field the report did not have, and changes nothing on a second pass', () => {
    const plain = { id: 'r2', projectId: 'p1', category: 'bug', description: 'The save button does nothing', environment: { url: 'https://app.example/' }, reporterToken: 't' } as unknown as MushiReport;
    expect(scrubReport(plain)).toEqual(plain);
    const once = scrubReport(report());
    expect(scrubReport(once)).toEqual(once);
  });

  it('keeps a value that is one ID, and still takes a phone number out of text around one', async () => {
    // The phone pattern matches inside the ID (`1709-7093-8471`).
    const id = '01a64ca8-1709-7093-8471-a1546dcc0001';
    const link = `https://eu.posthog.com/project/phc_AbC123/replay/${id}?t=95`;
    expect(scrubPii(`See ${id}`)).not.toContain(id);
    const host = await collectDiagnostics(() => ({ posthogReplay: link, sessions: [id] }));
    const { metadata } = scrubReport({ ...report(), metadata: { ...host, callMe: '090-1234-5678', text: `${link} or 090-1234-5678`, other: `https://evil.example/project/phc_a/replay/${id}` } } as MushiReport);
    expect(metadata).toMatchObject({ posthogReplay: link, sessions: [id], callMe: '[REDACTED_PHONE]' });
    expect(metadata!.text).not.toContain('090-1234-5678');
    expect(metadata!.other).toContain('[REDACTED_PHONE]');
  });

  it('does not change the report it was given', () => {
    const r = report();
    scrubReport(r);
    expect(r.description).toBe(TEXT);
  });
});

describe('scrubDiscovery', () => {
  it('scrubs the page title, the summary and the request paths', () => {
    const out = scrubDiscovery({ route: '/x', page_title: TEXT, dom_summary: TEXT, testids: ['a'], network_paths: [`/api/users/${EMAIL}`], query_param_keys: [], observed_at: 't' });
    for (const secret of SECRETS) expect(JSON.stringify(out), secret).not.toContain(secret);
    expect(out.testids).toEqual(['a']);
  });
});
