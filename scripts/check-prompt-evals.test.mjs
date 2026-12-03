/**
 * FILE: scripts/check-prompt-evals.test.mjs
 * PURPOSE: The prompt eval gate (ADR 0089) passes on the committed record and
 *          refuses each change it exists to catch: a model alias moved, a
 *          default prompt edited, personal data in a golden set, a record
 *          below its floor, and a score drop with no reason.
 *
 * USAGE: node --test scripts/check-prompt-evals.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  EVAL_RECORD_FILE,
  GOLDEN_SET_FILES,
  GUARDED_PROMPT_FILES,
  MODELS_FILE,
  privateDataProblems,
  resolveModelConstants,
} from './prompt-eval-inputs.mjs'

const SCRIPT = fileURLToPath(new URL('./check-prompt-evals.mjs', import.meta.url))
const REPO = fileURLToPath(new URL('..', import.meta.url))

function run(root) {
  const res = spawnSync(process.execPath, [SCRIPT, '--root', root], { encoding: 'utf8' })
  return { code: res.status, out: `${res.stdout}${res.stderr}` }
}

/** A throwaway root holding only the files the gate reads. */
function copyRoot() {
  const root = mkdtempSync(join(tmpdir(), 'prompt-evals-'))
  for (const rel of [...GUARDED_PROMPT_FILES, ...Object.values(GOLDEN_SET_FILES), EVAL_RECORD_FILE, MODELS_FILE]) {
    mkdirSync(dirname(join(root, rel)), { recursive: true })
    cpSync(join(REPO, rel), join(root, rel))
  }
  return root
}

function edit(root, rel, fn) {
  const p = join(root, rel)
  writeFileSync(p, fn(readFileSync(p, 'utf8')))
}

test('passes on the committed record', () => {
  const r = run(REPO)
  assert.equal(r.code, 0, r.out)
})

test('a model alias change is caught even when the stage line is untouched', () => {
  const root = copyRoot()
  try {
    edit(root, MODELS_FILE, (s) => s.replace("export const ANTHROPIC_HAIKU = 'claude-haiku-4-5'", "export const ANTHROPIC_HAIKU = 'claude-haiku-9-9'"))
    const r = run(root)
    assert.equal(r.code, 1)
    assert.match(r.out, /STAGE1_MODEL is claude-haiku-9-9/)
    assert.match(r.out, /pnpm prompts:eval/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('an edited default prompt needs a new record', () => {
  const root = copyRoot()
  try {
    edit(root, GUARDED_PROMPT_FILES[0], (s) => s.replace('Be concise.', 'Be very concise.'))
    const r = run(root)
    assert.equal(r.code, 1)
    assert.match(r.out, /stage1-prompt\.ts/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('personal data in a golden set is refused', () => {
  const root = copyRoot()
  try {
    edit(root, GOLDEN_SET_FILES.stage1, (s) => s.replace('asdf test test 123', 'contact jane.doe@realmail.com'))
    const r = run(root)
    assert.equal(r.code, 1)
    assert.match(r.out, /email address/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a record below the floor, or a drop with no reason, is refused', () => {
  const root = copyRoot()
  try {
    edit(root, EVAL_RECORD_FILE, (s) => {
      const rec = JSON.parse(s)
      rec.stages.judge.score = 0.5
      rec.stages.stage2.previousScore = 1
      rec.stages.stage2.score = 0.8
      delete rec.stages.stage2.acceptedDropReason
      return JSON.stringify(rec)
    })
    const r = run(root)
    assert.equal(r.code, 1)
    assert.match(r.out, /judge: golden-set score 0\.5 is below the floor/)
    assert.match(r.out, /stage2: score fell from 1 to 0\.8/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('model constants resolve through aliases to literal ids', () => {
  const ids = resolveModelConstants("export const A = 'claude-x'\nexport const STAGE1_MODEL = A\nexport const STAGE1_FALLBACK = 'gpt-y'\nexport const STAGE2_MODEL = A\nexport const STAGE2_FALLBACK = 'gpt-y'\nexport const STAGE2_EFFORT = 'medium' as const\nexport const JUDGE_MODEL = STAGE2_MODEL\nexport const JUDGE_FALLBACK = 'gpt-y'\nexport const JUDGE_EFFORT = 'low' as const\n")
  assert.equal(ids.JUDGE_MODEL, 'claude-x')
  assert.throws(() => resolveModelConstants("export const STAGE1_MODEL = pick('x')\n"))
})

test('private-data scan allows example hosts and documentation addresses only', () => {
  assert.deepEqual(privateDataProblems('https://shop.example.test/checkout 192.0.2.4'), [])
  assert.ok(privateDataProblems('https://acme-corp.com/login').length > 0)
  assert.ok(privateDataProblems('call +1 415 555 0100').length > 0)
  assert.ok(privateDataProblems('token sk-abcdefghijklmnop').length > 0)
})
