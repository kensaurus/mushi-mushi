/**
 * FILE: packages/cli/src/sign-out-hint.ts
 * PURPOSE: `reset()` on sign-out is required (the reporter token opens one
 *          person's reports; without it a person signing in right after
 *          another on the same page can be linked to them). The wizard looks
 *          for the app's sign-out calls and warns when one is not covered by a
 *          Mushi `reset()`. A heuristic: it reads source text, never runs it.
 *
 *          What counts (2026-12-18, after 22 false alarms on one app):
 *          - only call sites: `signOut(`, `auth.signOut(`, `logout(` … with
 *            comments and string literals blanked first, so imports, icons
 *            (`<LogOut />`), type fields and "Sign out other devices" text are
 *            not calls, and a definition (`logout() {`, `logout(): void`) is not one;
 *          - not other SDKs' own sign-outs (RevenueCat, Google sign-in) nor a
 *            sign-out of the other sessions;
 *          - covered when a function around the call, or the app's own
 *            sign-out function it calls (anywhere in the app), calls reset,
 *            itself or through the app's own functions (`setMushiUser(null)`
 *            that calls `sdk.reset()`).
 */
import { readdirSync, readFileSync, type Dirent } from 'node:fs';
import { join, relative } from 'node:path';

const SKIP = new Set(['node_modules', '.git', 'dist', 'build', '.next', '.expo', 'ios', 'android', 'coverage', '.turbo', 'out']);
const SOURCE = /\.(?:[cm]?[jt]sx?|vue|svelte)$/;
const RESET = /\b\w*(?:mushi|sdk|instance)\w*(?:\(\))?\??\.reset\s*\(\s*\)|\bMushi\.reset\s*\(|\breset\w*Mushi\w*\s*\(|\bmushi\w*Reset\w*\s*\(/i;
/** A sign-out call: optional `a.b?.` path, then the name, then `(`. */
const CALL = /((?:[\w$]+\s*(?:\?\.|\.)\s*)*)\b(sign_?out|log_?out)\s*\(/gi;
/** Other SDKs' own sign-outs, which do not end the app's session. */
const THIRD_PARTY = /^(?:Purchases|GoogleAuth|GoogleSignin|GoogleSignIn)\??\.$/;
/** A function head whose body follows: `function x(…) {`, `x = (…) => {`, `x(…) {`, `x: async (…) => {`, `useCallback(async (…) => {`. */
const FN_NAME = /(?:\bfunction\s*\*?\s*([\w$]+)\s*$|\b([\w$]+)\s*[:=]\s*(?:useCallback\s*\(\s*)?(?:async\s*)?(?:function\b[^(]*)?$|\b([\w$]+)\s*$)/;
/** A file longer than this is generated or bundled code, not the app's own sign-out. */
const MAX_CHARS = 512_000;
/** Source files read at most; past this the wizard says so. */
const MAX_FILES = 2000;

type Source = { path: string; text: string };

/** @internal Exported for tests. `text` with comments and string literals blanked (newlines kept). */
export function stripCode(text: string): string {
  const out = text.split('');
  const blank = (from: number, to: number) => {
    for (let k = from; k < to; k++) if (out[k] !== '\n') out[k] = ' ';
  };
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    const next = text[i + 1];
    if (c === '/' && next === '/') {
      const end = text.indexOf('\n', i);
      const stop = end === -1 ? text.length : end;
      blank(i, stop);
      i = stop;
    } else if (c === '/' && next === '*') {
      const end = text.indexOf('*/', i + 2);
      const stop = end === -1 ? text.length : end + 2;
      blank(i, stop);
      i = stop;
    } else if (c === "'" || c === '"') {
      // A quote string ends at its quote or the line break, so a stray quote blanks one line at most.
      let j = i + 1;
      while (j < text.length && text[j] !== c && text[j] !== '\n') j += text[j] === '\\' ? 2 : 1;
      blank(i + 1, Math.min(j, text.length));
      i = j + 1;
    } else if (c === '`') {
      let j = i + 1;
      while (j < text.length && text[j] !== '`') j += text[j] === '\\' ? 2 : 1;
      blank(i + 1, Math.min(j, text.length));
      i = j + 1;
    } else {
      i++;
    }
  }
  return out.join('');
}

/** The script blocks of a .vue or .svelte file; the rest blanked. Other files whole. */
function scriptOnly(path: string, text: string): string {
  if (!/\.(?:vue|svelte)$/.test(path)) return text;
  const out = text.replace(/[^\n]/g, ' ').split('');
  for (const m of text.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script\b[^>]*>/gi)) {
    const start = (m.index ?? 0) + m[0].indexOf(m[1] ?? '');
    for (let k = 0; k < (m[1] ?? '').length; k++) out[start + k] = text[start + k]!;
  }
  return out.join('');
}

/** Index of the `)` or `}` closing the bracket at `open`, or -1. */
function closing(code: string, open: number): number {
  const pair: Record<string, string> = { '(': ')', '{': '}' };
  const want = pair[code[open]!];
  let depth = 0;
  for (let k = open; k < code.length; k++) {
    if (code[k] === code[open]) depth++;
    else if (code[k] === want && --depth === 0) return k;
  }
  return -1;
}

interface Body { name: string | null; start: number; end: number; resets: boolean; text: string }

/** Function bodies in a stripped file: every `{ … }` that follows a `(…)` head or `=>`. */
function functionBodies(code: string): Body[] {
  const bodies: Body[] = [];
  for (let k = 0; k < code.length; k++) {
    if (code[k] !== '{') continue;
    const before = code.slice(Math.max(0, k - 400), k);
    const arrow = /=>\s*$/.test(before);
    // `)` then an optional return type: `logout(): Promise<void> {`.
    const paren = /\)\s*(?::[^{};=]*)?$/.exec(before);
    if (!arrow && !paren) continue;
    const end = closing(code, k);
    if (end === -1) continue;
    // The head's name: find the `(` that opens the parameter list.
    const closeAt = arrow ? before.replace(/\s*=>\s*$/, '').length - 1 : paren!.index;
    let name: string | null = null;
    const headClose = k - before.length + closeAt;
    if (code[headClose] === ')') {
      let depth = 0;
      let open = -1;
      for (let q = headClose; q >= 0; q--) {
        if (code[q] === ')') depth++;
        else if (code[q] === '(' && --depth === 0) { open = q; break; }
      }
      if (open >= 0) {
        const m = FN_NAME.exec(code.slice(Math.max(0, open - 200), open));
        name = m ? (m[1] ?? m[2] ?? m[3] ?? null) : null;
        if (name && /^(?:if|for|while|switch|catch|return|async|await|function)$/.test(name)) name = null;
      }
    }
    const text = code.slice(k, end);
    bodies.push({ name, start: k, end, resets: RESET.test(text), text });
  }
  return bodies;
}

interface Call { file: string; line: number; name: string; bare: boolean; at: number }

/** `text` as a literal inside a RegExp. */
function escapeRe(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Mark every body that calls an app function which resets (directly or further down), up to 6 levels. */
function spreadResets(bodies: Body[]): Set<string> {
  const names = new Set<string>();
  for (const b of bodies) if (b.resets && b.name) names.add(b.name);
  for (let round = 0; round < 6; round++) {
    let grew = false;
    const called = names.size ? new RegExp(`(?:^|[^\\w$.])(?:${[...names].map(escapeRe).join('|')})\\s*\\(`) : null;
    if (!called) break;
    for (const b of bodies) {
      if (b.resets || !called.test(b.text)) continue;
      b.resets = true;
      if (b.name && !names.has(b.name)) { names.add(b.name); grew = true; }
    }
    if (!grew) break;
  }
  return names;
}

/** @internal Exported for tests. Sign-out calls with no Mushi reset covering them, as `file:line`. */
export function signOutsWithoutReset(files: ReadonlyArray<Source>): { signOuts: number; missing: string[] } {
  const found: Array<Call & { bodies: Body[] }> = [];
  const all: Body[] = [];
  for (const { path, text } of files) {
    const original = scriptOnly(path, text);
    const code = stripCode(original);
    const bodies = functionBodies(code);
    all.push(...bodies);
    for (const m of code.matchAll(CALL)) {
      const at = (m.index ?? 0) + m[1]!.length;
      const open = (m.index ?? 0) + m[0].length - 1;
      const close = closing(code, open);
      if (close === -1) continue;
      const after = code.slice(close + 1).match(/^\s*(\S{0,2})/)?.[1] ?? '';
      // A definition or a type signature, not a call.
      if (after.startsWith('{') || after.startsWith(':') || after.startsWith('=>')) continue;
      if (/\bfunction\s*\*?\s*$/.test(code.slice(Math.max(0, at - 20), at))) continue;
      const path_ = m[1]!.replace(/\s+/g, '');
      if (THIRD_PARTY.test(path_) || /(?:^|\.)(?:Purchases|GoogleAuth|GoogleSignin)\??\.$/.test(path_)) continue;
      // Signing out the other sessions or devices leaves this one signed in.
      const args = original.slice(open + 1, close);
      if (/\bothers?\b|other_?(?:devices|sessions)|\ball_?sessions\b|everywhere/i.test(args)) continue;
      const around = bodies.filter((b) => b.start < at && at < b.end);
      found.push({ file: path, line: code.slice(0, at).split('\n').length, name: m[2]!, bare: path_ === '' || path_ === 'this.', at, bodies: around });
    }
  }
  const resettingFunctions = spreadResets(all);
  const missing = found
    // Covered by a function around the call that resets, or a call of the app's own sign-out
    // function that resets, wherever it is defined.
    .filter((c) => !c.bodies.some((b) => b.resets) && !(c.bare && resettingFunctions.has(c.name)))
    .map((c) => `${c.file}:${c.line}`);
  return { signOuts: found.length, missing };
}

/**
 * @internal Exported for tests. The app's own source files under `dir`, at most MAX_FILES (`out.full`
 * says the limit was reached). The entry types come from the directory read itself, so no file is
 * looked at twice (no stat before the read); a symlink is never followed, and a file is read once and
 * dropped when it is longer than MAX_CHARS.
 */
export function sourceFiles(dir: string, root: string, out: Source[] & { full?: boolean }): void {
  if (out.full) return;
  let entries: Dirent[];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (out.full) return;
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
      if (out.length >= MAX_FILES) {
        out.full = true;
        return;
      }
      out.push({ path: relative(root, full).replace(/\\/g, '/'), text });
    }
  }
}

/**
 * The wizard's warning (null when every sign-out is covered, or the app has none) and a note when
 * only the first MAX_FILES source files were read.
 */
export function signOutResetHint(cwd: string): { warning: string | null; note: string | null } {
  const files: Source[] & { full?: boolean } = [];
  sourceFiles(cwd, cwd, files);
  const note = files.full ? `The sign-out check read the first ${MAX_FILES.toLocaleString('en-US')} source files only.` : null;
  const { signOuts, missing } = signOutsWithoutReset(files);
  if (!signOuts || !missing.length) return { warning: null, note };
  return {
    warning: [
      'Call Mushi reset() when someone signs out. It is required: it starts the next person',
      'on this device with none of the last person\'s reports. No reset() found for:',
      ...missing.slice(0, 5).map((m) => `  ${m}`),
      ...(missing.length > 5 ? [`  …and ${missing.length - 5} more`] : []),
      'See https://kensaur.us/mushi-mushi/docs/security/what-leaves-the-browser#on-a-shared-browser',
    ].join('\n'),
    note,
  };
}
