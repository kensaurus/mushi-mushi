#!/usr/bin/env node
/**
 * check-workflow-cost: fail CI when a GitHub Actions workflow breaks the
 * estate's cost rules (see docs/ci-cost.md). Zero new dependencies: it parses
 * YAML with whichever of `yaml` / `js-yaml` the repo already has installed.
 *
 * Rules (id: what fails):
 *   concurrency  a workflow triggered by push / pull_request has no top-level
 *                `concurrency:` and at least one job without its own.
 *   timeout      a job that runs on a runner has no `timeout-minutes`.
 *   retention    an `actions/upload-artifact` step has no `retention-days`, or
 *                keeps artifacts longer than 14 days.
 *   macos        a macOS job (`macos-*`, or an Xcode image label such as
 *                `xcode-27`) in a workflow triggered by push / pull_request
 *                runs without an `if:` gate (macOS bills ~10x Linux).
 *   schedule     a cron fires more than once a day.
 *   larger       (public repositories only, "public": true) a job names anything but a standard
 *                GitHub-hosted label: larger runners bill even on a public repository.
 *   hosted       a Linux/Windows job runs on a GitHub-hosted runner instead of
 *                `vars.LINUX_RUNNER` (or `vars.DEPLOY_RUNNER`), or falls back to
 *                one on pushes to main. Only Dependabot may fall back.
 *
 * Existing exceptions live in `.github/ci-cost.json`:
 *   { "allow": [ { "file": "deploy.yml", "rule": "timeout", "job": "deploy",
 *                  "reason": "why this is fine" } ] }
 * Entries that no longer match anything are reported so the list shrinks.
 *
 * Usage: node scripts/check-workflow-cost.mjs [--dir .github/workflows] [--json]
 */
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, basename, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const argValue = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const dir = argValue('dir', '.github/workflows');
const configPath = argValue('config', '.github/ci-cost.json');
const asJson = args.includes('--json');
const MAX_RETENTION_DAYS = 14;

// The root manifest declares no YAML parser; packages/server does (`yaml`), and pnpm does not
// hoist it to the root, so resolve from there as well.
const YAML_BASES = ['package.json', 'packages/server/package.json'];

function loadYamlParser() {
  for (const base of YAML_BASES) {
    const req = createRequire(join(process.cwd(), base));
    for (const name of ['yaml', 'js-yaml']) {
      try {
        const mod = req(name);
        if (name === 'yaml' && typeof mod.parse === 'function') return (s) => mod.parse(s);
        if (name === 'js-yaml' && typeof mod.load === 'function') return (s) => mod.load(s);
      } catch {
        /* try the next one */
      }
    }
  }
  console.error('check-workflow-cost: neither `yaml` nor `js-yaml` is installed; run after `npm ci` / `pnpm install`.');
  process.exit(2);
}

/** Normalise `on:` (string | array | map) to a list of event names. */
export function eventsOf(wf) {
  // js-yaml reads a bare `on:` key as boolean true in YAML 1.1 mode.
  const on = wf.on ?? wf[true];
  if (!on) return [];
  if (typeof on === 'string') return [on];
  if (Array.isArray(on)) return on.map(String);
  return Object.keys(on);
}

function cronsOf(wf) {
  const on = wf.on ?? wf[true];
  if (!on || typeof on !== 'object' || Array.isArray(on) || !on.schedule) return [];
  return (Array.isArray(on.schedule) ? on.schedule : [on.schedule]).map((s) => String(s?.cron ?? '')).filter(Boolean);
}

/** Expand one cron field to its set of values in [lo, hi] (`*`, lists, ranges, steps). */
function expandField(field, lo, hi) {
  const out = new Set();
  for (const part of String(field).split(',')) {
    const [range, stepText] = part.split('/');
    const step = stepText === undefined ? 1 : Number(stepText);
    if (!Number.isInteger(step) || step < 1) return null;
    let from;
    let to;
    if (range === '*') [from, to] = [lo, hi];
    else if (range.includes('-')) [from, to] = range.split('-').map(Number);
    else {
      from = Number(range);
      to = stepText === undefined ? from : hi;
    }
    if (!Number.isInteger(from) || !Number.isInteger(to)) return null;
    for (let v = from; v <= to; v += step) out.add(v);
  }
  return out;
}

/** How many times a 5-field cron fires on a day it runs (minutes x hours). */
export function firesPerDay(cron) {
  const [minute, hour] = cron.trim().split(/\s+/);
  if (minute === undefined || hour === undefined) return 0;
  const minutes = expandField(minute, 0, 59);
  const hours = expandField(hour, 0, 23);
  // An unparseable field is treated as "many": the guard errs toward a finding.
  if (!minutes || !hours) return Infinity;
  return minutes.size * hours.size;
}

