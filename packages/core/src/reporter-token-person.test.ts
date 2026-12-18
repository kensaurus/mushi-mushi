/**
 * The reporter token opens one person's reports. A run starts not confirmed
 * while the last person's mark is stored, and only a sign-in naming that
 * person brings the stored token back.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  claimReporterToken,
  clearReporterTokensForTests,
  getReporterToken,
  noteReportSent,
  personMark,
  reporterConfirmed,
  resetReporterToken,
  unconfirmReporter,
  type ReporterClaimResult,
} from './reporter-token';

const P = '33333333-3333-3333-3333-333333333333';
const TOKEN_KEY = `mushi:reporter-token:${P}`;
const MARK_KEY = `mushi:reporter-mark:${P}:i`;

/** The last run: Alice signed in with identify() and her token is stored. */
function aliceWasHere(): void {
  localStorage.setItem(TOKEN_KEY, 'mushi_alice');
  localStorage.setItem(`mushi:reporter-owner:${P}:i`, personMark('alice'));
}

function claim(kind: 'i' | 't', id: string): { now: string | null; settled: Promise<ReporterClaimResult> } {
  let done!: (r: ReporterClaimResult) => void;
  const settled = new Promise<ReporterClaimResult>((r) => (done = r));
  const now = claimReporterToken(P, kind, id, done);
  return { now, settled };
}

beforeEach(() => {
  clearReporterTokensForTests(P);
  localStorage.clear();
  vi.restoreAllMocks();
});

describe('a run with the last person’s mark stored', () => {
  it('never hands out the stored token before a sign-in names that person', () => {
    aliceWasHere();
    expect(reporterConfirmed(P)).toBe(false);
    const t = getReporterToken(P);
    expect(t).not.toBe('mushi_alice');
    expect(getReporterToken(P)).toBe(t); // one token for the whole run
  });

  it('gives the same person their reports back', async () => {
    aliceWasHere();
    const { now, settled } = claim('i', 'alice');
    expect(now).toBeNull();
    await expect(settled).resolves.toEqual({ token: null, sameAfterReport: false });
    expect(reporterConfirmed(P)).toBe(true);
    expect(getReporterToken(P)).toBe('mushi_alice');
    // The old mark is replaced by a salted one that does not hold the id.
    expect(localStorage.getItem(`mushi:reporter-owner:${P}:i`)).toBeNull();
    const mark = localStorage.getItem(MARK_KEY)!;
    expect(mark).toMatch(/^s2:[0-9a-f]{64}$/);
  });

  it('never lets another person open them, also in the moment before the check ends', async () => {
    aliceWasHere();
    const { settled } = claim('i', 'bob');
    // Bob's first inbox call goes out right away.
    expect(getReporterToken(P)).not.toBe('mushi_alice');
    const { token } = await settled;
    expect(token).toBeTruthy();
    expect(token).not.toBe('mushi_alice');
    expect(getReporterToken(P)).toBe(token);
    expect(localStorage.getItem(TOKEN_KEY)).toBe(token);
  });

  it('never confirms through the other way of naming a person, until that way matched', async () => {
    aliceWasHere(); // marked by identify()
    claimReporterToken(P, 't', 'bob'); // the app names Bob by token
    await new Promise((r) => setTimeout(r, 20));
    expect(reporterConfirmed(P)).toBe(false);
    expect(getReporterToken(P)).not.toBe('mushi_alice');
    expect(localStorage.getItem(`mushi:reporter-mark:${P}:t`)).toBeNull();
  });

  it('marks the other way too once one way matched in this run', async () => {
    aliceWasHere();
    claimReporterToken(P, 't', 'alice@example.com');
    await claim('i', 'alice').settled;
    await vi.waitFor(() => expect(localStorage.getItem(`mushi:reporter-mark:${P}:t`)).toMatch(/^s2:/));
    expect(getReporterToken(P)).toBe('mushi_alice');
  });

  it('counts a report sent before the same person signed in, and only then', async () => {
    aliceWasHere();
    noteReportSent(P);
    await expect(claim('i', 'alice').settled).resolves.toMatchObject({ sameAfterReport: true });

    clearReporterTokensForTests(P);
    localStorage.clear();
    aliceWasHere();
    noteReportSent(P);
    await expect(claim('i', 'bob').settled).resolves.toMatchObject({ sameAfterReport: false });
  });

  it('counts storage that cannot be read as a stored mark', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    expect(reporterConfirmed(P)).toBe(false);
  });

  it('stays closed while the mark can’t be read, and forgets nothing', async () => {
    aliceWasHere();
    const getItem = Storage.prototype.getItem;
    const spy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(function (this: Storage, k: string) {
      if (k.includes('reporter-owner') || k.includes('reporter-mark')) throw new Error('blocked');
      return getItem.call(this, k);
    });
    let settled = false;
    claimReporterToken(P, 'i', 'alice', () => (settled = true));
    await new Promise((r) => setTimeout(r, 30));
    expect(settled).toBe(false);
    expect(reporterConfirmed(P)).toBe(false);
    expect(localStorage.getItem(TOKEN_KEY)).toBe('mushi_alice');
    spy.mockRestore();
  });

  it('treats a mark made with another device’s salt as another person', async () => {
    localStorage.setItem(TOKEN_KEY, 'mushi_alice');
    localStorage.setItem(MARK_KEY, 's2:' + '0'.repeat(64));
    const { token } = await claim('i', 'alice').settled;
    expect(token).not.toBeNull();
    expect(getReporterToken(P)).not.toBe('mushi_alice');
  });
});

describe('within one run', () => {
  it('lets the first person to sign in keep a visitor’s token', async () => {
    const visitor = getReporterToken(P);
    const { now, settled } = claim('i', 'alice');
    expect(now).toBeNull();
    expect(reporterConfirmed(P)).toBe(true);
    await settled;
    expect(getReporterToken(P)).toBe(visitor);
  });

  it('replaces the token at once when another person signs in', async () => {
    const first = claim('i', 'alice');
    await first.settled;
    const alices = getReporterToken(P);
    const { now } = claim('i', 'bob');
    expect(now).toBeTruthy();
    expect(getReporterToken(P)).not.toBe(alices);
  });

  it('stops opening the reports on identifyWithToken(null), and forgets nothing', async () => {
    await claim('t', 'alice').settled;
    const alices = getReporterToken(P);
    unconfirmReporter(P);
    expect(getReporterToken(P)).not.toBe(alices);
    expect(localStorage.getItem(TOKEN_KEY)).toBe(alices);
    // Her next token refresh brings them back.
    expect(claim('t', 'alice').now).toBeNull();
    expect(getReporterToken(P)).toBe(alices);
  });

  it('starts afresh on reset()', async () => {
    await claim('i', 'alice').settled;
    const alices = getReporterToken(P);
    const fresh = resetReporterToken(P);
    expect(fresh).not.toBe(alices);
    expect(getReporterToken(P)).toBe(fresh);
    expect(localStorage.getItem(MARK_KEY)).toBeNull();
  });
});
