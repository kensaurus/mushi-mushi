import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { signOutResetHint, signOutsWithoutReset, sourceFiles } from './sign-out-hint';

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
    expect(signOutResetHint(dir)).toContain('src/auth/logout.ts:1');
  });
});
