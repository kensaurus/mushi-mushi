/**
 * The server and the console say the same thing about updating a worker: the same two commands, the
 * same docs section and label, and the same sentence per platform. The server's
 * supabase/functions/_shared/worker-update.ts runs on Deno with no imports; the console's
 * apps/admin/src/lib/workerUpdate.ts builds its docs origin per environment, so only the path is compared.
 */
import { describe, expect, it } from 'vitest'
import * as server from '../../supabase/functions/_shared/worker-update.ts'
import * as consoleSide from '../../../../apps/admin/src/lib/workerUpdate.ts'

describe('worker update: server and console cannot drift', () => {
  it('the same commands, docs section and label', () => {
    expect(server.WORKER_UPDATE_SYSTEMD).toBe(consoleSide.WORKER_UPDATE_SYSTEMD)
    expect(server.WORKER_UPDATE_NPM).toBe(consoleSide.WORKER_UPDATE_NPM)
    expect(server.WORKER_UPDATE_DOCS_PATH).toBe(consoleSide.WORKER_UPDATE_DOCS_PATH)
    expect(server.WORKER_UPDATE_DOCS_LABEL).toBe(consoleSide.WORKER_UPDATE_DOCS_LABEL)
    expect(server.WORKER_UPDATE_DOCS_URL).toBe(`https://kensaur.us/mushi-mushi/docs${consoleSide.WORKER_UPDATE_DOCS_PATH}`)
  })

  it('the same command and sentence for every platform', () => {
    for (const platform of ['linux', 'wsl2', 'windows', 'macos', null]) {
      const c = consoleSide.workerUpdate(platform)
      expect(server.workerUpdateCommand(platform)).toBe(c.command)
      expect(server.workerUpdateSentence(platform)).toBe(c.sentence)
      expect(server.workerUsesSystemd(platform)).toBe(c.restarts)
      expect(c.docsHref.endsWith(server.WORKER_UPDATE_DOCS_PATH)).toBe(true)
    }
  })

  it('text-only answers carry the command on its own line, then the docs', () => {
    expect(server.workerUpdateText('wsl2').split('\n')).toEqual([
      'This finds the copy of Mushi Mushi the worker service runs, updates it, and restarts the worker.',
      server.WORKER_UPDATE_SYSTEMD,
      'How to update a worker: https://kensaur.us/mushi-mushi/docs/sdks/cli#updating-a-worker',
    ])
  })
})
