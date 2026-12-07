/**
 * Guards the auth email links against the console's address.
 *
 * The sign-up confirmation template builds its link from {{ .SiteURL }}. When
 * site_url moved from https://kensaur.us/mushi-mushi/ (trailing slash, console
 * under admin/) to https://mushi.kensaur.us (no slash, console at the root),
 * the template still appended "admin/auth/confirm", so every link pointed at
 * the host "mushi.kensaur.usadmin" and no new account could be confirmed.
 * This test reads config.toml and the templates so the two can't drift again.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const supabaseDir = resolve(__dirname, '../../supabase');
const config = readFileSync(resolve(supabaseDir, 'config.toml'), 'utf8');
const siteUrl = config.match(/^site_url\s*=\s*"([^"]+)"/m)?.[1] ?? '';
const templateDir = resolve(supabaseDir, 'templates');
const templates = readdirSync(templateDir)
  .filter((f) => f.endsWith('.html'))
  .map((f) => ({ name: f, html: readFileSync(resolve(templateDir, f), 'utf8') }));

/** Every link a template builds from {{ .SiteURL }}, rendered with the configured site_url. */
function siteLinks(html: string): string[] {
  return [...html.matchAll(/href="(\{\{\s*\.SiteURL\s*\}\}[^"]*)"/g)].map((m) =>
    m[1].replace(/\{\{\s*\.SiteURL\s*\}\}/, siteUrl).replace(/\{\{[^}]*\}\}/g, 'x').replace(/&amp;/g, '&'),
  );
}

describe('auth email templates', () => {
  it('site_url is the console origin, without a trailing slash', () => {
    expect(siteUrl).toMatch(/^https:\/\/[^/]+$/);
  });

  it('the confirmation template links to the console /auth/confirm page', () => {
    const confirmation = templates.find((t) => t.name === 'confirmation.html');
    expect(confirmation).toBeDefined();
    const links = siteLinks(confirmation!.html);
    expect(links.length).toBeGreaterThan(0);
    for (const link of links) {
      const url = new URL(link);
      expect(url.origin).toBe(siteUrl);
      expect(url.pathname).toBe('/auth/confirm');
      expect(url.searchParams.get('token_hash')).not.toBeNull();
    }
  });

  // Go templates parse actions inside HTML comments too: an unclosed one there breaks the mail.
  it('every {{ if }} in every template is closed', () => {
    for (const t of templates) {
      const open = t.html.match(/\{\{-?\s*(if|range|with)\b/g)?.length ?? 0;
      const end = t.html.match(/\{\{-?\s*end\b/g)?.length ?? 0;
      expect(open, t.name).toBe(end);
    }
  });

  it('every {{ .SiteURL }} link in every template stays on the site_url host', () => {
    for (const t of templates) {
      for (const link of siteLinks(t.html)) {
        expect(new URL(link).origin, `${t.name}: ${link}`).toBe(siteUrl);
      }
    }
  });
});
