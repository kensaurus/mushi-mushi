import piiPatternsData from './pii-patterns.json' with { type: 'json' };

export interface PiiScrubberConfig {
  emails?: boolean;
  phones?: boolean;
  creditCards?: boolean;
  ssns?: boolean;
  ipAddresses?: boolean;
  /**
   * Scrub vendor-shaped secret tokens (AWS access keys, Stripe keys,
   * Slack/GitHub PATs, OpenAI/Anthropic/Google keys, JWTs).
   *
   * Wave S1 / D-15: SDK parity with the server-side scrubber. The server
   * scrubs these on every LLM invocation; the SDK now scrubs them at
   * capture so they never hit the wire in the first place — important for
   * users who `console.log(stripeKey)` during dev and later ship bug
   * reports with the error text attached.
   */
  secretTokens?: boolean;
  /** IPv6 addresses. Defaults off for the same reason IPv4 does. */
  ipv6?: boolean;
}

interface PiiPattern {
  key: keyof PiiScrubberConfig;
  regex: RegExp;
  replacement: string;
}

interface RawPiiPattern {
  id: string;
  configKey: keyof PiiScrubberConfig;
  source: string;
  /** Omitted (falsy) for the vast majority of patterns — case-sensitive by default. */
  caseInsensitive?: boolean;
  replacement: string;
  /** Omitted (truthy) for every pattern except IPv4/IPv6, which default off. */
  defaultOn?: boolean;
}

// Order matters: SSN → CC → vendor secrets → email → phone → IP. Secret
// tokens are matched *before* the generic email/phone regex because some JWT
// payloads contain `.` that could be mis-parsed as `xyz.abc.com`.
//
// The pattern list itself lives in ./pii-patterns.json — the single source of
// truth shared with the Flutter SDK's code-generated copy
// (packages/flutter/lib/src/pii_patterns.g.dart, built by
// scripts/generate-flutter-pii-patterns.mjs) so the two scrubbers can't drift.
//
// A pattern with a group also matches words without a hit; never use it with a
// plain replace. scrub() below shows how to read it: without group 1 the match
// stays. scripts/pii-patterns-readers.test.mjs fails when another file reads the list.
const RAW_PATTERNS = piiPatternsData.patterns as RawPiiPattern[];

const ORDERED_PATTERNS: PiiPattern[] = RAW_PATTERNS.map((p) => ({
  key: p.configKey,
  regex: new RegExp(p.source, p.caseInsensitive ? 'gi' : 'g'),
  replacement: p.replacement,
}));

const DEFAULT_CONFIG: PiiScrubberConfig = RAW_PATTERNS.reduce<PiiScrubberConfig>((acc, p) => {
  acc[p.configKey] = p.defaultOn !== false;
  return acc;
}, {});

/**
 * The end of a full ISO time, `…T12:30:45.123-0500`: the phone pattern takes `45.123-0500` for a
 * number. Only this form is kept, because nothing else looks like it. A bare clock, a compact stamp
 * or epoch milliseconds can be a national ID, a phone or part of an email, so it is redacted
 * (2026-12-18). At ingest: _shared/time-text.ts.
 */
const ISO_HEAD = /\b\d{4}-\d\d-\d\dT\d\d:\d\d:$/;
const ISO_TAIL = /^\d\d\.\d{3,4}-(?:0\d|1[0-2])[0-5]\d$/;
/** What follows makes it part of a longer number or word: `…45.090-1234-5678`, `…45.090-1234 5678`. */
const ISO_JOINED = /^(?:[\w@:/+-]|\.\w|\s\d{3})/;

/**
 * The whole text is one ID: a UUID, or the link PostHog's `get_session_replay_url()` gives. The phone pattern
 * takes about one UUID in 40 for a number (`…-1709-7093-8471-…`), so such a text stays as sent. An ID inside
 * other text is scrubbed as before. Same rule at ingest: _shared/sender-metadata.ts.
 */
const ID_ONLY =
  /^(https:\/\/\w+\.posthog\.com\/project\/phc_\w+\/replay\/)?[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}(\?t=\d+)?$/i;

export function createPiiScrubber(config: PiiScrubberConfig = {}) {
  const merged = { ...DEFAULT_CONFIG, ...config };

  const activePatterns = ORDERED_PATTERNS.filter((p) => merged[p.key]);

  function scrub(text: string): string {
    if (!text || ID_ONLY.test(text)) return text;
    let result = text;
    for (const { regex, replacement } of activePatterns) {
      result = result.replace(new RegExp(regex.source, regex.flags), (m: string, ...rest: unknown[]) => {
        const all = rest[rest.length - 1] as string;
        const at = rest[rest.length - 2] as number;
        // A pattern with a group reads a word at a time: group 1 is what stands before the match, and without it nothing matched.
        if (rest.length > 2) return rest[0] === undefined ? m : `${rest[0] as string}${replacement}`;
        return ISO_TAIL.test(m) && ISO_HEAD.test(all.slice(Math.max(0, at - 18), at)) && !ISO_JOINED.test(all.slice(at + m.length, at + m.length + 4)) ? m : replacement;
      });
    }
    return result;
  }

  function scrubObject<T extends Record<string, unknown>>(obj: T, keys: string[]): T {
    const copy = { ...obj };
    for (const key of keys) {
      if (typeof copy[key] === 'string') {
        (copy as Record<string, unknown>)[key] = scrub(copy[key] as string);
      }
    }
    return copy;
  }

  return { scrub, scrubObject };
}

