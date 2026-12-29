import type { MushiPreFilterConfig } from './types';

export interface PreFilterResult {
  passed: boolean;
  reason?: string;
}

// No minimum length (owner's console audit, 2026-12-16): a short report is still a report, and the
// widget never sends empty words. A host can still set preFilter.minDescriptionLength.
const DEFAULT_MIN_LENGTH = 1;
const DEFAULT_MAX_LENGTH = 2000;

/**
 * In order: one character repeated, numbers only, no letters of any alphabet, or a placeholder.
 * "test" is not here: people write "I was testing…" in real reports. Neither is capitals: a person
 * asked for their account to be deleted in capitals (2026-08-04), and that has to arrive.
 */
const SPAM_PATTERNS: RegExp[] = [
  /^(.)\1{10,}$/,
  /^[\d\s]+$/,
  /^[^\p{L}]{10,}$/u,
  /^(asdf|qwerty|lorem ipsum)[.,!?\s]*$/i,
];

/** Text whose letters are all Latin. Chinese, Japanese and Thai put no spaces between words. */
const LATIN_ONLY = /^[\p{Script=Latin}\P{L}]+$/u;

const GIBBERISH_PATTERN = /^[bcdfghjklmnpqrstvwxz]{6,}/i; // consonant-only strings

export function createPreFilter(config: MushiPreFilterConfig = {}) {
  const {
    enabled = true,
    blockObviousSpam = true,
    minDescriptionLength = DEFAULT_MIN_LENGTH,
    maxDescriptionLength = DEFAULT_MAX_LENGTH,
  } = config;

  function check(description: string): PreFilterResult {
    if (!enabled) {
      return { passed: true };
    }

    const trimmed = description.trim();

    if (trimmed.length < minDescriptionLength) {
      return { passed: false, reason: `Too short (min ${minDescriptionLength} characters)` };
    }

    if (trimmed.length > maxDescriptionLength) {
      return { passed: false, reason: `Too long (max ${maxDescriptionLength} characters)` };
    }

    if (blockObviousSpam) {
      for (const pattern of SPAM_PATTERNS) {
        if (pattern.test(trimmed)) {
          return { passed: false, reason: 'Detected as spam' };
        }
      }

      if (GIBBERISH_PATTERN.test(trimmed)) {
        return { passed: false, reason: 'Detected as gibberish' };
      }

      const words = trimmed.split(/\s+/).filter((w) => w.length > 1);
      if (LATIN_ONLY.test(trimmed) && words.length < 2) {
        return { passed: false, reason: 'Description needs at least 2 words' };
      }
    }

    return { passed: true };
  }

  function truncate(description: string): string {
    const trimmed = description.trim();
    if (trimmed.length <= maxDescriptionLength) return trimmed;
    return trimmed.slice(0, maxDescriptionLength) + '...';
  }

  return { check, truncate };
}
