/**
 * FILE: packages/web/src/rewards-answer.ts
 * PURPOSE: What each person answered about rewards on this device. A yes
 *          names the text it answers and goes when they sign out; a no stays,
 *          under a salted key instead of their id, so they are not asked again.
 */
import { personKey, type MushiRewardsConsentProof } from '@mushi-mushi/core';

export interface RewardsAnswer {
  yes: boolean;
  proof?: MushiRewardsConsentProof;
  /** The server has not got it yet. */
  unsent?: boolean;
}

/** `''`: answered on the host's settings page before anybody signed in. */
type Answers = Record<string, RewardsAnswer | undefined>;

/** Answers this browser would not store: they count until the page closes. */
const unsaved = new Map<string, Answers>();
const storageKey = (projectId: string) => `mushi_rewards_answers_${projectId}`;
/** Until 2026-12-23: '1' or '0', for whoever was signed in. */
const oldKey = (projectId: string) => `mushi_rewards_consent_${projectId}`;

function read(projectId: string): Answers {
  const kept = unsaved.get(projectId);
  if (kept) return kept;
  try {
    const all: unknown = JSON.parse(localStorage.getItem(storageKey(projectId)) ?? '{}');
    return all && typeof all === 'object' ? (all as Answers) : {};
  } catch {
    return {};
  }
}

function write(projectId: string, all: Answers): void {
  unsaved.delete(projectId);
  try {
    if (Object.keys(all).length) localStorage.setItem(storageKey(projectId), JSON.stringify(all));
    else localStorage.removeItem(storageKey(projectId));
  } catch {
    unsaved.set(projectId, all);
  }
}

/** Keeps the answer of `userId`, or of whoever signs in next. */
export function keepAnswer(projectId: string, userId: string | null, answer: RewardsAnswer): void {
  write(projectId, { ...read(projectId), [userId === null ? '' : personKey(userId)]: answer });
}

/** What this person answered here, or null. A yes without its text is not one. */
export function answerOf(projectId: string, userId: string): RewardsAnswer | null {
  let old: string | null = null;
  try {
    old = localStorage.getItem(oldKey(projectId));
    if (old) localStorage.removeItem(oldKey(projectId));
  } catch { /* nothing stored */ }
  const { '': waiting, ...all } = read(projectId);
  // An old no was this person's. An old yes also came from 'auto', so it is nobody's.
  const mine = waiting ?? all[personKey(userId)] ?? (old === '0' ? { yes: false, unsent: true } : undefined);
  if (waiting || old) write(projectId, mine ? { ...all, [personKey(userId)]: mine } : all);
  return mine && (!mine.yes || mine.proof?.textVersion) ? mine : null;
}

/**
 * For a report's metadata: this person's no, or the no given before anybody
 * signed in. The server then gives no points for that report, also when the
 * app cannot prove who they are.
 */
export function noWithReport(projectId: string, userId?: string): { rewardsAnswer?: 'no' } {
  const answer = userId ? answerOf(projectId, userId) : read(projectId)[''];
  return answer?.yes === false ? { rewardsAnswer: 'no' } : {};
}

/** Somebody signed out: every yes goes, a no stays. */
export function forgetYes(projectId: string): void {
  const { '': _waiting, ...all } = read(projectId);
  write(projectId, Object.fromEntries(Object.entries(all).filter(([, a]) => a?.yes === false)));
}
