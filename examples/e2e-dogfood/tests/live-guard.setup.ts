/**
 * Global setup and teardown for live-guard.ts: a fresh request budget per run, and a one-line
 * summary at the end (requests spent, baseline, why the run stopped). Runs in the runner process,
 * whose pid is every worker's ppid (the state file's key).
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const STATE_FILE =
  process.env.E2E_LIVE_STATE_FILE || path.join(os.tmpdir(), `mushi-e2e-live-${process.pid}.json`)

export default function globalSetup(): () => void {
  fs.rmSync(STATE_FILE, { force: true })
  return () => {
    let s: { spent?: number; baselineMs?: number | null; probes?: number[]; aborted?: string | null } = {}
    try {
      s = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'))
    } catch {
      return // not a live run
    }
    console.log(
      `[live-guard] ${s.spent ?? 0} backend requests; health baseline ${s.baselineMs ?? '-'} ms, last ${
        (s.probes ?? []).join('/') || '-'
      } ms; ${s.aborted ? `ABORTED: ${s.aborted}` : 'not aborted'}`,
    )
    fs.rmSync(STATE_FILE, { force: true })
  }
}
