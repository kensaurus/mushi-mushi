/**
 * The reporter token opens one person's reports. A run starts not confirmed
 * while a mark is stored; an id in the stored set confirms, whichever way the
 * app named the person; the other way's id is linked only within 30 s of the
 * confirming call, once per run; anyone else gets the stored token removed
 * before their first report, and claims a fresh one.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  claimReporterToken,
  clearReporterTokensForTests,
  endReporterRun,
  getReporterToken,
  personReporterToken,
  personMark,
  reporterConfirmed,
  reporterSettled,
  resetReporterToken,
  unconfirmReporter,
} from './reporter-token';

const P = '33333333-3333-3333-3333-333333333333';
const TOKEN_KEY = `mushi:reporter-token:${P}`;
const MARKS_KEY = `mushi:reporter-marks:${P}`;
const stored = () => localStorage.getItem(TOKEN_KEY);

let clock = 1_000;
beforeEach(() => {
  clearReporterTokensForTests(P);
  localStorage.clear();
  clock = 1_000;
  vi.spyOn(performance, 'now').mockImplementation(() => clock);
});
const settle = () => reporterSettled(P);

afterEach(async () => {
  // A check still pending would write its mark into the next test (CI, 2026-12-29).
  await settle();
  vi.restoreAllMocks();
});

/** The last run: Alice signed in with identify() under the old per-kind marks. */
function aliceWasHereOldStyle(): void {
  localStorage.setItem(TOKEN_KEY, 'mushi_alice');
  localStorage.setItem(`mushi:reporter-owner:${P}:i`, personMark('alice'));
}

const reload = () => endReporterRun(P);

describe('a new run on a device someone used', () => {
  it('never hands out the stored token before a sign-in names that person', () => {
    aliceWasHereOldStyle();
    expect(reporterConfirmed(P)).toBe(false);
    expect(getReporterToken(P)).not.toBe('mushi_alice');
  });

  it('Alice by identify, then Bob by token: her token and marks are gone before his first report', async () => {
    aliceWasHereOldStyle();
    claimReporterToken(P, 't', 'bob');
    await settle(); // what the SDK awaits before sending a report
    expect(stored()).not.toBe('mushi_alice');
    expect(getReporterToken(P)).toBe(stored());
    expect(localStorage.getItem(`mushi:reporter-owner:${P}:i`)).toBeNull();
    expect(localStorage.getItem(MARKS_KEY)).toMatch(/^s2:[0-9a-f]{64}$/);
  });

  it('opens them for the same person, whichever way the app names them now (yen-yen)', async () => {
    aliceWasHereOldStyle();
    claimReporterToken(P, 't', 'alice');
    await settle();
    expect(reporterConfirmed(P)).toBe(true);
    expect(getReporterToken(P)).toBe('mushi_alice');
    expect(localStorage.getItem(`mushi:reporter-owner:${P}:i`)).toBeNull(); // rewritten as one set
  });

  it('starts over for the same person under a different id (glot): no leak, only a new inbox', async () => {
    claimReporterToken(P, 'i', 'glot-user-1');
    await settle();
    const alices = stored();
    reload();
    claimReporterToken(P, 't', 'auth-uid-1');
    await settle();
    expect(stored()).not.toBe(alices);
  });

  it('keeps a mark it cannot read closed, and forgets nothing', async () => {
    aliceWasHereOldStyle();
    const getItem = Storage.prototype.getItem;
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(function (this: Storage, k: string) {
      if (k.includes('reporter-owner') || k.includes('reporter-marks')) throw new Error('blocked');
      return getItem.call(this, k);
    });
    claimReporterToken(P, 'i', 'alice');
    await settle();
    expect(reporterConfirmed(P)).toBe(false);
    expect(stored()).toBe('mushi_alice');
  });

  it('treats a mark made with another device’s salt as another person', async () => {
    localStorage.setItem(TOKEN_KEY, 'mushi_alice');
    localStorage.setItem(MARKS_KEY, 's2:' + '0'.repeat(64));
    claimReporterToken(P, 'i', 'alice');
    await settle();
    expect(stored()).not.toBe('mushi_alice');
  });
});

describe('while a sign-in is being checked', () => {
  it('a read started right after another person signs in never gets the last person’s token', async () => {
    claimReporterToken(P, 'i', 'alice');
    await settle();
    const alices = getReporterToken(P);
    clock += 31_000;
    claimReporterToken(P, 't', 'bob');
    expect(getReporterToken(P)).not.toBe(alices); // no await: closed at once
    const read = personReporterToken(P); // what every inbox read uses
    expect(await read).not.toBe(alices);
    expect(await read).toBe(stored());
  });

  it('reopens for the same person once the check confirms them', async () => {
    claimReporterToken(P, 'i', 'alice');
    await settle();
    const alices = getReporterToken(P);
    reload();
    claimReporterToken(P, 'i', 'alice');
    expect(await personReporterToken(P)).toBe(alices);
  });
});

