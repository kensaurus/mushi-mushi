/**
 * FILE: packages/server/src/__tests__/erase-subject-route.test.ts
 * PURPOSE: POST /v1/sdk/erase-subject flow (api/routes/erase-subject.ts):
 *          auth before any lookup, storage before rows, unknown subject = 200/0.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => ({}) }));
vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = {
    info: () => {},
    warn: () => {},
    error: () => {},
    debug: () => {},
    child: () => noop,
  };
  return { log: noop };
});
vi.mock('../../supabase/functions/_shared/end-user-identity.ts', () => ({
  loadIdentitySecret: async () => 'secret',
  verifyHs256: async () => null,
}));
vi.mock('../../supabase/functions/_shared/storage.ts', () => ({
  getStorageAdapter: async () => ({ delete: async () => {} }),
  getStorageSettings: async () => null,
}));
vi.stubGlobal('Deno', { env: { get: () => undefined, toObject: () => ({}) } });

const { eraseSubject } = await import('../../supabase/functions/api/routes/erase-subject.ts');

const PROJECT = '6e7e0c3a-a777-4f1e-a699-6515993cf3bd';
const NOW = 1_800_000_000;

function tokenFor(payload: Record<string, unknown>): string {
  const b = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
  return `${b({ alg: 'HS256' })}.${b(payload)}.sig`;
}

const eraseClaims = {
  projectId: PROJECT,
  sub: 'user-42',
  purpose: 'erase-subject',
  iat: NOW,
  exp: NOW + 60,
};

let calls: string[];
let targets: { screenshot_path: string | null }[];
let rateError: { message: string; code?: string } | null;
let eraseResult: Record<string, unknown>;
let extras: { voice_audio_paths?: string[]; replay_paths?: string[]; langfuse_trace_ids?: string[] };
let audioRemoveError: { message: string } | null;
let held: boolean | 'unreadable';
let queued: Array<Record<string, unknown>>;

function fakeDb() {
  // The legal-hold read and the waiting-request queue (_shared/legal-hold.ts).
  const chain = (table: string) => {
    const q: Record<string, unknown> = {};
    for (const m of ['select', 'eq', 'neq', 'limit', 'in']) q[m] = () => q;
    q.maybeSingle = async () => {
      calls.push(`read:${table}`);
      if (held === 'unreadable') return { data: null, error: { message: 'down' } };
      return { data: held ? { legal_hold: true, legal_hold_reason: 'claim' } : null, error: null };
    };
    q.then = (res: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(res);
    q.insert = async (row: Record<string, unknown>) => {
      calls.push(`insert:${table}`);
      queued.push(row);
      return { error: null };
    };
    q.update = () => q;
    return q;
  };
  return {
    from: (table: string) => chain(table),
    rpc: async (name: string, args: Record<string, unknown>) => {
      calls.push(`rpc:${name}`);
      if (name === 'scoped_rate_limit_claim') {
        return { data: null, error: rateError };
      }
      if (name === 'erase_subject_targets') return { data: targets, error: null };
      if (name === 'erase_subject_extras') return { data: extras, error: null };
      if (name === 'trace_deletions_due') return { data: [], error: null };
      if (name === 'trace_deletions_result') return { data: null, error: null };
      if (name === 'erase_subject_queue_traces') {
        calls.push(`erase_identity=${String(args.p_erase_identity)}`);
        return { data: { erased: eraseResult, trace_ids: extras.langfuse_trace_ids ?? [] }, error: null };
      }
      return { data: null, error: { message: 'unexpected' } };
    },
    storage: {
      from: (bucket: string) => ({
        remove: async (keys: string[]) => {
          calls.push(`remove:${bucket}:${keys.join(',')}`);
          return { error: audioRemoveError };
        },
      }),
    },
  };
}

function deps(over: Partial<Parameters<typeof eraseSubject>[1]> = {}) {
  return {
    db: fakeDb() as never,
    nowSecs: () => NOW,
    loadSecret: async () => {
      calls.push('loadSecret');
      return 'secret';
    },
    verify: async (token: string) => {
      calls.push('verify');
      const payload = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString());
      return token.endsWith('.sig') ? payload : null;
    },
    deleteObject: async (_db: unknown, _p: string, path: string) => {
      calls.push(`delete:${path}`);
    },
    deleteTraces: async (ids: readonly string[]) => {
      calls.push(`traces:${ids.join(',')}`);
      return { submitted: ids.length, status: ids.length ? ('deleted' as const) : ('nothing_to_delete' as const) };
    },
    ...over,
  };
}

beforeEach(() => {
  calls = [];
  targets = [];
  rateError = null;
  eraseResult = { reports: 0, identity: null, subject_known: false };
  extras = {};
  audioRemoveError = null;
  held = false;
  queued = [];
});

describe('eraseSubject auth', () => {
  it('401 without a token, before touching the database', async () => {
    const r = await eraseSubject(undefined, deps());
    expect(r).toMatchObject({ status: 401, body: { error: { code: 'ERASE_TOKEN_REQUIRED' } } });
    expect(calls).toEqual([]);
  });

  it('401 for a token with a bad signature, without listing the subject', async () => {
    const r = await eraseSubject(tokenFor(eraseClaims).replace(/\.sig$/, '.bad'), deps());
    expect(r.status).toBe(401);
    expect(calls).not.toContain('rpc:erase_subject_targets');
  });

  it('401 when the project has no identity secret (same answer as a bad signature)', async () => {
    const r = await eraseSubject(tokenFor(eraseClaims), deps({ loadSecret: async () => null }));
    expect(r).toMatchObject({ status: 401, body: { error: { code: 'ERASE_TOKEN_INVALID' } } });
  });

  it('403 for a correctly signed end-user identity token (no purpose claim)', async () => {
    const { purpose: _p, ...identity } = eraseClaims;
    const r = await eraseSubject(tokenFor({ ...identity, email: 'a@example.com' }), deps());
    expect(r).toMatchObject({ status: 403, body: { error: { code: 'ERASE_PURPOSE_REQUIRED' } } });
    expect(calls).not.toContain('rpc:erase_subject_queue_traces');
  });

  it('429 when the per-project rate limit is spent', async () => {
    rateError = { message: 'rate_limit_exceeded', code: 'P0001' };
    const r = await eraseSubject(tokenFor(eraseClaims), deps());
    expect(r).toMatchObject({ status: 429, body: { error: { code: 'RATE_LIMITED' } } });
    expect(calls).not.toContain('loadSecret');
  });

  it('500, not 429, when the rate-limit claim itself fails; still erases nothing', async () => {
    rateError = { message: 'function public.scoped_rate_limit_claim does not exist', code: '42883' };
    const r = await eraseSubject(tokenFor(eraseClaims), deps());
    expect(r).toMatchObject({ status: 500, body: { error: { code: 'ERASE_FAILED' } } });
    expect(calls).not.toContain('loadSecret');
    expect(calls).not.toContain('rpc:erase_subject_queue_traces');
  });
});

describe('eraseSubject behaviour', () => {
  it('unknown subject: 200 with zero counts', async () => {
    const r = await eraseSubject(tokenFor(eraseClaims), deps());
    expect(r).toEqual({
      status: 200,
      body: {
        ok: true,
        data: {
          erased: { reports: 0, identity: null, subject_known: false },
          screenshots_deleted: 0,
          voice_audio_deleted: 0,
          traces: { submitted: 0, pending: 0, status: 'nothing_to_delete' },
          complete: true,
        },
      },
    });
  });

  it('deletes stored screenshots (deduplicated) before the rows', async () => {
    targets = [
      { screenshot_path: 'storage://supabase/screenshots/a.png' },
      { screenshot_path: 'storage://supabase/screenshots/a.png' },
      { screenshot_path: 'storage://supabase/screenshots/b.png' },
      { screenshot_path: null },
    ];
    eraseResult = { reports: 3, subject_known: true };
    const r = await eraseSubject(tokenFor({ ...eraseClaims, erase_identity: true }), deps());
    expect(r.status).toBe(200);
    const firstRowDelete = calls.indexOf('rpc:erase_subject_queue_traces');
    expect(calls.indexOf('delete:storage://supabase/screenshots/a.png')).toBeLessThan(
      firstRowDelete,
    );
    expect(calls.indexOf('delete:storage://supabase/screenshots/b.png')).toBeLessThan(
      firstRowDelete,
    );
    expect(calls.filter((c) => c.startsWith('delete:'))).toHaveLength(2);
    expect(calls).toContain('erase_identity=true');
  });

  it('a storage failure stops before any row is deleted (502, retryable)', async () => {
    targets = [{ screenshot_path: 'storage://supabase/screenshots/a.png' }];
    const r = await eraseSubject(
      tokenFor(eraseClaims),
      deps({
        deleteObject: async () => {
          throw new Error('boom');
        },
      }),
    );
    expect(r).toMatchObject({ status: 502, body: { error: { code: 'STORAGE_DELETE_FAILED' } } });
    expect(calls).not.toContain('rpc:erase_subject_queue_traces');
  });

  it('deletes voice-inbox audio before the rows, and Langfuse traces after them (G-13)', async () => {
    extras = { voice_audio_paths: ['p/v1.m4a', 'p/v2.m4a'], langfuse_trace_ids: ['t1', 't2'] };
    eraseResult = { reports: 1, voice_sessions: 2, subject_known: true };
    const r = await eraseSubject(tokenFor(eraseClaims), deps());
    expect(r).toMatchObject({ status: 200, body: { data: { voice_audio_deleted: 2, traces: { submitted: 2, status: 'deleted' } } } });
    const rows = calls.indexOf('rpc:erase_subject_queue_traces');
    expect(calls.indexOf('remove:voice-intake:p/v1.m4a,p/v2.m4a')).toBeGreaterThan(-1);
    expect(calls.indexOf('remove:voice-intake:p/v1.m4a,p/v2.m4a')).toBeLessThan(rows);
    expect(calls.indexOf('traces:t1,t2')).toBeGreaterThan(rows);
  });

  it('deletes session replays with the screenshots, before the rows', async () => {
    targets = [{ screenshot_path: 'storage://supabase/screenshots/p/a.png' }];
    extras = { replay_paths: ['storage://supabase/screenshots/p/replays/r1.json'] };
    eraseResult = { reports: 1, subject_known: true };
    const deleted: string[] = [];
    const r = await eraseSubject(
      tokenFor(eraseClaims),
      deps({ deleteObject: async (_db, _p, path) => { deleted.push(path); calls.push('object:' + path); } }),
    );
    expect(r).toMatchObject({ status: 200, body: { data: { screenshots_deleted: 2 } } });
    expect(deleted).toEqual(['storage://supabase/screenshots/p/a.png', 'storage://supabase/screenshots/p/replays/r1.json']);
    expect(calls.indexOf('object:storage://supabase/screenshots/p/replays/r1.json')).toBeLessThan(calls.indexOf('rpc:erase_subject_queue_traces'));
  });

  it('a voice-audio delete failure stops before any row is deleted', async () => {
    extras = { voice_audio_paths: ['p/v1.m4a'] };
    audioRemoveError = { message: 'down' };
    const r = await eraseSubject(tokenFor(eraseClaims), deps());
    expect(r).toMatchObject({ status: 502, body: { error: { code: 'STORAGE_DELETE_FAILED' } } });
    expect(calls).not.toContain('rpc:erase_subject_queue_traces');
  });

  it('a Langfuse delete failure still erases the rest, and the answer says what waits', async () => {
    extras = { langfuse_trace_ids: ['t1'] };
    const r = await eraseSubject(
      tokenFor(eraseClaims),
      deps({ deleteTraces: async () => { throw new Error('Langfuse trace delete failed: 503'); } }),
    );
    expect(r).toMatchObject({
      status: 200,
      body: { data: { complete: false, message: 'Deleted; 1 AI trace is still waiting to be deleted', traces: { submitted: 0, pending: 1, status: 'pending' } } },
    });
    expect(calls).toContain('rpc:erase_subject_queue_traces');
  });

  it('keeps the org-level identity unless erase_identity is set', async () => {
    await eraseSubject(tokenFor(eraseClaims), deps());
    expect(calls).toContain('erase_identity=false');
  });
});

describe('legal hold (legal review L1)', () => {
  it('stops an erasure before any file, trace or row is touched, and keeps the request waiting', async () => {
    held = true;
    targets = [{ screenshot_path: 'p/shot.png' }];
    extras = { voice_audio_paths: ['a.webm'], langfuse_trace_ids: ['t1'] };
    const r = await eraseSubject(tokenFor(eraseClaims), deps());
    expect(r).toMatchObject({ status: 409, body: { ok: false, error: { code: 'LEGAL_HOLD' } } });
    expect(calls.filter((c) => /^(delete:|remove:|traces:|rpc:erase_subject)/.test(c))).toEqual([]);
    expect(queued).toEqual([
      expect.objectContaining({ project_id: PROJECT, subject_id: 'user-42', status: 'waiting_legal_hold', source: 'app_backend', request_type: 'deletion' }),
    ]);
  });

  it('treats a hold it cannot read as a hold', async () => {
    held = 'unreadable';
    const r = await eraseSubject(tokenFor(eraseClaims), deps());
    expect(r.status).toBe(409);
    expect(calls).not.toContain('rpc:erase_subject_queue_traces');
  });

  it('a hold set during the erasure: the database refusal becomes the same 409', async () => {
    const d = deps();
    const db = d.db as unknown as { rpc: (n: string, a: Record<string, unknown>) => Promise<unknown> };
    const rpc = db.rpc;
    db.rpc = async (n, a) => (n === 'erase_subject_queue_traces' ? { data: null, error: { message: 'LEGAL_HOLD: this app is on legal hold; nothing was erased' } } : rpc(n, a));
    const r = await eraseSubject(tokenFor(eraseClaims), d);
    expect(r).toMatchObject({ status: 409, body: { error: { code: 'LEGAL_HOLD' } } });
    expect(queued).toHaveLength(1);
  });

  it('without a hold, the hold is read first and the erasure runs as before', async () => {
    const r = await eraseSubject(tokenFor(eraseClaims), deps());
    expect(r.status).toBe(200);
    expect(calls.indexOf('read:project_retention_policies')).toBeLessThan(calls.indexOf('rpc:erase_subject_targets'));
    expect(queued).toEqual([]);
  });
});
