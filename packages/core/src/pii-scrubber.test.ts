import { describe, it, expect } from 'vitest';
import { scrubPii, createPiiScrubber, scrubUrl } from './pii-scrubber';

describe('scrubPii', () => {
  it('redacts email addresses', () => {
    expect(scrubPii('Contact me at john@example.com please')).toBe(
      'Contact me at [REDACTED_EMAIL] please',
    );
  });

  it('redacts multiple emails', () => {
    expect(scrubPii('From a@b.com to c@d.org')).toBe(
      'From [REDACTED_EMAIL] to [REDACTED_EMAIL]',
    );
  });

  it('redacts SSN patterns', () => {
    expect(scrubPii('SSN: 123-45-6789')).toBe('SSN: [REDACTED_SSN]');
  });

  it('redacts credit card numbers', () => {
    expect(scrubPii('Card: 4111 1111 1111 1111')).toBe('Card: [REDACTED_CC]');
  });

  it('redacts phone numbers with separators', () => {
    expect(scrubPii('Call +1-555-123-4567')).toBe('Call [REDACTED_PHONE]');
  });

  it('returns empty string for empty input', () => {
    expect(scrubPii('')).toBe('');
  });

  it('does not redact IPs by default', () => {
    expect(scrubPii('Server at 192.168.1.1')).toBe('Server at 192.168.1.1');
  });
});

describe('createPiiScrubber', () => {
  it('can enable IP redaction', () => {
    const scrubber = createPiiScrubber({ ipAddresses: true });
    expect(scrubber.scrub('Server at 192.168.1.1')).toBe('Server at [REDACTED_IP]');
  });

  it('can disable email redaction', () => {
    const scrubber = createPiiScrubber({ emails: false });
    expect(scrubber.scrub('john@example.com')).toBe('john@example.com');
  });

  it('scrubObject redacts specific keys', () => {
    const scrubber = createPiiScrubber();
    const obj = { description: 'Bug by john@test.com', title: 'Test' };
    const result = scrubber.scrubObject(obj, ['description']);
    expect(result.description).toBe('Bug by [REDACTED_EMAIL]');
    expect(result.title).toBe('Test');
  });

  it('redacts RealWorld-style "Authorization: Token <jwt>" text', () => {
    // Conduit clients use `Token <jwt>` (not `Bearer`) — the JWT pattern
    // must catch the token regardless of the scheme word in front of it.
    const jwt = ['eyJhbGciOiJIUzI1NiJ9', 'eyJzdWIiOiJqYWtlIn0', 'abc-123_XYZ'].join('.');
    expect(scrubPii(`Authorization: Token ${jwt}`)).toBe(
      'Authorization: Token [REDACTED_JWT]',
    );
  });
});

describe('scrubUrl', () => {
  const JWT = ['eyJhbGciOiJIUzI1NiJ9', 'eyJzdWIiOiJqYWtlIn0', 'abc-123_XYZ'].join('.');

  it('redacts values of known-sensitive query keys, preserves the rest', () => {
    expect(
      scrubUrl('https://api.example.com/articles?tag=dragons&token=supersecret&limit=10'),
    ).toBe('https://api.example.com/articles?tag=dragons&token=[Scrubbed]&limit=10');
  });

  it('matches sensitive keys by substring (access_token, api-key, user[email])', () => {
    expect(scrubUrl('/cb?access_token=abc&api-key=def&user%5Bemail%5D=x%40y.com')).toBe(
      '/cb?access_token=[Scrubbed]&api-key=[Scrubbed]&user%5Bemail%5D=[Scrubbed]',
    );
  });

  it('redacts OAuth code / key / sig by exact key match', () => {
    expect(scrubUrl('/cb?code=4%2F0AbCd&key=AIza123&sig=deadbeef&coder=ok')).toBe(
      '/cb?code=[Scrubbed]&key=[Scrubbed]&sig=[Scrubbed]&coder=ok',
    );
  });

  it('pattern-scrubs values under innocent key names (JWT, encoded email)', () => {
    const out = scrubUrl(`/next?redirect=${JWT}&to=user%40example.com`);
    expect(out).not.toContain('eyJ');
    expect(out).not.toContain('user%40example.com');
    expect(out).toContain('REDACTED_JWT');
    expect(out).toContain('REDACTED_EMAIL');
  });

  it('scrubs queries inside hash-router fragments', () => {
    expect(scrubUrl('https://x.dev/#/login?token=abc&tag=cats')).toBe(
      'https://x.dev/#/login?token=[Scrubbed]&tag=cats',
    );
  });

  it('leaves paths, keys, and query-less URLs untouched', () => {
    expect(scrubUrl('https://x.dev/api/articles/my-slug')).toBe(
      'https://x.dev/api/articles/my-slug',
    );
    expect(scrubUrl('/a?flag&empty=')).toBe('/a?flag&empty=');
    expect(scrubUrl('')).toBe('');
  });
});

