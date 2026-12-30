/**
 * What a person typed in the report form and did not send yet, kept in this tab only, so a reload
 * loses nothing. Not in another tab: a guest has no name, and on a shared computer the next person
 * would find the words. The same rules as a kept report (core queue.ts): personal data is scrubbed,
 * it is encrypted, and without encryption nothing is kept. Gone once the report is sent or kept,
 * when the person closes the form or signs out, and after an hour.
 */
import { decryptJson, encryptJson, getReporterToken, reporterConfirmed, scrubPii, type MushiOfflineConfig } from '@mushi-mushi/core';

const MAX_AGE_MS = 3_600_000;

interface DraftWords {
  trying?: string;
  description?: string;
}

export interface KeptDraft {
  /** Keep these words in place of the last ones; no words: forget. */
  keep(words?: DraftWords): Promise<void>;
  /** The kept words, when they are from the person this browser's reports belong to. */
  read(): Promise<DraftWords | null>;
}

export function createKeptDraft(projectId: string, { enabled = true, encryptAtRest = true }: MushiOfflineConfig = {}): KeptDraft {
  const key = `mushi:draft:${projectId}`;
  /** Encrypting takes a moment: only the last call may write. */
  let last = 0;

  function stored(): { at: number; box: unknown } | null {
    try {
      const row = JSON.parse(sessionStorage.getItem(key) ?? 'null') as { at: number; box: unknown } | null;
      if (row && Math.abs(Date.now() - row.at) < MAX_AGE_MS) return row;
      sessionStorage.removeItem(key);
    } catch {
      // No storage, or not our row: nothing is kept.
    }
    return null;
  }
  stored();

  return {
    async keep({ trying = '', description = '' } = {}) {
      const mine = ++last;
      try {
        // Before a sign-in check names the person, the words could end up with somebody else.
        if (!enabled || !(trying + description).trim() || !reporterConfirmed(projectId)) return sessionStorage.removeItem(key);
        const words = { trying: scrubPii(trying), description: scrubPii(description), who: getReporterToken(projectId) };
        const box = encryptAtRest ? await encryptJson(words) : words;
        if (mine === last) sessionStorage.setItem(key, JSON.stringify({ at: Date.now(), box }));
      } catch {
        // Not encryptable here, or storage is full: the words stay in the form only.
      }
    },
    async read() {
      const box = enabled && reporterConfirmed(projectId) && stored()?.box;
      if (!box) return null;
      try {
        const { who, ...words } = (encryptAtRest ? await decryptJson(box as Parameters<typeof decryptJson>[0]) : box) as DraftWords & { who: string };
        if (who === getReporterToken(projectId)) return words;
        // Somebody else is here now.
        sessionStorage.removeItem(key);
      } catch {
        // Not readable: as if nothing was kept.
      }
      return null;
    },
  };
}
