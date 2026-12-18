/**
 * FILE: packages/cli/src/sign-out-hint.ts
 * PURPOSE: `reset()` on sign-out is required (the reporter token opens one
 *          person's reports; without it a person signing in right after
 *          another on the same page can be linked to them). The wizard looks
 *          for the app's sign-out calls and warns when no Mushi `reset()` is
 *          near any of them. A heuristic: it reads source text, never runs it.
 */
import { readdirSync, readFileSync, type Dirent } from 'node:fs';
import { join, relative } from 'node:path';

const SKIP = new Set(['node_modules', '.git', 'dist', 'build', '.next', '.expo', 'ios', 'android', 'coverage', '.turbo', 'out']);
const SOURCE = /\.(?:[cm]?[jt]sx?|vue|svelte)$/;
const SIGN_OUT = /\b(?:sign_?out|log_?out|SIGNED_OUT)\b\s*\(?/i;
const RESET = /\b\w*(?:mushi|sdk|instance)\w*(?:\(\))?\??\.reset\s*\(\s*\)|\bMushi\.reset\s*\(|\breset\w*Mushi\w*\s*\(|\bmushi\w*Reset\w*\s*\(/i;
/** Lines around a sign-out call where the reset counts as "near". */
const NEAR = 40;
/** A file longer than this is generated or bundled code, not the app's own sign-out. */
const MAX_CHARS = 512_000;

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

/**
 * @internal Exported for tests. The app's own source files under `dir`. The entry types come from
 * the directory read itself, so no file is looked at twice (no stat before the read); a symlink is
 * never followed, and a file is read once and dropped when it is longer than MAX_CHARS.
 */
export function sourceFiles(dir: string, root: string, out: Array<{ path: string; text: string }>): void {
  if (out.length >= 2000) return;
  let entries: Dirent[];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const name = entry.name;
    if (SKIP.has(name) || name.startsWith('.') || entry.isSymbolicLink()) continue;
    const full = join(dir, name);
    if (entry.isDirectory()) sourceFiles(full, root, out);
    else if (entry.isFile() && SOURCE.test(name) && !/\.(?:test|spec)\./.test(name)) {
      let text: string;
      try {
        text = readFileSync(full, 'utf8');
      } catch {
        continue; // unreadable: skip
      }
      if (text.length > MAX_CHARS) continue;
      out.push({ path: relative(root, full).replace(/\\/g, '/'), text });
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
