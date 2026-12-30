/**
 * A report saved on the device belongs to the person who wrote it and to the
 * app they wrote it in: it never goes out with another person's identity, and
 * never to, or away because of, another app on the same origin.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApiClient } from './api-client';
import { createOfflineQueue } from './queue';
import type { MushiReport } from './types';

const report = (id: string, projectId: string, author?: string) =>
  ({ id, projectId, category: 'bug', description: 'Saved while offline', reporterToken: 't', environment: {}, metadata: author ? { user: { id: author } } : {} }) as unknown as MushiReport;

let sent: Array<{ id: string; project: string | null; identity: string | null }>;
beforeEach(() => {
  vi.stubGlobal('indexedDB', undefined);
  localStorage.clear();
  sent = [];
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    const headers = new Headers(init.headers);
    sent.push({ id: JSON.parse(String(init.body)).id, project: headers.get('X-Mushi-Project'), identity: headers.get('X-Mushi-User-Token') });
    return new Response(JSON.stringify({ ok: true, data: { reportId: 'r' } }), { status: 200 });
  });
});
afterEach(() => vi.unstubAllGlobals());

const opts = { encryptAtRest: false, syncOnReconnect: false };
const clientFor = (projectId: string, person: string | null) =>
  createApiClient({ projectId, apiKey: 'k', getUserId: () => person, getUserToken: () => (person ? `token-of-${person}` : null) });

describe('who a saved report goes out as', () => {
  it.each([
    ['its author, signed in again', 'a', 'a', 'token-of-a'],
    ['nobody, when another person is signed in', 'a', 'b', null],
    ['nobody, after a sign-out', 'a', null, null],
    ['nobody, when a visitor wrote it and someone has signed in since', undefined, 'b', null],
  ])('%s', async (_name, author, signedIn, identity) => {
    const queue = createOfflineQueue(opts, 'p1');
    await queue.enqueue(report('r1', 'p1', author));
    await queue.flush(clientFor('p1', signedIn));
    expect(sent).toEqual([{ id: 'r1', project: 'p1', identity }]);
  });

  it('a report sent at once keeps the identity of the person signed in', async () => {
    await clientFor('p1', 'a').submitReport(report('r1', 'p1'));
    expect(sent[0].identity).toBe('token-of-a');
  });

  it.each([
    ['a visitor wrote it and someone signs in', null, 'b', null],
    ['its author signs out', 'a', null, 'token-of-a'],
    ['another person signs in', 'a', 'b', 'token-of-a'],
  ])('a second try keeps the identity of the first when %s in between', async (_name, first, then, identity) => {
    let person: string | null = first;
    const tries: Array<string | null> = [];
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      tries.push(new Headers(init.headers).get('X-Mushi-User-Token'));
      person = then;
      if (tries.length === 1) throw new TypeError('Failed to fetch');
      return new Response(JSON.stringify({ ok: true, data: { reportId: 'r' } }), { status: 200 });
    });
    const client = createApiClient({ projectId: 'p1', apiKey: 'k', getUserId: () => person, getUserToken: () => (person ? `token-of-${person}` : null) });
    await client.submitReport(report('r1', 'p1', first ?? undefined));
    expect(tries).toEqual([identity, identity]);
  });
});

describe('two apps on one origin', () => {
  it('each sends, counts and clears only its own reports', async () => {
    const one = createOfflineQueue(opts, 'p1');
    const two = createOfflineQueue(opts, 'p2');
    await one.enqueue(report('r1', 'p1'));
    await two.enqueue(report('r2', 'p2'));
    expect([await one.size(), await two.size()]).toEqual([1, 1]);
    await one.flush(clientFor('p1', null));
    expect(sent.map((s) => s.id)).toEqual(['r1']);
    await one.clear();
    expect(await two.size()).toBe(1);
    await two.flush(clientFor('p2', null));
    expect(sent.map((s) => [s.id, s.project])).toEqual([['r1', 'p1'], ['r2', 'p2']]);
  });

  it('leaves another app\'s row from an older version in place, however many there are', async () => {
    const rows = Array.from({ length: 12 }, (_, i) => ({ ...report(`old-${i}`, 'p2'), queuedAt: new Date().toISOString() }));
    localStorage.setItem('mushi_offline_queue', JSON.stringify(rows));
    const one = createOfflineQueue(opts, 'p1');
    await one.enqueue(report('mine', 'p1'));
    await one.flush(clientFor('p1', null));
    expect(sent.map((s) => s.id)).toEqual(['mine']);
    expect(await createOfflineQueue(opts, 'p2').size()).toBe(12);
  });
});
