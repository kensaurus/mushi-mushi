import { describe, expect, it } from 'vitest'
import { WORKER_UPDATE_NPM, WORKER_UPDATE_SYSTEMD, workerUpdate } from './workerUpdate'

describe('workerUpdate: one update command for a worker machine, everywhere in the console', () => {
  it('a Linux or WSL2 worker updates the copy its systemd service runs, then restarts it', () => {
    // A plain npm i -g can install into another prefix while the service keeps the old copy (2026-12-05).
    expect(WORKER_UPDATE_SYSTEMD).toBe(
      `P=$(systemctl --user show -p ExecStart --value mushi-worker | grep -o '[^ ]*/lib/node_modules/@mushi-mushi/cli' | head -1) && [ -n "$P" ] && ` +
        'npm i -g --prefix "${P%/lib/node_modules/@mushi-mushi/cli}" @mushi-mushi/cli@latest && systemctl --user restart mushi-worker',
    )
    for (const platform of ['linux', 'wsl2']) {
      const u = workerUpdate(platform)
      expect(u.command).toBe(WORKER_UPDATE_SYSTEMD)
      expect(u.restarts).toBe(true)
      expect(u.sentence).toBe('This finds the copy of Mushi Mushi the worker service runs, updates it, and restarts the worker.')
    }
  })

  it('Windows, macOS or an unknown platform gets the plain update and a restart', () => {
    for (const platform of ['windows', 'macos', null, undefined, '']) {
      const u = workerUpdate(platform)
      expect(u.command).toBe(WORKER_UPDATE_NPM)
      expect(u.command).toBe('npm i -g @mushi-mushi/cli@latest')
      expect(u.restarts).toBe(false)
      expect(u.sentence).toBe('Run this on the machine, then restart the worker.')
    }
  })

  it('always links "Updating a worker" in the CLI docs', () => {
    for (const platform of ['linux', 'windows', null]) {
      const u = workerUpdate(platform)
      expect(u.docsLabel).toBe('How to update a worker')
      expect(u.docsHref).toMatch(/\/sdks\/cli#updating-a-worker$/)
    }
  })
})
