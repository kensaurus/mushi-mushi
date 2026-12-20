import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { signOutResetHint, signOutsWithoutReset, sourceFiles } from './sign-out-hint';

const file = (path: string, ...lines: string[]) => ({ path, text: lines.join('\n') });

describe('signOutsWithoutReset', () => {
  // Since 2026-12-18 only call sites count: `function logout() {` defines a sign-out, it does not call one.
  it('finds a sign-out call with no Mushi reset covering it', () => {
    const r = signOutsWithoutReset([file('src/auth.ts', 'export async function logout() {', '  await supabase.auth.signOut()', '}')]);
    expect(r.signOuts).toBe(1);
    expect(r.missing).toEqual(['src/auth.ts:2']);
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

describe('sourceFiles', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });
  function app(): string {
    const dir = mkdtempSync(join(tmpdir(), 'mushi-signout-'));
    dirs.push(dir);
    mkdirSync(join(dir, 'src', 'auth'), { recursive: true });
    writeFileSync(join(dir, 'src', 'auth', 'logout.ts'), 'export async function logout() {\n  await auth.signOut()\n}\n');
    return dir;
  }
  const read = (dir: string) => {
    const out: Array<{ path: string; text: string }> = [];
    sourceFiles(dir, dir, out);
    return out.map((f) => f.path).sort();
  };

  it('reads the source files under nested folders, and skips tests, dependencies and other files', () => {
    const dir = app();
    writeFileSync(join(dir, 'src', 'auth', 'logout.test.ts'), 'signOut()');
    writeFileSync(join(dir, 'src', 'notes.md'), 'signOut()');
    mkdirSync(join(dir, 'node_modules', 'x'), { recursive: true });
    writeFileSync(join(dir, 'node_modules', 'x', 'index.js'), 'signOut()');
    expect(read(dir)).toEqual(['src/auth/logout.ts']);
  });

  it('drops a file longer than 512,000 characters, read once with no size check before it', () => {
    const dir = app();
    writeFileSync(join(dir, 'src', 'bundle.js'), `signOut();${'x'.repeat(512_001)}`);
    writeFileSync(join(dir, 'src', 'edge.js'), 'x'.repeat(512_000));
    expect(read(dir)).toEqual(['src/auth/logout.ts', 'src/edge.js']);
  });

  it('never follows a symlink, to a folder or a file', () => {
    const dir = app();
    const outside = mkdtempSync(join(tmpdir(), 'mushi-outside-'));
    dirs.push(outside);
    writeFileSync(join(outside, 'secret.ts'), 'signOut()');
    try {
      symlinkSync(outside, join(dir, 'src', 'linked'), 'dir');
      symlinkSync(join(outside, 'secret.ts'), join(dir, 'src', 'linked-file.ts'));
    } catch {
      return; // this host cannot make symlinks (Windows without the right): the Linux CI run covers it
    }
    expect(read(dir)).toEqual(['src/auth/logout.ts']);
  });

  it('the wizard hint reads the same files', () => {
    const dir = app();
    expect(signOutResetHint(dir)).toEqual({ warning: expect.stringContaining('src/auth/logout.ts:2'), note: null });
  });

  it('says when it read only the first 2,000 source files, as a note, not a warning', () => {
    const dir = app();
    mkdirSync(join(dir, 'src', 'many'));
    for (let i = 0; i < 2000; i++) writeFileSync(join(dir, 'src', 'many', `f${i}.ts`), 'export const x = 1;\n');
    const out: Array<{ path: string; text: string }> & { full?: boolean } = [];
    sourceFiles(dir, dir, out);
    expect([out.length, out.full]).toEqual([2000, true]);
    expect(signOutResetHint(dir).note).toBe('The sign-out check read the first 2,000 source files only.');
  });
});

describe('what counts as a sign-out (an app with 22 false alarms, 2026-12-18)', () => {
  const glot = [
    file('src/components/AccountMenu.tsx',
      "import {",
      "  LogOut,",
      "  Settings,",
      "} from 'lucide-react';",
      "import { useAuth } from '../auth/AuthProvider';",
      "export function AccountMenu() {",
      "  const { logout } = useAuth();",
      "  return (",
      "    <div>",
      "      <button onClick={() => logout()}><LogOut size={16} /> Log out</button>",
      "      <p>Sign out other devices from Settings. Don't sign out (yet)?</p>",
      "    </div>",
      "  );",
      "}"),
    file('src/auth/types.ts',
      'export interface AuthApi {',
      '  logout(): Promise<void>;',
      '  signOut: () => Promise<void>;',
      '}'),
    file('src/billing/revenuecat.ts',
      "import Purchases from '@revenuecat/purchases-capacitor';",
      'export async function forgetBuyer() {',
      '  await Purchases.logOut();',
      '  await GoogleAuth.signOut();',
      '}'),
    file('src/auth/sessions.ts',
      'export async function signOutElsewhere() {',
      "  await supabase.auth.signOut({ scope: 'others' });",
      '}'),
    file('src/auth/AuthProvider.tsx',
      "import { resetMushi } from '../mushi';",
      'export function AuthProvider() {',
      '  const logout = useCallback(async () => {',
      '    await supabase.auth.signOut();',
      ...Array.from({ length: 50 }, (_, i) => `    step${i}();`),
      '    resetMushi();',
      '  }, []);',
      '  return null;',
      '}'),
  ];

  it('gives no warning for icons, type fields, other SDKs, other sessions and a wrapper that resets 50 lines down', () => {
    expect(signOutsWithoutReset(glot)).toEqual({ signOuts: 2, missing: [] });
  });

  it('still warns for a real supabase.auth.signOut() with no reset', () => {
    const r = signOutsWithoutReset([...glot, file('src/pages/Danger.tsx', 'export async function leave() {', '  await supabase.auth.signOut();', '}')]);
    expect(r.missing).toEqual(['src/pages/Danger.tsx:2']);
  });

  it('a reset reached through the app\'s own function counts: signOut → setMushiUser(null) → sdk.reset()', () => {
    const r = signOutsWithoutReset([
      file('lib/mushi.ts', 'export function setMushiUser(id: string | null) {', '  if (!id) {', '    sdk.reset();', '  }', '}'),
      file('contexts/auth.tsx', 'const signOut = useCallback(async () => {', '  await supabase.auth.signOut();', '  setMushiUser(null);', '}, []);'),
    ]);
    expect(r).toEqual({ signOuts: 1, missing: [] });
  });

  it('a call in an inner callback is covered by the function around it that resets', () => {
    const r = signOutsWithoutReset([file('a.ts', 'async function logout() {', '  await refresh().then(() => auth.signOut());', '  mushi.reset();', '}')]);
    expect(r).toEqual({ signOuts: 1, missing: [] });
  });

  it('a sign-out inside a string, a comment or a Vue template is not a call', () => {
    const vue = file('Menu.vue', '<template><button @click="signOut()">Sign out</button></template>', '<script setup>', 'const x = 1', '</script>');
    const r = signOutsWithoutReset([vue, file('b.ts', "const label = 'signOut()';", '/* logout() */', '// signOut()')]);
    expect(r).toEqual({ signOuts: 0, missing: [] });
  });

  it('a Vue script block closed as `</script >` is still read', () => {
    const vue = file('Menu.vue', '<script setup>', 'async function out() {', '  await auth.signOut();', '}', '</script >', '<template><button @click="signOut()">x</button></template>');
    const r = signOutsWithoutReset([vue]);
    expect(r.signOuts).toBe(1);
    expect(r.missing).toHaveLength(1);
  });
});
