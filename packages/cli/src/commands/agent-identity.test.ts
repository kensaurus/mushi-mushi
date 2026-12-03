/**
 * ADR 0093: a local agent's commit carries its own identity: the agent as
 * author (the person stays committer), and trailers naming the report, the
 * agent, and the worker's hashed host id and lane. Proved on a real git repo.
 */
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { AGENT_AUTHOR_EMAIL, agentAuthorArg, agentCommitArgs, agentTrailers } from './agent-identity.js'
import { agentRunWhere } from './work.js'

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

function repo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'mushi-agent-id-'))
  dirs.push(dir)
  const g = (...args: string[]) => execFileSync('git', args, { cwd: dir, stdio: 'pipe' })
  g('init', '-q')
  g('config', 'user.name', 'Pat Operator')
  g('config', 'user.email', 'pat@example.test')
  g('config', 'commit.gpgsign', 'false')
  writeFileSync(join(dir, 'a.txt'), 'a\n')
  g('add', '-A')
  return dir
}

describe('agent identity on local commits', () => {
  it('authors the commit as the agent, keeps the person as committer, and adds the trailers', () => {
    const dir = repo()
    const args = agentCommitArgs(
      { reportId: 'r-123', agentLabel: 'Claude Code', identity: { hostId: 'h'.repeat(64), laneId: 'lane-7' } },
      {},
    )
    execFileSync('git', ['commit', '-q', '--no-verify', '-m', 'fix: thing', '-m', 'Body.', ...args], { cwd: dir, stdio: 'pipe' })
    const show = (fmt: string) => execFileSync('git', ['log', '-1', `--format=${fmt}`], { cwd: dir }).toString().trim()
    expect(show('%an <%ae>')).toBe(`Mushi local agent (Claude Code) <${AGENT_AUTHOR_EMAIL}>`)
    expect(show('%cn <%ce>')).toBe('Pat Operator <pat@example.test>')
    const trailers = execFileSync('git', ['log', '-1', '--format=%(trailers:only,unfold)'], { cwd: dir }).toString()
    expect(trailers).toContain('Mushi-Report: r-123')
    expect(trailers).toContain('Mushi-Agent: Claude Code')
    expect(trailers).toContain(`Mushi-Host: ${'h'.repeat(64)}`)
    expect(trailers).toContain('Mushi-Lane: lane-7')
  })

  it('MUSHI_AGENT_AUTHOR=operator keeps the person as author, and the trailers stay', () => {
    expect(agentAuthorArg('Cursor', { MUSHI_AGENT_AUTHOR: 'operator' })).toBeNull()
    const args = agentCommitArgs({ reportId: 'r-1', agentLabel: 'Cursor' }, { MUSHI_AGENT_AUTHOR: 'operator' })
    expect(args).toEqual(['-m', 'Mushi-Report: r-1\nMushi-Agent: Cursor'])
  })

  it('cannot be steered into another address by the label', () => {
    expect(agentAuthorArg('Evil <ceo@example.test>\n', {})).toBe(`--author=Mushi local agent (Evil ceo@example.test) <${AGENT_AUTHOR_EMAIL}>`)
    expect(agentTrailers({ agentLabel: 'a\nMushi-Report: forged' })).toBe('Mushi-Agent: a Mushi-Report: forged')
  })

  it('names the hashed host and the lane in the PR line, never a host name', () => {
    expect(agentRunWhere({ hostId: 'abcdef0123456789', laneId: 'lane-7' })).toBe(' (host abcdef012345, lane lane-7)')
    expect(agentRunWhere(undefined)).toBe('')
  })
})
