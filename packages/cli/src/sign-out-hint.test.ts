import { describe, expect, it } from 'vitest';
import { signOutsWithoutReset } from './sign-out-hint';

const file = (path: string, ...lines: string[]) => ({ path, text: lines.join('\n') });

describe('signOutsWithoutReset', () => {
  it('finds a sign-out with no Mushi reset near it', () => {
    const r = signOutsWithoutReset([file('src/auth.ts', 'export async function logout() {', '  await supabase.auth.signOut()', '}')]);
    expect(r.signOuts).toBe(2);
    expect(r.missing).toEqual(['src/auth.ts:1', 'src/auth.ts:2']);
  });

  it('accepts the usual ways of calling reset next to it', () => {
    for (const call of ['mushi.reset()', 'sdk?.reset()', 'Mushi.reset()', 'resetMushi()', 'getMushiInstance()?.reset()']) {
      const r = signOutsWithoutReset([file('a.ts', 'async function signOut() {', `  ${call}`, '  await auth.signOut()', '}')]);
      expect([call, r.missing]).toEqual([call, []]);
    }
  });

  it('does not count a form reset, a comment, or an import as the Mushi reset or a sign-out', () => {
    const r = signOutsWithoutReset([file('a.ts', "import { signOut } from 'next-auth/react'", '// signOut() here', 'form.reset()', 'onClick={() => signOut()}')]);
    expect(r.signOuts).toBe(1);
    expect(r.missing).toEqual(['a.ts:4']);
  });

  it('says nothing for an app with no sign-out', () => {
    expect(signOutsWithoutReset([file('a.ts', 'mushi.report()')])).toEqual({ signOuts: 0, missing: [] });
  });
});
