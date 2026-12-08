#!/usr/bin/env node
/**
 * FILE: scripts/edge-deploy-current.mjs
 * PURPOSE: Decide whether this run of deploy-edge-functions.yml may deploy.
 *
 * A run deploys the commit it was started for. If it starts late (queued behind
 * an outage, or re-run by hand) and master has moved on, it would put older
 * functions over a newer release. On 2026-12-07 a dispatched run for r16 sat
 * queued through r17 and r18 and could not be cancelled (MB-124).
 *
 * So a push or a plain dispatch deploys only while its commit is still master's
 * tip; otherwise it deploys nothing and says why. The newer commit's own push
 * deploys it, and the nightly run is the backstop. Two kinds of run are left
 * alone: the nightly schedule (it always takes master as it is) and a rollback
 * dispatch with `ref` (docs/runbooks/rollback-hosted.md), which deploys an older
 * commit on purpose. If master's tip cannot be read, the job fails rather than
 * guess.
 *
 * Usage (in the workflow): EVENT, REF_INPUT and RUN_SHA in the environment;
 * writes `deploy=true|false` to $GITHUB_OUTPUT. Exit 1 when the tip is unreadable.
 */
import { execFileSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/** The decision for one run. `tip` is master's current commit, or '' if it could not be read. */
export function decide({ event, refInput, runSha, tip }) {
  if (event === 'schedule') return { deploy: true, why: 'the nightly deploy takes master as it is' }
  if (refInput) return { deploy: true, why: `a rollback dispatch deploys ${refInput} on purpose` }
  if (!tip) return { deploy: false, error: "could not read master's tip, so this run cannot tell whether it is stale" }
  if (tip !== runSha) {
    return {
      deploy: false,
      why:
        `this run is for ${runSha.slice(0, 9)} but master is at ${tip.slice(0, 9)}, so it would put older functions ` +
        'over a newer release. Deploying nothing; the newer commit deploys itself. To deploy an older commit on ' +
        'purpose, dispatch with -f ref=<sha> (docs/runbooks/rollback-hosted.md).',
    }
  }
  return { deploy: true, why: "the run's commit is master's tip" }
}

function masterTip() {
  try {
    const out = execFileSync('git', ['ls-remote', 'origin', 'refs/heads/master'], { encoding: 'utf8' })
    return /^[0-9a-f]{40}/.exec(out)?.[0] ?? ''
  } catch {
    return ''
  }
}

function main() {
  const d = decide({
    event: process.env.EVENT ?? '',
    refInput: process.env.REF_INPUT ?? '',
    runSha: process.env.RUN_SHA ?? '',
    tip: masterTip(),
  })
  if (d.error) {
    console.log(`::error::${d.error}`)
    process.exit(1)
  }
  console.log(d.deploy ? `::notice::Deploying: ${d.why}` : `::warning::Skipping the deploy: ${d.why}`)
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `deploy=${d.deploy}\n`)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()