describe('when the SDK is torn down right after a sign-in', () => {
  it('still records who signed in, so the next person on the page never adopts their token', async () => {
    const visitor = getReporterToken(P);
    claimReporterToken(P, 'i', 'alice');
    endReporterRun(P); // destroy() before the check finished
    expect(reporterConfirmed(P)).toBe(false);
    claimReporterToken(P, 'i', 'bob');
    expect(await personReporterToken(P)).not.toBe(visitor);
    expect(stored()).not.toBe(visitor);
  });
});

describe('linking a second name within one run', () => {
  it('links the other way’s id within 30 s of the confirming call, and both open next run', async () => {
    claimReporterToken(P, 'i', 'internal-a');
    clock += 29_000;
    claimReporterToken(P, 't', 'a@example.com');
    await settle();
    const token = getReporterToken(P);
    expect(stored()).toBe(token);
    for (const [kind, id] of [['t', 'a@example.com'], ['i', 'internal-a']] as const) {
      reload();
      expect(reporterConfirmed(P)).toBe(false);
      claimReporterToken(P, kind, id);
      await settle();
      expect(getReporterToken(P)).toBe(token);
    }
  });

  it('Alice, no reset, then Bob’s token after 31 s: Bob starts fresh', async () => {
    claimReporterToken(P, 'i', 'alice');
    await settle();
    const alices = stored();
    clock += 31_000;
    claimReporterToken(P, 't', 'bob');
    await settle();
    expect(stored()).not.toBe(alices);
  });

  it('links only once: a second id of the other way forgets', async () => {
    claimReporterToken(P, 'i', 'alice');
    claimReporterToken(P, 't', 'alice@example.com');
    await settle();
    const alices = stored();
    expect(claimReporterToken(P, 't', 'bob')).not.toBeNull();
    expect(stored()).not.toBe(alices);
  });

  it('links nothing after reset()', async () => {
    claimReporterToken(P, 'i', 'alice');
    await settle();
    resetReporterToken(P);
    const fresh = stored();
    claimReporterToken(P, 't', 'bob');
    await settle();
    expect(stored()).toBe(fresh); // nobody marked after the reset: Bob keeps the fresh token
    reload();
    claimReporterToken(P, 'i', 'alice');
    await settle();
    expect(stored()).not.toBe(fresh); // Alice was never linked to Bob's token
  });

  it('never links without a monotonic clock', async () => {
    vi.mocked(performance.now).mockImplementation(() => undefined as unknown as number);
    claimReporterToken(P, 'i', 'alice');
    await settle();
    const alices = stored();
    claimReporterToken(P, 't', 'alice@example.com');
    await settle();
    expect(stored()).not.toBe(alices);
  });
});

describe('within one run', () => {
  it('lets the first person to sign in on an unmarked device keep a visitor’s token', async () => {
    const visitor = getReporterToken(P);
    expect(claimReporterToken(P, 'i', 'alice')).toBeNull();
    await settle();
    expect(getReporterToken(P)).toBe(visitor);
  });

  it('replaces the token at once when another id of the same way signs in', async () => {
    claimReporterToken(P, 'i', 'alice');
    await settle();
    const alices = getReporterToken(P);
    expect(claimReporterToken(P, 'i', 'bob')).toBeTruthy();
    expect(getReporterToken(P)).not.toBe(alices);
  });

  it('identifyWithToken(null) closes the reports and forgets nothing; only her id reopens them', async () => {
    claimReporterToken(P, 't', 'alice');
    await settle();
    const alices = getReporterToken(P);
    unconfirmReporter(P);
    expect(getReporterToken(P)).not.toBe(alices);
    expect(stored()).toBe(alices);
    claimReporterToken(P, 't', 'alice');
    await settle();
    expect(getReporterToken(P)).toBe(alices);
  });

  it('identifyWithToken(null) ends the run: another person next is not linked', async () => {
    claimReporterToken(P, 'i', 'alice');
    await settle();
    const alices = stored();
    unconfirmReporter(P);
    claimReporterToken(P, 't', 'bob');
    await settle();
    expect(stored()).not.toBe(alices);
  });

  it('identifyWithToken(null) on a device where nobody was ever marked leaves the visitor’s reports open', () => {
    const visitor = getReporterToken(P);
    unconfirmReporter(P);
    expect(reporterConfirmed(P)).toBe(true);
    expect(getReporterToken(P)).toBe(visitor);
  });

  it('identifyWithToken(null) with any mark stored closes the reports', () => {
    aliceWasHereOldStyle();
    unconfirmReporter(P);
    expect(reporterConfirmed(P)).toBe(false);
  });

  it('starts afresh on reset()', async () => {
    claimReporterToken(P, 'i', 'alice');
    await settle();
    const alices = getReporterToken(P);
    const fresh = resetReporterToken(P);
    expect(fresh).not.toBe(alices);
    expect(getReporterToken(P)).toBe(fresh);
    expect(localStorage.getItem(MARKS_KEY)).toBeNull();
  });
});
