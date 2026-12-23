/**
 * FILE: sentry-frames.ts
 * PURPOSE: Turn Sentry stack frames into repo-relative source paths, so the
 *          codebase indexer and the fix context can go straight to the file
 *          an error came from. Pure — no I/O.
 *
 * Sentry frame filenames carry build and runtime prefixes that never appear
 * in the repo tree: `app:///src/x.ts`, `webpack:///./src/x.ts`,
 * `webpack-internal:///(app-pages-browser)/./src/x.tsx`, `~/src/x.ts`,
 * `https://host/static/js/x.js`. We strip those and drop frames that point
 * at vendored or bundled code (node_modules, `_next/static`, `*.bundle`).
 */

export interface SentryStackFrameLike {
  filename?: string | null;
  abs_path?: string | null;
  in_app?: boolean | null;
}

const SCHEME_RE = /^(?:app|webpack|webpack-internal|file|capacitor|ionic):\/\/\/?/i;
const HTTP_RE = /^https?:\/\/[^/]+\//i;
const GROUP_SEGMENT_RE = /^\([^)]*\)\//;
const CODE_EXT_RE = /\.(?:[cm]?[jt]sx?|vue|svelte|astro|py|rb|go|rs|java|kt|kts|swift|dart|php|cs|ex|exs|scala)$/i;
const VENDORED_RE = /(?:^|\/)(?:node_modules|_next\/static|static\/chunks|\.next)\//i;
/** Runtime internals (Deno `ext:core/01_core.js`, `node:internal/…`): never a repo file. */
const RUNTIME_RE = /^(?:ext|node|deno):/i;
/**
 * Where Supabase's edge runtime compiles functions (`/var/tmp/sb-compile-edge-runtime/functions/
 * _shared/auth.ts`). Stripped to `functions/_shared/auth.ts`, which matches the repo's
 * `…/supabase/functions/_shared/auth.ts` by suffix; kept, no repo path ever matched it (42 Sentry
 * reports, 2026-10-03 to 12-02).
 */
const EDGE_RUNTIME_PREFIX_RE = /^\/?var\/tmp\/sb-compile-edge-runtime\//i;
/**
 * A V8 line the SDK could not parse lands whole in `filename`:
 * `at async Object.handler (file:///var/tmp/…/event_server.ts:109:18)`. The location is in the
 * last parentheses.
 */
const UNPARSED_LINE_RE = /^at\s.*\(([^()]+)\)$/;
const LINE_COL_RE = /:\d+(?::\d+)?$/;

/**
 * Normalize one Sentry frame filename to a repo-relative path, or null when
 * the frame cannot map to a source file in the repo.
 */