describe('scrubUrl on a fragment of name=value pairs', () => {
  it('takes the token out, and keeps ordinary values', () => {
    expect(scrubUrl('https://x.dev/cb#access_token=abc&expires_in=3600')).toBe('https://x.dev/cb#access_token=[Scrubbed]&expires_in=3600');
    expect(scrubUrl('https://x.dev/#/cb#refresh_token=abc')).toBe('https://x.dev/#/cb#refresh_token=[Scrubbed]');
  });

  it('leaves anchors and hash routes alone', () => {
    for (const url of ['https://x.dev/pricing#plans', 'https://x.dev/#/orders/7?tab=items', '/a#', '/list?tag=dragons#top']) expect(scrubUrl(url)).toBe(url);
  });
});

describe('scrubUrl, paths', () => {
  it('cleans an email, a JWT or a key in a path segment', () => {
    expect(scrubUrl('/users/jake@example.com/orders')).toBe('/users/[REDACTED_EMAIL]/orders');
    expect(scrubUrl('https://a.test/users/jake%40example.com?tab=1')).toBe('https://a.test/users/[REDACTED_EMAIL]?tab=1');
    expect(scrubUrl('/reset/eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl')).toBe('/reset/[REDACTED_JWT]');
    expect(scrubUrl('/#/profile/jake@example.com?tab=x')).toBe('/#/profile/[REDACTED_EMAIL]?tab=x');
  });

  it.each(['/orders/2024-1234-5678', '/api/v2/items/4111111111111111', '/u/550e8400-e29b-41d4-a716-446655440000', '/r/192.168.0.1/status', '/articles/how-to-train-your-dragon'])(
    'keeps a real ID path as it is: %s',
    (path) => {
      expect(scrubUrl(path)).toBe(path);
    },
  );
});

describe('a long text', () => {
  it('stays quick', () => {
    const slow = ['a', 'a.', 'a-', 'a@', 'eyJ', 'eyJ-', 'eyJ.', '12:30:45.123-0500 '].filter((piece) => {
      const text = piece.repeat(Math.ceil(100_000 / piece.length));
      // The last two end like a token or an address, and are none.
      return ['!', '.a.-', '@a.b1'].some((end) => {
        const start = performance.now();
        scrubPii(`a ${text}${end}`);
        return performance.now() - start > 500;
      });
    });
    expect(slow).toEqual([]);
  }, 60_000);

  it('keeps the text around an address or a token', () => {
    expect(scrubPii('_a@b.co-x@c.de.')).toBe('[REDACTED_EMAIL][REDACTED_EMAIL].');
    expect(scrubPii('id-eyJa.b.c, a.b.c')).toBe('id-[REDACTED_JWT], a.b.c');
    expect(scrubPii('a.b.c @ d, 2026-12-18T12:30:45.123-0500')).toBe('a.b.c @ d, 2026-12-18T12:30:45.123-0500');
  });
});
