// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest'
import { listModels } from './models.js'

describe('listModels without the Cursor CLI', () => {
  it.each([
    [1, "'agent' is not recognized as an internal or external command,\r\noperable program or batch file."],
    [1, "'agent' は、内部コマンドまたは外部コマンド、\r\n操作可能なプログラムまたはバッチ ファイルとして認識されていません。"],
    [127, '/bin/sh: 1: agent: not found'],
  ])('says where to get it (exit %i)', async (exitCode, tail) => {
    const l = await listModels('cursor', { cursorCli: async () => ({ exitCode, stdout: '', tail }) })
    expect(l).toMatchObject({ source: 'none', models: [] })
    expect(l.note).toBe('The Cursor CLI is not installed. Get it at https://cursor.com/cli, then sign in with `agent login`, or choose another agent.')
  })
})
