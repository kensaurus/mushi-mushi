import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApiClient, MUSHI_USER_TOKEN_HEADER } from './api-client';
import type { MushiReport, MushiSessionEventPayload } from './types';

/** The signed identity can hold a name and an email address: it goes only where the server reads it. */
describe('which calls carry the signed identity', () => {
  let sent: Array<[path: string, identity: string | undefined]>;
  beforeEach(() => {
    sent = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      sent.push([new URL(String(input)).pathname.replace(/^.*(?=\/v1\/)/, ''), (init?.headers as Record<string, string>)[MUSHI_USER_TOKEN_HEADER]]);
      return new Response(JSON.stringify({ ok: true, data: {} }), { status: 200 });
    });
  });
  afterEach(() => void vi.restoreAllMocks());

  const client = () => createApiClient({ projectId: 'p1', apiKey: 'k', maxRetries: 0, getUserId: () => 'anna', getUserToken: () => 'signed' });
  const visit = (kind: MushiSessionEventPayload['kind']) => ({ kind, session_id: 's1' }) as MushiSessionEventPayload;

  it.each([
    ['a report', '/v1/reports', (c: ReturnType<typeof client>) => c.submitReport({ id: 'r1', metadata: { user: { id: 'anna' } } } as unknown as MushiReport)],
    ['their own reports', '/v1/reporter/reports', (c: ReturnType<typeof client>) => c.listReporterReports('mushi_token')],
    ['their points', '/v1/sdk/me/points', (c: ReturnType<typeof client>) => c.getMyPoints('anna')],
    ['the start of a visit', '/v1/sdk/session', (c: ReturnType<typeof client>) => c.postSessionEvent(visit('session_start'))],
    ['a page of a visit', '/v1/sdk/session', (c: ReturnType<typeof client>) => c.postSessionEvent(visit('page_view'))],
  ])('%s: yes', async (_, path, call) => {
    await call(client());
    expect(sent).toEqual([[path, 'signed']]);
  });

  it.each([
    ['the settings', '/v1/sdk/config', (c: ReturnType<typeof client>) => c.getSdkConfig()],
    ['product events', '/v1/sdk/events', (c: ReturnType<typeof client>) => c.postProductEvents({ events: [] } as never)],
    ['a found page', '/v1/sdk/discovery', (c: ReturnType<typeof client>) => c.postDiscoveryEvent({ route: '/' } as never)],
    ['the minute beat of a visit', '/v1/sdk/session', (c: ReturnType<typeof client>) => c.postSessionEvent(visit('session_heartbeat'))],
    ['the end of a visit', '/v1/sdk/session', (c: ReturnType<typeof client>) => c.postSessionEvent(visit('session_end'))],
  ])('%s: no', async (_, path, call) => {
    await call(client());
    expect(sent).toEqual([[path, undefined]]);
  });
});
