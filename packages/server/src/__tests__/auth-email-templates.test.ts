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

/** A template as one made-up person gets it: enough of Go's templates for if, else, end and eq. */
function render(html: string, data: Record<string, unknown>): string {
  const value = (path: string) => path.split('.').filter(Boolean).reduce<unknown>((v, k) => (v as Record<string, unknown> | undefined)?.[k], data);
  const stack: { on: boolean; hit: boolean }[] = [];
  const live = () => stack.every((s) => s.on);
  return html.replace(/<!--[\s\S]*?-->/g, '').split(/(\{\{.*?\}\})/).map((part) => {
    const action = part.match(/^\{\{\s*(.*?)\s*\}\}$/)?.[1];
    if (action === undefined) return live() ? part : '';
    const test = (s: string) => { const eq = s.match(/^eq (\S+) (\S+)$/); return eq ? value(eq[1]) === Number(eq[2]) : Boolean(value(s)); };
    if (action.startsWith('if ')) { const on = test(action.slice(3)); stack.push({ on, hit: on }); return ''; }
    if (action === 'else') { const s = stack.at(-1)!; s.on = !s.hit; return ''; }
    if (action === 'end') { stack.pop(); return ''; }
    return live() ? String(value(action) ?? '') : '';
  }).join('');
}

const PERSON = { SiteURL: siteUrl, ConfirmationURL: 'https://link.example/verify?token=x', TokenHash: 'x', RedirectTo: siteUrl, Email: 'sam@acme.example', NewEmail: 'sam@new.example' };
const INVITED = { inviter_name: 'Robin Vale', inviter_email: 'robin@acme.example', org_name: 'Acme Studio', role: 'admin' };
const words = (html: string) => html.replace(/<style>[\s\S]*?<\/style>|<title>[\s\S]*?<\/title>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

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

  it('config.toml names every template file, and no other set exists', () => {
    const named = [...config.matchAll(/^content_path\s*=\s*"\.\/supabase\/templates\/([^"]+)"/gm)].map((m) => m[1]).sort();
    expect(named).toEqual(templates.map((t) => t.name).sort());
    expect(named).toHaveLength(5);
  });

  it('one design: outside its own words, every mail is the same file', () => {
    const shell = (html: string) => html
      .replace(/<title>[\s\S]*?<\/title>/, '')
      .replace(/<!-- What it is about -->[\s\S]*?<!-- The one button/, '<!-- The one button')
      .replace(/color:transparent;">[\s\S]*?<\/div>/, '')
      .replace(/href="\{\{[^"]*"/g, 'href')
      .replace(/(<a (?:class="m-ink" )?href[^>]*>)(?!kensaurus)[\s\S]*?<\/a>/g, '$1')
      .replace(/(<p class="m-sec" style="[^"]*">)(?!If the button|Questions)[\s\S]*?<\/p>/g, '$1');
    for (const t of templates) expect(shell(t.html), t.name).toBe(shell(templates[0].html));
  });

  it.each(templates.map((t) => [t.name, t.html] as const))('%s says who asked, how long it lasts and what to do if it was not you', (name, html) => {
    const mail = render(html, { ...PERSON, Data: name === 'invite-user.html' ? INVITED : {} });
    const text = words(mail);
    expect(text).toContain('sam@acme.example');
    expect(text).toMatch(name === 'invite-user.html' ? /Robin Vale invited you to Acme Studio .*open for 7 days/ : /Somebody (asked|signed up).*The link works once, for one hour\./);
    expect(text).toMatch(name === 'invite-user.html' ? /Don't know the sender\?/ : /Wasn't you\?/);
    expect(text).toContain('kensaurus@gmail.com');
    // One button, its address in full below it, and one drawing that says nothing the words don't.
    const target = mail.match(/<a href="([^"]+)" style="display:inline-block/)![1];
    expect(mail.split(`href="${target}"`)).toHaveLength(3);
    expect(mail).toContain(`>${target}</a>`);
    expect(mail.match(/<img /g)).toHaveLength(1);
    expect(mail).toMatch(/<img [^>]*alt=""/);
    // Outlook for Windows knows no max-width, and the sign-in server takes every HTML comment out, so an
    // "[if mso]" table would never arrive: the width of the middle cell holds the text together.
    expect(mail).toContain('<td width="520"');
    expect(html).not.toContain('[if ');
    expect(text).not.toMatch(/admin console|mushimushi|undefined|\{\{/);
  });

  it('the hour in the mails is the lifetime in config.toml', () => {
    expect(config).toMatch(/^otp_expiry = 3600$/m);
  });

  it('an invitation reads right as a reminder, and with nothing but the address known', () => {
    const { html } = templates.find((t) => t.name === 'invite-user.html')!;
    const at = (data: Record<string, unknown>) => words(render(html, { ...PERSON, Data: data }));
    expect(at({ ...INVITED, reminder: 1 })).toMatch(/Your invitation to Acme Studio is still open/);
    expect(at({ ...INVITED, reminder: 2 })).toMatch(/ends soon.*ends within a day/);
    expect(at({ ...INVITED, note: 'Start with the red ones.' })).toContain('Robin Vale writes: &ldquo;Start with the red ones.&rdquo;');
    expect(at({})).toMatch(/Join a team on Mushi Mushi A teammate invited you to a team/);
  });
});
