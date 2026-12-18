/**
 * FILE: packages/cli/src/sign-out-hint.ts
 * PURPOSE: `reset()` on sign-out is required (the reporter token opens one
 *          person's reports; without it a person signing in right after
 *          another on the same page can be linked to them). The wizard looks
 *          for the app's sign-out calls and warns when no Mushi `reset()` is
 *          near any of them. A heuristic: it reads source text, never runs it.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const SKIP = new Set(['node_modules', '.git', 'dist', 'build', '.next', '.expo', 'ios', 'android', 'coverage', '.turbo', 'out']);
const SOURCE = /\.(?:[cm]?[jt]sx?|vue|svelte)$/;
const SIGN_OUT = /\b(?:sign_?out|log_?out|SIGNED_OUT)\b\s*\(?/i;
const RESET = /\b\w*(?:mushi|sdk|instance)\w*(?:\(\))?\??\.reset\s*\(\s*\)|\bMushi\.reset\s*\(|\breset\w*Mushi\w*\s*\(|\bmushi\w*Reset\w*\s*\(/i;
/** Lines around a sign-out call where the reset counts as "near". */
const NEAR = 40;

/** @internal Exported for tests. Sign-out lines with no Mushi reset near them, as `file:line`. */
export function signOutsWithoutReset(files: ReadonlyArray<{ path: string; text: string }>): { signOuts: number; missing: string[] } {
  let signOuts = 0;
  const missing: string[] = [];
  for (const { path, text } of files) {
    const lines = text.split('\n');
    lines.forEach((line, i) => {
      if (!SIGN_OUT.test(line) || /^\s*(?:\/\/|\*|import\b)/.test(line)) return;
      signOuts++;
      const near = lines.slice(Math.max(0, i - NEAR), i + NEAR + 1).join('\n');
      if (!RESET.test(near)) missing.push(`${path}:${i + 1}`);
    });
  }
  return { signOuts, missing };
}

function sourceFiles(dir: string, root: string, out: Array<{ path: string; text: string }>): void {
  if (out.length >= 2000) return;
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return;
  }
  for (const name of names) {
    if (SKIP.has(name) || name.startsWith('.')) continue;
    const full = join(dir, name);
    let st;
    try {
      st = statSync(full);
    } catch {
      continue;
    }
    if (st.isDirectory()) sourceFiles(full, root, out);
    else if (SOURCE.test(name) && !/\.(?:test|spec)\./.test(name) && st.size < 512_000) {
      try {
        out.push({ path: relative(root, full).replace(/\\/g, '/'), text: readFileSync(full, 'utf8') });
      } catch {
        /* unreadable: skip */
      }
    }
  }
}

/** The wizard's warning, or null when every sign-out has a reset near it (or the app has none). */
export function signOutResetHint(cwd: string): string | null {
  const files: Array<{ path: string; text: string }> = [];
  sourceFiles(cwd, cwd, files);
  const { signOuts, missing } = signOutsWithoutReset(files);
  if (!signOuts || !missing.length) return null;
  return [
    'Call Mushi reset() when someone signs out. It is required: it starts the next person',
    'on this device with none of the last person\'s reports. No reset() found near:',
    ...missing.slice(0, 5).map((m) => `  ${m}`),
    ...(missing.length > 5 ? [`  …and ${missing.length - 5} more`] : []),
    'See https://kensaur.us/mushi-mushi/docs/security/what-leaves-the-browser#on-a-shared-browser',
  ].join('\n');
}