export function scrubPii(text: string, config?: PiiScrubberConfig): string {
  return createPiiScrubber(config).scrub(text);
}

// ─────────────────────────────────────────────────────────────────────────────
// URL query-string scrubbing (RealWorld attunement, Phase 1)
//
// Captured network URLs and route-timeline entries keep their query strings
// for debuggability (`?tag=dragons&limit=10` is exactly what you want to see
// on a Conduit article-list bug). But query VALUES are a PII channel:
// `?token=eyJ…`, `?email=jake@example.com`, OAuth `?code=…`. We redact by key name
// for known-sensitive keys, and run the pattern scrubber over the remaining
// values so a JWT hiding under an innocent key (`?next=eyJ…`) is still caught.
// Keys are always preserved — only values are redacted.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Query-param keys whose values are redacted wholesale. Substring match for
 * unambiguous stems (`access_token`, `id_token`, `user[email]` all hit), plus
 * exact matches for short names too ambiguous to substring-match (`key`,
 * `code` — OAuth authorization codes — and `sig`).
 */
const SENSITIVE_QUERY_KEY_SUBSTRING_RE =
  /token|jwt|passw|pwd|secret|api[-_]?key|apikey|auth|session|signature|email|phone|ssn/i;
const SENSITIVE_QUERY_KEY_EXACT_RE = /^(?:key|code|sig)$/i;

function isSensitiveQueryKey(key: string): boolean {
  let decoded = key;
  try {
    decoded = decodeURIComponent(key);
  } catch {
    /* keep raw */
  }
  return (
    SENSITIVE_QUERY_KEY_SUBSTRING_RE.test(decoded) ||
    SENSITIVE_QUERY_KEY_EXACT_RE.test(decoded)
  );
}

function scrubQueryPairs(query: string, scrub: (s: string) => string): string {
  return query
    .split('&')
    .map((pair) => {
      const eq = pair.indexOf('=');
      if (eq === -1) return pair;
      const key = pair.slice(0, eq);
      const value = pair.slice(eq + 1);
      if (value.length === 0) return pair;
      if (isSensitiveQueryKey(key)) return `${key}=[Scrubbed]`;
      // Generic value scrub. Decode first so percent-encoded PII
      // (`user%40x.com`) matches the same patterns as free text.
      let decoded = value;
      try {
        decoded = decodeURIComponent(value);
      } catch {
        /* malformed escape — scrub the raw value instead */
      }
      const scrubbed = scrub(decoded);
      if (scrubbed !== decoded) return `${key}=${encodeURIComponent(scrubbed)}`;
      return pair;
    })
    .join('&');
}

/**
 * Text made of IDs (a path segment, a tag, a CSS class): an email, a JWT or a key is taken out,
 * never a phone, card or number, which would eat IDs and break grouping.
 */
let idScrubber: ReturnType<typeof createPiiScrubber> | undefined;
export function scrubIds(text: string): string {
  idScrubber ??= createPiiScrubber({ phones: false, creditCards: false, ssns: false, ipAddresses: false, ipv6: false });
  return idScrubber.scrub(text);
}

function scrubPath(path: string): string {
  return path
    .split('/')
    .map((seg) => {
      let decoded = seg;
      try {
        decoded = decodeURIComponent(seg);
      } catch {
        /* malformed escape — scrub the raw segment */
      }
      const clean = scrubIds(decoded);
      return clean === decoded ? seg : clean;
    })
    .join('/');
}

/**
 * Scrub the query-string portion(s) of a URL — both the standard `?…` part
 * and any `?…` inside the hash fragment (hash routers like RealWorld's
 * `#/path?query` carry their query inside the fragment), and a fragment that is
 * `name=value` pairs itself (`#access_token=…`, some sign-in flows). Param keys are kept; values
 * are redacted. Path segments (and a hash route's) lose an email, a JWT or a key (scrubPath); the
 * rest of the path and plain anchors are kept. Accepts absolute or relative URLs and never throws.
 */
export function scrubUrl(url: string, config?: PiiScrubberConfig): string {
  if (!url) return url;
  const { scrub } = createPiiScrubber(config);
  return url
    .split('#')
    .map((part, i) => {
      if (i && /^[^=&/?]+=/.test(part)) return scrubQueryPairs(part, scrub);
      const qIdx = part.indexOf('?') + 1;
      return qIdx ? scrubPath(part.slice(0, qIdx)) + scrubQueryPairs(part.slice(qIdx), scrub) : scrubPath(part);
    })
    .join('#');
}