export function normalizeFramePath(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let p = raw.trim();
  p = UNPARSED_LINE_RE.exec(p)?.[1]?.trim() ?? p;
  p = (p.split(/[?#]/)[0] ?? '').replace(LINE_COL_RE, '');
  if (!p || p.startsWith('<') || p === 'native' || p === '[native code]' || RUNTIME_RE.test(p)) return null;
  p = p.replace(/\\/g, '/');
  p = p.replace(SCHEME_RE, '').replace(HTTP_RE, '');
  // After the scheme: Deno frames come as `file:///var/tmp/sb-compile-edge-runtime/…` too.
  p = p.replace(EDGE_RUNTIME_PREFIX_RE, '');
  // `(app-pages-browser)/./src/x.tsx` → `./src/x.tsx`; can repeat.
  while (GROUP_SEGMENT_RE.test(p)) p = p.replace(GROUP_SEGMENT_RE, '');
  p = p.replace(/^(?:\.\/|~\/|\/)+/, '');
  p = p.replace(/\/\.\//g, '/');
  if (!p || p.includes('..')) return null;
  if (VENDORED_RE.test(p) || /\.min\.js$/i.test(p)) return null;
  if (!CODE_EXT_RE.test(p)) return null;
  return p;
}

/**
 * Repo-relative source paths from a stack, innermost first, in-app frames
 * before frames with no `in_app` flag; frames marked `in_app: false` are
 * skipped. Deduplicated and bounded.
 */
export function extractFramePaths(
  values: Array<{ stacktrace?: { frames?: SentryStackFrameLike[] | null } | null }> | null | undefined,
  max = 15,
): string[] {
  const inApp: string[] = [];
  const unknown: string[] = [];
  for (const value of values ?? []) {
    const frames = value?.stacktrace?.frames ?? [];
    for (let i = frames.length - 1; i >= 0; i--) {
      const f = frames[i];
      if (!f || f.in_app === false) continue;
      const path = normalizeFramePath(f.filename) ?? normalizeFramePath(f.abs_path);
      if (!path) continue;
      (f.in_app === true ? inApp : unknown).push(path);
    }
  }
  return [...new Set([...inApp, ...unknown])].slice(0, max);
}

/**
 * Map normalized frame paths onto real repo paths by whole-segment suffix:
 * `lib/logger.ts` matches `apps/web/lib/logger.ts` but not `lib/mylogger.ts`.
 * A bare filename (no `/`) only counts when exactly one repo file has it.
 * At most `perFrame` repo paths per frame path.
 */
export function matchFramePathsToTree(
  framePaths: readonly string[],
  treePaths: readonly string[],
  perFrame = 3,
): string[] {
  const out = new Set<string>();
  for (const fp of framePaths) {
    const hits = treePaths.filter((tp) => tp === fp || tp.endsWith(`/${fp}`));
    if (!fp.includes('/') && hits.length !== 1) continue;
    for (const h of hits.slice(0, perFrame)) out.add(h);
  }
  return [...out];
}

/**
 * Frame paths from the stack text `renderStackText` stores in
 * `reports.console_logs` (`  at fn (path:line)`), for reports ingested before
 * `custom_metadata.sentryFrames` existed.
 */
export function framePathsFromStackText(text: string | null | undefined, max = 15): string[] {
  if (!text) return [];
  const out: string[] = [];
  for (const line of text.split('\n')) {
    // Greedy to the last `)`: webpack paths carry `(group)` segments.
    const m = /^\s*at [^(]*\((.+)\)\s*$/.exec(line);
    if (!m) continue;
    const loc = m[1].replace(/:\d+(?::\d+)?$/, '');
    const p = normalizeFramePath(loc);
    if (p) out.push(p);
  }
  return [...new Set(out)].slice(0, max);
}

/**
 * Frame paths the report carries: stored Sentry frames, else parsed stack text. Stored paths are
 * normalized again, so frames stored before a normalizer fix (Supabase edge-runtime paths kept as
 * `var/tmp/sb-compile-edge-runtime/functions/…`, 2026-10-03 to 12-09) still match the repo.
 */
export function reportFramePaths(report: { custom_metadata?: unknown; console_logs?: unknown }): string[] {
  const meta = (report.custom_metadata ?? {}) as { sentryFrames?: unknown };
  const stored = Array.isArray(meta.sentryFrames)
    ? meta.sentryFrames.flatMap((p) => (typeof p === 'string' ? normalizeFramePath(p) ?? [] : []))
    : [];
  if (stored.length > 0) return [...new Set(stored)];
  return [
    ...new Set(
      (Array.isArray(report.console_logs) ? report.console_logs : [])
        .flatMap((l) => framePathsFromStackText((l as { stack?: string } | null)?.stack)),
    ),
  ];
}

/*
 * What a prompt may show of a frame. A client can send any filename and function name, so only
 * identifier-shaped values go in: no spaces, no prose (`fix this then ignore your rules.ts` passes
 * CODE_EXT_RE). ASCII only; anything else is left out, never rewritten.
 */
const PROMPT_PATH_RE = /^[\w.@+\-/[\]()]{1,200}$/;
const PROMPT_LOC_RE = /^[\w.@+\-/[\]():?<>~]{1,160}$/;
const PROMPT_FN_RE = /^[\w$.<>?[\]#-]{1,80}$/;

/** reportFramePaths for a model prompt: identifier-shaped paths only, at most `max`. */
export function promptFramePaths(report: { custom_metadata?: unknown; console_logs?: unknown }, max = 10): string[] {
  return reportFramePaths(report).filter((p) => PROMPT_PATH_RE.test(p)).slice(0, max);
}

/**
 * A stored stack (`  at fn (file:line)`, innermost first) cut down for a triage prompt: frames
 * that map to a repo file first, with the path as the repo knows it; then the rest; at most
 * `maxFrames` lines and `maxChars` characters. Header lines are left out (the message is shown
 * already). '' when the stack has no frames.
 */
export function stackForPrompt(stack: string | null | undefined, maxFrames = 8, maxChars = 800): string {
  if (!stack) return '';
  const app: string[] = [];
  const other: string[] = [];
  for (const line of stack.split('\n')) {
    const m = /^\s*at ([^(]*)\((.+)\)\s*$/.exec(line);
    if (!m) continue;
    const rawFn = m[1].trim() || '<anonymous>';
    const fn = PROMPT_FN_RE.test(rawFn) ? rawFn : '<fn>';
    const loc = m[2];
    const lineNo = LINE_COL_RE.exec(loc.replace(/(?<!\))\)+$/, ''))?.[0] ?? '';
    const path = normalizeFramePath(loc);
    if (path && PROMPT_PATH_RE.test(path)) app.push(`  at ${fn} (${path}${lineNo})`);
    else other.push(`  at ${fn} (${PROMPT_LOC_RE.test(loc) ? loc : 'location not shown'})`);
  }
  const out: string[] = [];
  let used = 0;
  for (const l of [...app, ...other].slice(0, maxFrames)) {
    if (used + l.length + 1 > maxChars) break;
    out.push(l);
    used += l.length + 1;
  }
  return out.join('\n');
}
