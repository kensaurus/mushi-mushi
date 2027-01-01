/**
 * FILE: packages/cli/src/agent-notes.test.ts
 * PURPOSE: `mushi setup` wired the tools and told no agent to use them, so an
 *          agent asked to fix a bug never called them (2027-01-01). The note
 *          says so, and it never costs a person a line they wrote.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { agentNote, agentNoteFiles, withAgentNote, writeAgentNotes } from './agent-notes.js'
import { scanRepo } from './ai-scan/scan.js'

const PROJECT = '11111111-2222-4333-8444-555555555555'
const NOTE = agentNote(PROJECT)
const OWN = '# Rules\n\nNever push on a Friday.\n'

let dir: string
const put = (file: string, text: string) => {
  mkdirSync(dirname(join(dir, file)), { recursive: true })
  writeFileSync(join(dir, file), text)
}
const read = (file: string) => readFileSync(join(dir, file), 'utf8')
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'mushi-note-'))
  put('package.json', '{}')
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('the note', () => {
  it('is short, says when to call, and names only tools that start on', () => {
    const body = NOTE.split('\n').slice(1, -1).filter(Boolean)
    expect(body.length).toBeLessThanOrEqual(8)
    const groups = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../../mcp/src/feature-groups.ts'), 'utf8')
    const core = /CORE_TOOLS[^=]*= \[([\s\S]*?)\]/.exec(groups)?.[1] ?? ''
    const named = [...NOTE.matchAll(/`([a-z]+(?:_[a-z]+)+)`/g)].map((m) => m[1]!)
    expect(named).toEqual(['triage_next_steps', 'get_fix_context', 'transition_status'])
    for (const tool of named) expect(core).toContain(`'${tool}'`)
  })

  it('names the project only when there is one', () => {
    expect(NOTE).toContain(`projectId \`${PROJECT}\``)
    expect(agentNote()).not.toContain('projectId')
  })

  it("passes the CLI's own check of agent files", () => {
    put('AGENTS.md', `${OWN}\n${NOTE}\n`)
    expect(scanRepo(dir).findings).toEqual([])
  })
})

describe('withAgentNote', () => {
  const write = (existing: string, note = NOTE) => {
    const edit = withAgentNote(existing, note)
    if (edit.kind !== 'write') throw new Error(edit.kind)
    return edit.text
  }

  it('adds the note after what a person wrote, and a second run changes nothing', () => {
    const once = write(OWN)
    expect(once).toBe(`${OWN}\n${NOTE}\n`)
    expect(withAgentNote(once, NOTE)).toEqual({ kind: 'same' })
    expect(write('no newline at the end')).toBe(`no newline at the end\n\n${NOTE}\n`)
    expect(write('')).toBe(`${NOTE}\n`)
  })

  it('replaces only the text between its markers', () => {
    const before = `${write(OWN)}\n## After\n\nMine too.\n`
    expect(write(before, agentNote())).toBe(`${OWN}\n${agentNote()}\n\n## After\n\nMine too.\n`)
  })

  it('keeps Windows line endings, also on a second run', () => {
    const own = OWN.replaceAll('\n', '\r\n')
    const once = write(own)
    expect(once.replaceAll('\r\n', '')).not.toMatch(/[\r\n]/)
    expect(withAgentNote(once, NOTE)).toEqual({ kind: 'same' })
    expect(write(once, agentNote()).replaceAll('\r\n', '')).not.toMatch(/[\r\n]/)
  })

  it('touches nothing when a marker has lost its partner or is there twice', () => {
    const lines = NOTE.split('\n')
    for (const text of [lines.slice(0, -1).join('\n'), lines.slice(1).join('\n'), `${NOTE}\n${NOTE}`, [...lines].reverse().join('\n')]) {
      expect(withAgentNote(`${OWN}${text}\n`, NOTE)).toEqual({ kind: 'broken' })
    }
  })
})

describe('which file gets it', () => {
  it('never makes a CLAUDE.md next to an AGENTS.md: Claude Code would stop reading the AGENTS.md', () => {
    put('AGENTS.md', OWN)
    expect(agentNoteFiles(dir, 'claude')).toEqual(['AGENTS.md'])
    writeAgentNotes({ cwd: dir, ide: 'claude', projectId: PROJECT })
    expect(existsSync(join(dir, 'CLAUDE.md'))).toBe(false)
    expect(read('AGENTS.md')).toBe(`${OWN}\n${NOTE}\n`)
  })

  it('makes one file when there is none, the one this editor reads', () => {
    expect(agentNoteFiles(dir, 'claude')).toEqual(['CLAUDE.md'])
    expect(agentNoteFiles(dir, 'cursor')).toEqual(['AGENTS.md'])
  })

  it('writes both when both are there, and once when CLAUDE.md imports AGENTS.md', () => {
    put('AGENTS.md', OWN)
    put('CLAUDE.md', OWN)
    expect(agentNoteFiles(dir, 'cursor')).toEqual(['AGENTS.md', 'CLAUDE.md'])
    put('CLAUDE.md', '# Claude\n\n@AGENTS.md\n')
    expect(agentNoteFiles(dir, 'claude')).toEqual(['AGENTS.md'])
  })

  it('finds .claude/CLAUDE.md', () => {
    put('.claude/CLAUDE.md', OWN)
    expect(agentNoteFiles(dir, 'claude')).toEqual(['.claude/CLAUDE.md'])
  })

  it('writes nothing in a folder that is not an app', () => {
    rmSync(join(dir, 'package.json'))
    expect(writeAgentNotes({ cwd: dir, ide: 'zed', projectId: PROJECT })).toEqual([])
    expect(existsSync(join(dir, 'AGENTS.md'))).toBe(false)
  })
})

describe('writeAgentNotes', () => {
  it('a dry run shows the note and writes nothing', () => {
    put('AGENTS.md', OWN)
    expect(writeAgentNotes({ cwd: dir, ide: 'cursor', projectId: PROJECT, dryRun: true }).join('\n')).toContain(NOTE)
    expect(read('AGENTS.md')).toBe(OWN)
  })

  it('says when a CLAUDE.md in a folder above keeps Claude Code from reading the AGENTS.md, and makes nothing', () => {
    put('shop/AGENTS.md', OWN)
    const cwd = join(dir, 'shop')
    const said = (ide: 'claude' | 'cursor') => writeAgentNotes({ cwd, ide, projectId: PROJECT }).join('\n')
    expect(said('claude')).not.toContain('may not read')
    put('CLAUDE.md', OWN)
    expect(said('claude')).toContain('may not read this AGENTS.md')
    expect(said('cursor')).not.toContain('may not read')
    expect(existsSync(join(cwd, 'CLAUDE.md'))).toBe(false)
    put('shop/CLAUDE.md', '@AGENTS.md\n')
    expect(said('claude')).not.toContain('may not read')
  })

  it('leaves a broken file alone and says what to do', () => {
    const broken = `${OWN}${NOTE.split('\n').slice(0, -1).join('\n')}\n`
    put('AGENTS.md', broken)
    expect(writeAgentNotes({ cwd: dir, ide: 'cursor', projectId: PROJECT }).join('\n')).toContain('left alone')
    expect(read('AGENTS.md')).toBe(broken)
  })

  it('does not write through a link that leaves the folder', (ctx) => {
    const outside = mkdtempSync(join(tmpdir(), 'mushi-outside-'))
    try {
      writeFileSync(join(outside, 'rules.md'), OWN)
      try {
        symlinkSync(join(outside, 'rules.md'), join(dir, 'AGENTS.md'))
      } catch {
        ctx.skip() // Windows without the right to make links
      }
      expect(writeAgentNotes({ cwd: dir, ide: 'cursor', projectId: PROJECT }).join('\n')).toContain('outside this folder')
      expect(readFileSync(join(outside, 'rules.md'), 'utf8')).toBe(OWN)

      rmSync(join(outside, 'rules.md'))
      expect(writeAgentNotes({ cwd: dir, ide: 'cursor', projectId: PROJECT }).join('\n')).toContain('Could not write AGENTS.md')
      expect(existsSync(join(outside, 'rules.md'))).toBe(false)
    } finally {
      rmSync(outside, { recursive: true, force: true })
    }
  })
})
