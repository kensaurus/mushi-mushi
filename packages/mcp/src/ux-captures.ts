// SPDX-License-Identifier: MIT
/**
 * FILE: packages/mcp/src/ux-captures.ts
 * PURPOSE: The stdio side of `upload_ux_captures` (ADR 0073): read a folder of
 *          screenshots in the scorecard's capture layout and turn it into the
 *          pages POST /v1/ux/captures takes. This server cannot depend on
 *          @mushi-mushi/ux (it ships Playwright), so it reads facts.json as
 *          given and fills the rest with "not measured"; `mushi-ux upload`
 *          also reads an Android window.xml or a Maestro hierarchy.json for
 *          the screen's text.
 *
 *   <dir>/pages/<screen>/settled.png   required (or early.png)
 *   <dir>/pages/<screen>/early.png     optional
 *   <dir>/pages/<screen>/facts.json    optional, with any of the page facts
 */

import { closeSync, existsSync, fstatSync, lstatSync, openSync, readdirSync, readFileSync, readSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';
import { createHash } from 'node:crypto';

const UX_CAPTURE_MAX_PAGES = 60;
const UX_CAPTURE_MAX_PNG_BYTES = 8 * 1024 * 1024;

interface CapturePage {
  folder: string;
  facts: Record<string, unknown> & { key: string; path: string; viewport: { width: number; height: number } };
  shots: Array<'early' | 'settled'>;
  /** First 16 hex of the settled picture's sha256, sent as shot_hash: an identical picture keeps its score. */
  shotHash: string | null;
}

const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** A file's size and first 32 bytes, read through one descriptor so both describe the same file. */
function sizeAndHead(file: string): { size: number; head: Uint8Array } {
  const fd = openSync(file, 'r');
  try {
    const head = Buffer.alloc(32);
    const n = readSync(fd, head, 0, 32, 0);
    return { size: fstatSync(fd).size, head: head.subarray(0, n) };
  } finally {
    closeSync(fd);
  }
}

/** Width and height from a PNG's header, or null when it is not a PNG. @internal Exported for tests. */
export function pngDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.length < 24 || PNG_SIG.some((b, i) => bytes[i] !== b)) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = view.getUint32(16);
  const height = view.getUint32(20);
  return width > 0 && height > 0 ? { width, height } : null;
}

const clampDim = (n: number) => Math.max(200, Math.min(4000, Math.round(n)));

/**
 * A screen's key as the server stores it (the server's scorecardPageKey): a
 * leading `/`, no trailing slash or hash, only view-like query params. Sending
 * keys in this form keeps the upload URLs the server answers with matched to
 * their screens. @internal Exported for tests.
 */
export function pageKeyOf(raw: string): string {
  const noHash = raw.split('#')[0] ?? '';
  const q = noHash.indexOf('?');
  let pathname = q < 0 ? noHash : noHash.slice(0, q);
  while (pathname.endsWith('/')) pathname = pathname.slice(0, -1);
  if (!pathname.startsWith('/')) pathname = `/${pathname}`;
  if (q < 0) return pathname;
  const kept = noHash
    .slice(q + 1)
    .split('&')
    .map((part) => part.split('='))
    .filter(([name, value]) => ['view', 'tab', 'section', 'panel', 'mode'].includes(name ?? '') && value)
    .map(([name, value]) => `${name}=${value}`)
    .sort();
  return kept.length ? `${pathname}?${kept.join('&')}` : pathname;
}

function pathFor(name: string): string {
  const slug = name.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).join('-');
  return `/${slug || 'screen'}`.slice(0, 500);
}

/**
 * A captures folder can come from a downloaded repo or a CI artifact, and what is in it is uploaded. A link
 * that leads out of it would upload another file of this computer, so it is refused (issue 1660).
 */
function refuseLinksOut(dir: string): void {
  const home = realpathSync(dir);
  const look = (file: string): void => {
    if (!lstatSync(file).isSymbolicLink() || !existsSync(file)) return;
    const to = relative(home, realpathSync(file));
    if (to.split(sep)[0] === '..' || isAbsolute(to)) throw new Error(`${file} is a link to a place outside ${dir}, so nothing was sent. Put the file itself there.`);
  };
  const root = join(dir, 'pages');
  for (const own of ['pages', 'build.json', 'coverage.json']) if (existsSync(join(dir, own))) look(join(dir, own));
  for (const name of readdirSync(root)) {
    const folder = join(root, name);
    look(folder);
    if (existsSync(folder) && statSync(folder).isDirectory()) for (const file of readdirSync(folder)) look(join(folder, file));
  }
}