/** True when a 5-field cron fires more than once per day. */
export function moreThanDaily(cron) {
  return firesPerDay(cron) > 1;
}

function runsOnText(job) {
  const r = job['runs-on'];
  if (r == null) return '';
  if (typeof r === 'string') return r;
  if (Array.isArray(r)) return r.join(',');
  if (typeof r === 'object') return JSON.stringify(r);
  return String(r);
}

/**
 * True for GitHub's macOS images: `macos-*`, and the Xcode-named labels
 * (`xcode-27`), which are macOS images too.
 */
export function isMacRunner(runsOn) {
  return /macos|\bxcode-\d/.test(String(runsOn ?? '').toLowerCase());
}

/**
 * From 2026-11-01 every Linux job runs on the owner's own runners (free); a
 * GitHub-hosted Linux/Windows runner bills per minute. A job may fall back to
 * GitHub only for Dependabot (its PRs get no secrets and must not run untrusted
 * install scripts on the owner's PC). Returns why `runs-on` breaks that, or null.
 * macOS has its own rule (release-intent `if:` gate).
 */
function hostedRunnerProblem(runsOn) {
  if (!runsOn || isMacRunner(runsOn)) return null;
  if (!/ubuntu|windows/.test(runsOn)) return null; // a self-hosted label
  const usesOwnRunner = /vars\.(linux_runner|deploy_runner)/.test(runsOn);
  if (!usesOwnRunner) return `runs on a GitHub-hosted runner (${runsOn}) — use \${{ vars.LINUX_RUNNER }} (docs/ci-cost.md)`;
  if (runsOn.includes('refs/heads/main')) return 'pushes to main fall back to a GitHub-hosted runner — drop the github.ref clause';
  return null;
}

/**
 * GitHub's standard hosted labels. On a public repository these bill nothing; any other label (a
 * larger runner such as `*-large`, `*-xlarge` or `*-16core`, a custom group, or an expression) can
 * still bill, so a public repository's jobs must name one of these.
 */
const STANDARD_HOSTED = /^(ubuntu-(latest|slim|\d{2}\.\d{2})(-arm)?|windows-(latest|\d{4}|11-arm)(-arm)?|macos-(latest|\d{2})(-intel)?)$/;

/** Why `runs-on` is not a standard hosted label, or null. Used only for a public repository. */
export function largerRunnerProblem(job) {
  const r = job['runs-on'];
  if (typeof r !== 'string') return `runs-on is ${JSON.stringify(r)}: a runner group or label list can be a billed larger runner; name one standard label`;
  if (!STANDARD_HOSTED.test(r.trim())) return `runs-on "${r}" is not a standard GitHub-hosted label: larger runners bill even on a public repository`;
  return null;
}

/**
 * opts.publicRepo: the repository is public (verified in main). Standard hosted runners, macOS
 * included, bill nothing there, so `hosted` and `macos` do not apply; `larger` does instead.
 */
export function checkWorkflow(file, wf, opts = {}) {
  const findings = [];
  const add = (rule, job, message) => findings.push({ file, rule, job: job ?? null, message });
  if (!wf || typeof wf !== 'object') return findings;
  const events = eventsOf(wf);
  const codeTriggered = events.includes('push') || events.includes('pull_request') || events.includes('pull_request_target');
  const jobs = wf.jobs && typeof wf.jobs === 'object' ? wf.jobs : {};

  if (codeTriggered && !wf.concurrency) {
    const bare = Object.entries(jobs).filter(([, j]) => j && !j.uses && !j.concurrency).map(([id]) => id);
    if (bare.length) add('concurrency', null, `triggered by ${events.filter((e) => /push|pull_request/.test(e)).join('/')} with no concurrency group (jobs: ${bare.join(', ')})`);
  }

  for (const [id, job] of Object.entries(jobs)) {
    if (!job || typeof job !== 'object') continue;
    if (job.uses) continue; // reusable workflow: its own jobs carry the rules
    if (job['timeout-minutes'] == null) add('timeout', id, 'job has no timeout-minutes (a hung job bills up to 6 h)');
    const runsOn = runsOnText(job).toLowerCase();
    if (opts.publicRepo) {
      const larger = largerRunnerProblem(job);
      if (larger) add('larger', id, larger);
    } else {
      if (codeTriggered && isMacRunner(runsOn) && !job.if) add('macos', id, `macOS job (${runsOnText(job)}) runs on every push/PR with no if: gate`);
      const hosted = hostedRunnerProblem(runsOn);
      if (hosted) add('hosted', id, hosted);
    }
    for (const step of Array.isArray(job.steps) ? job.steps : []) {
      if (!step || typeof step.uses !== 'string' || !/^actions\/upload-artifact@/.test(step.uses)) continue;
      const days = step.with?.['retention-days'];
      const n = Number(days);
      if (days == null) add('retention', id, `upload-artifact "${step.name ?? step.with?.name ?? ''}" has no retention-days (default 90)`);
      else if (Number.isFinite(n) && n > MAX_RETENTION_DAYS) add('retention', id, `upload-artifact "${step.name ?? step.with?.name ?? ''}" keeps ${n} days (max ${MAX_RETENTION_DAYS})`);
    }
  }

  for (const cron of cronsOf(wf)) {
    if (moreThanDaily(cron)) add('schedule', null, `cron "${cron}" fires more than once a day`);
  }
  return findings;
}

export function applyAllowlist(findings, allow) {
  const used = new Set();
  const remaining = findings.filter((f) => {
    const i = allow.findIndex((a) => a.file === f.file && a.rule === f.rule && (a.job ?? null) === (f.job ?? null));
    if (i >= 0) {
      used.add(i);
      return false;
    }
    return true;
  });
  const stale = allow.filter((_, i) => !used.has(i));
  return { remaining, stale };
}

/** owner/repo of this checkout: GITHUB_REPOSITORY in CI, else the origin remote. */
function repoSlug() {
  if (process.env.GITHUB_REPOSITORY) return process.env.GITHUB_REPOSITORY;
  try {
    const url = execFileSync('git', ['remote', 'get-url', 'origin'], { encoding: 'utf8' }).trim();
    return /github\.com[:/]([^/]+\/[^/]+?)(\.git)?$/.exec(url)?.[1] ?? null;
  } catch {
    return null;
  }
}

/**
 * Asks GitHub whether the repository is public. Anything but a clear "public" (private, internal,
 * an error, no answer, no slug) is not public: `"public": true` copied into a private repository's
 * config must never switch the billing rules off.
 */
async function repoIsPublic() {
  const slug = repoSlug();
  if (!slug) return { ok: false, why: 'could not tell which GitHub repository this is' };
  const headers = { Accept: 'application/vnd.github+json', 'User-Agent': 'check-workflow-cost' };
  if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  try {
    const res = await fetch(`https://api.github.com/repos/${slug}`, { headers, signal: AbortSignal.timeout(15000) });
    const j = await res.json().catch(() => ({}));
    if (res.ok && j.private === false && j.visibility === 'public') return { ok: true };
    return { ok: false, why: `GitHub answered ${res.status} for ${slug} (visibility ${j.visibility ?? 'unknown'})` };
  } catch (e) {
    return { ok: false, why: `GitHub did not answer for ${slug} (${String(e.message).split('\n')[0]})` };
  }
}

async function main() {
  if (!existsSync(dir)) {
    console.log(`check-workflow-cost: no ${dir}; nothing to check.`);
    return;
  }
  const config = existsSync(configPath) ? JSON.parse(readFileSync(configPath, 'utf8')) : { allow: [] };
  let publicRepo = false;
  if (config.public === true) {
    const v = await repoIsPublic();
    if (!v.ok) {
      console.error(`check-workflow-cost: ${configPath} says "public": true, but ${v.why}. Failing closed (docs/ci-cost.md).`);
      process.exit(2);
    }
    publicRepo = true;
  }
  const parse = loadYamlParser();
  const files = readdirSync(dir).filter((f) => /\.ya?ml$/.test(f)).sort();
  const findings = [];
  for (const f of files) {
    let wf;
    try {
      wf = parse(readFileSync(join(dir, f), 'utf8'));
    } catch (e) {
      findings.push({ file: f, rule: 'parse', job: null, message: `YAML parse error: ${String(e.message).split('\n')[0]}` });
      continue;
    }
    findings.push(...checkWorkflow(basename(f), wf, { publicRepo }));
  }
  const { remaining, stale } = applyAllowlist(findings, config.allow ?? []);
  if (asJson) {
    console.log(JSON.stringify({ files: files.length, findings, remaining, stale }, null, 2));
  } else {
    for (const f of remaining) console.log(`✖ ${f.file}${f.job ? ` › ${f.job}` : ''} [${f.rule}] ${f.message}`);
    for (const a of stale) console.log(`⚠ stale allowlist entry in ${configPath}: ${a.file}${a.job ? ` › ${a.job}` : ''} [${a.rule}] — remove it`);
    console.log(`check-workflow-cost: ${files.length} workflow(s), ${remaining.length} violation(s), ${findings.length - remaining.length} allowlisted, ${stale.length} stale allowlist entr${stale.length === 1 ? 'y' : 'ies'}.`);
    if (remaining.length) console.log('See docs/ci-cost.md for the rules and how to fix or allowlist a finding.');
  }
  process.exit(remaining.length ? 1 : 0);
}

// Run only as the entry script, never when a test imports the helpers.
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