/** The screens under `<dir>/pages`, checked; throws with a plain message on one that cannot be uploaded. */
export function readCapturePages(dir: string): CapturePage[] {
  const root = join(dir, 'pages');
  if (!existsSync(root)) throw new Error(`No ${root} folder: put each screen in <dir>/pages/<screen>/settled.png.`);
  refuseLinksOut(dir);
  const out: CapturePage[] = [];
  const nameKeys: string[] = [];
  for (const name of readdirSync(root).sort()) {
    const folder = join(root, name);
    if (!statSync(folder).isDirectory()) continue;
    const shots = (['early', 'settled'] as const).filter((s) => existsSync(join(folder, `${s}.png`)));
    if (!shots.length) continue;
    let dims: { width: number; height: number } | null = null;
    for (const s of shots) {
      const file = join(folder, `${s}.png`);
      const { size, head } = sizeAndHead(file);
      if (size > UX_CAPTURE_MAX_PNG_BYTES) throw new Error(`${file} is over 8 MB.`);
      const d = pngDimensions(head);
      if (!d) throw new Error(`${file} is not a PNG.`);
      dims = d;
    }
    let given: Record<string, unknown> = {};
    const factsFile = join(folder, 'facts.json');
    if (existsSync(factsFile)) {
      try {
        given = JSON.parse(readFileSync(factsFile, 'utf8')) as Record<string, unknown>;
      } catch {
        throw new Error(`${factsFile} is not valid JSON.`);
      }
    }
    const path = typeof given.path === 'string' && given.path.startsWith('/') ? given.path : pathFor(typeof given.key === 'string' ? given.key : name);
    // The path is the screen's identity when facts.json gives one; "01-home" is a name, not a path.
    const key = pageKeyOf(typeof given.path === 'string' && given.path.startsWith('/') ? path : typeof given.key === 'string' && given.key ? given.key : path);
    nameKeys.push(pageKeyOf(typeof given.key === 'string' && given.key ? given.key : pathFor(name)));
    const gv = given.viewport as { width?: unknown; height?: unknown } | undefined;
    const viewport =
      gv && typeof gv.width === 'number' && typeof gv.height === 'number'
        ? { width: clampDim(gv.width), height: clampDim(gv.height) }
        : dims
          ? { width: clampDim(dims.width), height: clampDim(dims.height) }
          : { width: 390, height: 844 };
    const label = typeof given.label === 'string' && given.label ? given.label : name.replace(/[-_]+/g, ' ');
    const settled = join(folder, shots.includes('settled') ? 'settled.png' : 'early.png');
    out.push({
      folder,
      shots: [...shots],
      shotHash: createHash('sha256').update(readFileSync(settled)).digest('hex').slice(0, 16),
      facts: {
        title: label,
        headings: [],
        text: '',
        controls: [],
        settleMs: null,
        axe: null,
        overflowX: false,
        consoleErrors: 0,
        cls: 0,
        ...given,
        key,
        path,
        label,
        viewport,
      },
    });
  }
  // Screens that share a path (facts.json says "/" on every screen) are keyed by their own names.
  const byKey = new Map<string, number>();
  for (const p of out) byKey.set(p.facts.key, (byKey.get(p.facts.key) ?? 0) + 1);
  out.forEach((p, i) => {
    if ((byKey.get(p.facts.key) ?? 0) > 1) p.facts = { ...p.facts, key: nameKeys[i]! };
  });
  if (!out.length) throw new Error(`No screenshots in ${root}.`);
  if (out.length > UX_CAPTURE_MAX_PAGES) throw new Error(`${out.length} screens; one upload takes at most ${UX_CAPTURE_MAX_PAGES}.`);
  return out;
}

const BUILD_LIMITS = { appVersion: 40, buildNumber: 40, otaId: 80, commitSha: 40, envUrl: 500, capturedAt: 40, osVersion: 60, deviceModel: 120 } as const;

/**
 * Which build a capture folder shows: `<dir>/build.json`, which the capture
 * templates write. Only one-line values within the server's limits go out (a
 * stray value is left out, never sent to be refused); a commit must be hex.
 */
export function readCaptureBuild(dir: string): Record<string, string> {
  const file = join(dir, 'build.json');
  if (!existsSync(file)) return {};
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
  } catch {
    throw new Error(`${file} is not valid JSON.`);
  }
  const out: Record<string, string> = {};
  for (const [k, max] of Object.entries(BUILD_LIMITS)) {
    const v = raw?.[k];
    const t = typeof v === 'number' && Number.isFinite(v) ? String(v) : typeof v === 'string' ? v.trim() : '';
    if (!t || t.length > max || [...t].some((ch) => ch.charCodeAt(0) < 32)) continue;
    if (k === 'commitSha' && !/^[0-9a-f]{7,40}$/i.test(t)) continue;
    if (k === 'envUrl' && !/^https?:/i.test(t)) continue;
    if (k === 'capturedAt' && Number.isNaN(Date.parse(t))) continue;
    out[k] = k === 'commitSha' ? t.toLowerCase() : t;
  }
  return out;
}

/**
 * The run's headline as the Screens page shows it (the server's
 * ux-scorecard-stats): the typical score (the median, a whole number, never
 * the mean, which one broken screen drags down) and how many screens fall in
 * each band. @internal Exported for tests.
 */
export function scoreSummary(overalls: readonly number[]): { typical: number | null; bands: { needsWork: number; ok: number; good: number } } {
  const sorted = [...overalls].sort((a, b) => a - b);
  return {
    typical: sorted.length ? (sorted[Math.floor((sorted.length - 1) / 2)] ?? null) : null,
    bands: { needsWork: sorted.filter((n) => n <= 4).length, ok: sorted.filter((n) => n >= 5 && n <= 6).length, good: sorted.filter((n) => n >= 7).length },
  };
}
