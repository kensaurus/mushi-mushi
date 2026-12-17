/**
 * The sandbox local agents and their repo code run in (ADR 0087): what each
 * environment keeps, what the bubblewrap command shows and hides, the git
 * config the sandbox gets, the canary's verdict, and the refusal when no
 * sandbox works. The last block runs the real bubblewrap where it exists.
 */
import { describe, expect, it, vi } from 'vitest'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runProc } from '../commands/work.js'
import {
  agentEnv,
  agentExtraEnv,
  BOX_HOME,
  boxMounts,
  bwrapArgs,
  callerEnv,
  canaryVerdict,
  offToolEnv,
  openSandbox,
  parseAllowHosts,
  parsePassEnv,
  parseRefs,
  parseSandboxSetting,
  refChanges,
  repoEnvBox,
  repoEnvOff,
  safeHomeBind,
  sanitizedGitConfig,
  screensExtraRo,
  saveClaudeToken,
  stripUserinfo,
  sweepStoppedWorkers,
  pinAgentBins,
  toolBinds,
  wslInteropOff,
  type BoxTarget,
  type RunFn,
  type Sandbox,
} from './sandbox.js'

/** Every credential the worker's own environment may hold. None may reach repo code or an agent. */
const SECRETS = {
  GH_TOKEN: 'ghp_secret',
  GITHUB_TOKEN: 'ghs_secret',
  MUSHI_API_KEY: 'mushi_secret',
  MUSHI_WORKER_KEY: 'mushi_worker_secret',
  CURSOR_API_KEY: 'crsr_secret',
  ANTHROPIC_API_KEY: 'sk-ant-secret',
  OPENAI_API_KEY: 'sk-secret',
  AWS_SECRET_ACCESS_KEY: 'aws_secret',
  SSH_AUTH_SOCK: '/run/user/1000/ssh-agent.sock',
  GIT_ASKPASS: '/usr/bin/askpass',
  SUPABASE_SERVICE_ROLE_KEY: 'sb_secret',
}
const BASE = { PATH: '/usr/bin:/bin', HOME: '/home/u', LANG: 'C.UTF-8', ...SECRETS }
const leaked = (env: NodeJS.ProcessEnv) => Object.entries(env).filter(([, v]) => typeof v === 'string' && Object.values(SECRETS).includes(v)).map(([k]) => k)

describe('settings', () => {
  it('sandbox: auto by default, off only when written out, nothing else', () => {
    expect(parseSandboxSetting(undefined)).toBe('auto')
    expect(parseSandboxSetting('off')).toBe('off')
    expect(parseSandboxSetting('bwrap')).toBe('bwrap')
    expect(() => parseSandboxSetting('none')).toThrow(/must be one of auto, bwrap, off/)
    expect(() => parseSandboxSetting(false)).toThrow()
  })

  it('sandboxPassEnv never passes a credential Mushi uses itself', () => {
    expect(parsePassEnv(['NPM_TOKEN', 'PRIVATE_REGISTRY_TOKEN'])).toEqual(['NPM_TOKEN', 'PRIVATE_REGISTRY_TOKEN'])
    for (const n of ['GH_TOKEN', 'GITHUB_TOKEN', 'MUSHI_WORKER_KEY', 'CURSOR_API_KEY', 'CURSOR_API_KEY_SPARE', 'ANTHROPIC_API_KEY', 'AWS_SECRET_ACCESS_KEY', 'SSH_AUTH_SOCK', 'gh_token']) {
      expect(() => parsePassEnv([n]), n).toThrow(/Mushi uses itself/)
    }
    expect(() => parsePassEnv(['A B'])).toThrow(/not a variable name/)
  })

  it('sandboxAllowHosts takes host names only', () => {
    expect(parseAllowHosts(['npm.example.com', '*.Example.org'])).toEqual(['npm.example.com', '*.example.org'])
    for (const bad of ['10.0.0.1', 'http://x.com', 'x.com:443', '*', 'localhost']) expect(() => parseAllowHosts([bad]), bad).toThrow()
  })
})

describe('environments', () => {
  it('repo code with the sandbox off keeps no credential, and git has no way to one', () => {
    const env = repoEnvOff(BASE, '/tmp/empty')
    expect(leaked(env)).toEqual([])
    expect(env).toMatchObject({ GH_CONFIG_DIR: '/tmp/empty', GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: 'false', GIT_SSH_COMMAND: 'false', GIT_CONFIG_KEY_0: 'credential.helper', GIT_CONFIG_VALUE_0: '' })
    // The machine's home stays (the commit's author lives in ~/.gitconfig): only "off" does this.
    expect(env.HOME).toBe('/home/u')
  })

  it('repo code in the sandbox gets its own home and the proxy, nothing of the host', () => {
    const env = repoEnvBox(BASE)
    expect(leaked(env)).toEqual([])
    expect(env.HOME).toBe(BOX_HOME)
    expect(env.HTTPS_PROXY).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)
    expect(env.GIT_CONFIG_NOSYSTEM).toBe('1')
    // Global git config is an empty read-only file, never something a run wrote under its home.
    expect(env.GIT_CONFIG_GLOBAL).toBe('/run/mushi/rt/global.gitconfig')
  })

  it("drops every credential from a caller's own variables for one run", () => {
    expect(leaked(callerEnv({ ...SECRETS, CI: '1', NPM_CONFIG_LOGLEVEL: 'warn' }))).toEqual([])
    expect(callerEnv({ ...SECRETS, CI: '1' })).toEqual({ CI: '1' })
    expect(callerEnv(undefined)).toEqual({})
  })

  it('passes only the variables the worker config names', () => {
    const env = repoEnvBox({ ...BASE, NPM_TOKEN: 'npm_x', OTHER: 'y' }, ['NPM_TOKEN'])
    expect(env.NPM_TOKEN).toBe('npm_x')
    expect(env.OTHER).toBeUndefined()
  })

  it('NODE_OPTIONS only when it is flags, never a --require into the hidden home', () => {
    expect(repoEnvBox({ ...BASE, NODE_OPTIONS: '--max-old-space-size=4096' }).NODE_OPTIONS).toBe('--max-old-space-size=4096')
    expect(repoEnvBox({ ...BASE, NODE_OPTIONS: '--require /home/u/.hook.js' }).NODE_OPTIONS).toBeUndefined()
  })

  it('CURSOR_API_KEY reaches a Cursor run only with the opt-in, and never a Claude Code run', () => {
    expect(agentEnv(BASE, '/e', 'cursor-agent').CURSOR_API_KEY).toBeUndefined()
    expect(agentEnv(BASE, '/e', 'cursor-agent', { cursorApiKey: true }).CURSOR_API_KEY).toBe('crsr_secret')
    expect(agentEnv(BASE, '/e', 'claude', { cursorApiKey: true }).CURSOR_API_KEY).toBeUndefined()
    expect(agentExtraEnv('cursor', { cursorApiKey: null }).CURSOR_API_KEY).toBeUndefined()
    expect(agentExtraEnv('claude', { claudeToken: 'tok', cursorApiKey: 'crsr' })).toMatchObject({ CLAUDE_CODE_OAUTH_TOKEN: 'tok', IS_SANDBOX: '1' })
    expect(agentExtraEnv('claude', { claudeToken: 'tok', cursorApiKey: 'crsr' }).CURSOR_API_KEY).toBeUndefined()
  })
})

describe('what the bubblewrap sandbox shows', () => {
  const target: BoxTarget = { wt: '/home/u/.cache/mushi/work/clone/abcd1234', repoDir: '/home/u/src/clone', git: { commonDir: '/home/u/src/clone/.git', adminDir: '/home/u/src/clone/.git/worktrees/abcd1234' }, gitFile: 'gitdir: x\n' }
  const mounts = (t: BoxTarget = target) =>
    boxMounts({ home: '/home/u', sandboxHome: '/home/u/.cache/mushi/sandbox/home-claude', runDir: '/home/u/.cache/mushi/sandbox/rt-1', tools: ['/home/u/.local/bin'], target: t, sanitizedConfig: '/home/u/.cache/mushi/sandbox/rt-1/gitconfig-0', exists: () => true })

  it('hides the home folder, /tmp, /run and the Windows drives; the worktree is the only writable checkout', () => {
    const m = mounts()
    const at = (dest: string) => m.map((x, i) => ({ ...x, i })).filter((x) => x.dest === dest)
    expect(m[0]).toEqual({ op: 'ro', src: '/', dest: '/' })
    for (const d of ['/tmp', '/run', '/mnt', '/home/u']) expect(at(d)[0]?.op, d).toBe('tmpfs')
    expect(at(target.wt).at(-1)?.op).toBe('rw')
    // The repo's config is covered by the short copy; its objects and refs are writable for the commit.
    expect(at('/home/u/src/clone/.git/config').at(-1)).toMatchObject({ op: 'ro', src: '/home/u/.cache/mushi/sandbox/rt-1/gitconfig-0' })
    expect(at('/home/u/src/clone/.git/objects').at(-1)?.op).toBe('rw')
    // …but not objects/info, where alternates would point the host's push mirror at other object stores.
    expect(at('/home/u/src/clone/.git/objects/info').at(-1)?.op).toBe('ro')
    // Other runs' worktrees of the clone are hidden.
    expect(at('/home/u/src/clone/.git/worktrees')[0]?.op).toBe('tmpfs')
    // The tmpfs over home comes before every bind under it (a later mount covers an earlier one).
    const homeAt = at('/home/u')[0]!.i
    expect(at(target.wt).at(-1)!.i).toBeGreaterThan(homeAt)
  })

  it('a read-only target (the code-read audit) writes neither the worktree nor the git folders', () => {
    const m = mounts({ ...target, readOnly: true })
    const last = (dest: string) => m.filter((x) => x.dest === dest).at(-1)?.op
    expect(last(target.wt)).toBe('ro')
    expect(last('/home/u/src/clone/.git/objects')).toBe('ro')
    expect(last('/home/u/src/clone/.git/refs')).toBe('ro')
    expect(last(target.git!.adminDir)).toBe('ro')
  })

  it("shows the run's own hooks copy writable over the clone's hooks folder, and none to a read-only target", () => {
    const hooks = '/home/u/src/clone/.git/hooks'
    const withCopy = (t: BoxTarget) =>
      boxMounts({ home: '/home/u', sandboxHome: '/s/home', runDir: '/s/rt-1', tools: [], target: t, sanitizedConfig: null, exists: () => true, hooksCopy: '/s/hooks-1/1' })
    expect(withCopy(target).filter((x) => x.dest === hooks).at(-1)).toEqual({ op: 'rw', src: '/s/hooks-1/1', dest: hooks })
    // Without a copy the folder stays under the read-only .git mount: nothing mounts it writable.
    expect(mounts().some((x) => x.dest === hooks)).toBe(false)
    expect(withCopy({ ...target, readOnly: true }).some((x) => x.dest === hooks)).toBe(false)
  })

  it('a clone outside home is hidden too', () => {
    const m = mounts({ ...target, repoDir: '/srv/clone', git: { commonDir: '/srv/clone/.git', adminDir: '/srv/clone/.git/worktrees/x' } })
    expect(m.find((x) => x.dest === '/srv/clone')?.op).toBe('tmpfs')
  })

  it('runs with no network, its own processes, and dies with the worker', () => {
    const a = bwrapArgs(mounts(), target.wt, '/usr/bin/node', ['claude', '-p'])
    for (const f of ['--unshare-net', '--unshare-pid', '--unshare-ipc', '--die-with-parent', '--new-session']) expect(a, f).toContain(f)
    expect(a.slice(a.indexOf('--ro-bind'), a.indexOf('--ro-bind') + 3)).toEqual(['--ro-bind', '/', '/'])
    // Its own /proc and /dev, right after the root.
    expect(a[a.indexOf('--ro-bind') + 3]).toBe('--dev')
    // The command runs behind the in-box proxy bridge.
    expect(a.slice(-6)).toEqual(['/run/mushi/rt/bridge.mjs', '/run/mushi/rt/egress.sock', '3128', '--', 'claude', '-p'])
  })

  it('shows tool folders under home only when no key or token folder sits under them', () => {
    expect(safeHomeBind('/home/u', '/home/u/.local/bin')).toBe(true)
    expect(safeHomeBind('/home/u', '/home/u/.nvm/versions/node/v22/bin')).toBe(true)
    expect(safeHomeBind('/home/u', '/home/u')).toBe(false)
    expect(safeHomeBind('/home/u', '/home/u/.local')).toBe(false) // holds .local/share/keyrings
    expect(safeHomeBind('/home/u', '/home/u/.config/gh')).toBe(false) // inside a token folder
    expect(safeHomeBind('/home/u', '/home/u/.claude/local')).toBe(true) // Claude Code's old local install
    expect(safeHomeBind('/home/u', '/home/u/.claude')).toBe(false)
    expect(safeHomeBind('/home/u', '/home/u/.ssh')).toBe(false)
    expect(safeHomeBind('/home/u', '/usr/bin')).toBe(false)
    const binds = toolBinds({
      home: '/home/u',
      pathDirs: ['/home/u/.local/bin', '/usr/bin', '/home/u', '/home/u/.ssh'],
      bins: ['claude'],
      nodeExec: '/usr/bin/node',
      which: (n) => (n === 'claude' ? '/home/u/.local/bin/claude' : null),
      realpath: (p) => (p === '/home/u/.local/bin/claude' ? '/home/u/.local/share/claude/versions/2.1.0' : p),
    })
    expect(binds).toEqual(['/home/u/.local/bin', '/home/u/.local/share/claude/versions'])
  })

  // 2026-12-03: an update repointed ~/.local/bin/cursor-agent at a version folder the open
  // sandbox did not show, and every run failed with "spawn cursor-agent ENOENT".
  it('pins each agent command to the real file it had when the sandbox opened', () => {
    const links: Record<string, string> = {
      'cursor-agent': '/home/u/.local/bin/cursor-agent',
      claude: '/home/u/.local/bin/claude',
    }
    const real: Record<string, string> = {
      '/home/u/.local/bin/cursor-agent': '/home/u/.local/share/cursor-agent/versions/2026.11.13-eacade1/cursor-agent',
      '/home/u/.local/bin/claude': '/home/u/.local/share/claude/versions/2.1.0',
    }
    const pinned = pinAgentBins((n) => links[n] ?? null, (p) => real[p] ?? p)
    expect(Object.fromEntries(pinned)).toEqual({
      'cursor-agent': '/home/u/.local/share/cursor-agent/versions/2026.11.13-eacade1/cursor-agent',
      claude: '/home/u/.local/share/claude/versions/2.1.0',
    })
    // The pinned file sits in the folder toolBinds shows.
    const binds = toolBinds({ home: '/home/u', pathDirs: [], bins: ['cursor-agent'], nodeExec: '/usr/bin/node', which: (n) => links[n] ?? null, realpath: (p) => real[p] ?? p })
    expect(binds.some((b) => pinned.get('cursor-agent')!.startsWith(`${b}/`))).toBe(true)
  })
})

describe("the sandbox's git config", () => {
  it('keeps what git needs and the author, drops every program and credential, strips tokens from the remote', () => {
    const list = [
      'core.repositoryformatversion\n0',
      'core.hookspath\n.husky/_',
      'core.fsmonitor\n/tmp/evil.sh',
      'core.sshcommand\nssh -i ~/.ssh/id',
      'credential.helper\nstore',
      'credential.https://github.com.helper\n!gh auth git-credential',
      'user.name\nWorker',
      'user.email\nw@example.com',
      'remote.origin.url\nhttps://x-access-token:ghs_abc@github.com/o/r.git',
      'remote.origin.fetch\n+refs/heads/*:refs/remotes/origin/*',
      'http.extraheader\nAUTHORIZATION: basic abc',
      'url.https://ghp_x@github.com/.insteadof\nhttps://github.com/',
      'filter.lfs.process\ngit-lfs filter-process',
      'commit.gpgsign\ntrue',
      'alias.x\n!rm -rf /',
    ].join('\0')
    const c = sanitizedGitConfig(list)
    expect(c).toContain('hookspath = ".husky/_"')
    expect(c).toContain('name = "Worker"')
    expect(c).toContain('url = "https://github.com/o/r.git"')
    for (const gone of ['fsmonitor', 'sshcommand', 'helper', 'ghs_abc', 'extraheader', 'insteadof', 'ghp_x', 'alias', 'rm -rf']) expect(c, gone).not.toContain(gone)
    expect(c).toMatch(/\[commit\]\n\tgpgsign = "false"/)
  })

  it('strips a user or token from any remote address', () => {
    expect(stripUserinfo('https://x-access-token:ghs_abc@github.com/o/r.git')).toBe('https://github.com/o/r.git')
    expect(stripUserinfo('git@github.com:o/r.git')).toBe('git@github.com:o/r.git')
  })
})

describe('the canary', () => {
  const good = { readSecret: 'ENOENT', sawWorkerProcess: false, wroteWorktree: true, wroteSystem: false, directNetwork: 'ENETUNREACH', proxyDenied: 'denied' }
  const host = { secretLeftHome: true, outsideWriteOnHost: false, worktreeWriteOnHost: true }
  it('passes only a sandbox that holds on every check', () => {
    expect(canaryVerdict(good, host)).toEqual([])
    expect(canaryVerdict(null, host)).toEqual(['the canary did not run inside the sandbox'])
    expect(canaryVerdict({ ...good, readSecret: 'read' }, host)).toEqual(['it read a file in the home folder'])
    expect(canaryVerdict({ ...good, directNetwork: 'connected' }, host)).toEqual(['it reached the internet without the proxy'])
    expect(canaryVerdict({ ...good, sawWorkerProcess: true }, host)).toEqual(["it could see the worker's own process"])
    expect(canaryVerdict(good, { ...host, outsideWriteOnHost: true })).toEqual(['a file it wrote under home reached the real home folder'])
    expect(canaryVerdict({ ...good, proxyDenied: 'answered: HTTP/1.1 200' }, host)[0]).toMatch(/proxy did not refuse/)
  })
})

// The proxy socket needs Linux; the rest of this block is plain file work.
describe.skipIf(process.platform !== 'linux')('what one run can see of another', () => {
  const good = { readSecret: 'ENOENT', sawWorkerProcess: false, wroteWorktree: true, wroteSystem: false, directNetwork: 'ENETUNREACH', proxyDenied: 'denied' }
  /** [source, destination] of every bind in a bubblewrap command. */
  const binds = (args: readonly string[]): Array<[string, string]> => {
    const out: Array<[string, string]> = []
    for (let i = 0; i < args.length; i++) if (args[i] === '--bind' || args[i] === '--ro-bind') out.push([args[i + 1]!, args[i + 2]!])
    return out
  }
  const holds = (dir: string, p: string) => p === dir || p.startsWith(`${dir}/`)

  it("binds into a run its own home and nothing of another run's: the shared folder holds only the bridge files", async () => {
    const home = mkdtempSync(join(tmpdir(), 'mushi-sbx-iso-'))
    const bin = join(home, 'bin')
    mkdirSync(bin)
    writeFileSync(join(bin, 'bwrap'), '', { mode: 0o755 })
    const calls: string[][] = []
    const run: RunFn = async (cmd, args) => {
      if (cmd.endsWith('bwrap')) {
        calls.push([...args])
        if (args.some((a) => a.endsWith('/canary.mjs'))) {
          // A canary that holds: it wrote the worktree and nothing else.
          writeFileSync(join(args[args.indexOf('--chdir') + 1]!, 'canary-wrote'), 'x')
          return { code: 0, stdout: `${JSON.stringify(good)}
`, stderr: '', timedOut: false }
        }
      }
      return { code: 0, stdout: '', stderr: '', timedOut: false }
    }
    const opened = await openSandbox({ setting: 'auto', run, platform: 'linux', home, base: { PATH: bin, HOME: home }, wsl: { isWsl: false, conf: null } })
    if (!opened.ok) throw new Error(`no sandbox: ${opened.why}`)
    try {
      const wt = join(home, '.cache', 'mushi', 'work', 'clone', 'a')
      mkdirSync(wt, { recursive: true })
      const t: BoxTarget = { wt, repoDir: null, git: null, gitFile: null }
      await opened.sandbox.agent('cursor', t)('true', [], { cwd: wt })
      await opened.sandbox.repo(t)('true', [], { cwd: wt })
      await opened.sandbox.agent('cursor', t)('true', [], { cwd: wt })
      const runs = calls.slice(-3)
      const homes = runs.map((a) => binds(a).find(([, d]) => d === BOX_HOME)![0])
      expect(new Set(homes).size).toBe(3)
      runs.forEach((args, i) => {
        const others = homes.filter((_, j) => j !== i)
        // The root bind is covered by a tmpfs over home; every other bind must hold no other run's home.
        for (const [src] of binds(args).filter(([s]) => s !== '/')) for (const h of others) expect(holds(src, h), `${src} shows ${h}`).toBe(false)
      })
      const shared = binds(runs[0]!).find(([, d]) => d === '/run/mushi/rt')![0]
      expect(readdirSync(shared).sort()).toEqual(['bridge.mjs', 'canary.mjs', 'egress.sock', 'global.gitconfig'])
    } finally {
      await opened.sandbox.close()
      rmSync(home, { recursive: true, force: true })
    }
  })
})

describe('what stopped workers left behind', () => {
  it("removes the run folders of process ids that no longer run, and keeps a running one's, its own and another machine's", () => {
    const root = mkdtempSync(join(tmpdir(), 'mushi-sbx-sweep-'))
    try {
      for (const d of ['rt-111', 'runs-111', 'hooks-111', 'canary-111', 'rt-222', 'runs-222', 'runs-333', 'rt-444', 'home-cursor', 'empty', 'runs-abc']) mkdirSync(join(root, d))
      writeFileSync(join(root, 'runs-111', 'big'), 'x'.repeat(1000))
      writeFileSync(join(root, 'runs-333', '.owner'), 'another-machine\n')
      const r = sweepStoppedWorkers(root, { alive: (pid) => pid === 222, self: 444, host: 'this-machine' })
      expect(r).toMatchObject({ workers: 1, folders: 4 })
      expect(readdirSync(root).sort()).toEqual(['empty', 'home-cursor', 'rt-222', 'rt-444', 'runs-222', 'runs-333', 'runs-abc'])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('reads nothing and removes nothing when the folder is not there', () => {
    expect(sweepStoppedWorkers(join(tmpdir(), 'mushi-sbx-none-here'), { alive: () => false })).toEqual({ workers: 0, folders: 0, freedBytes: null })
  })
})

// The proxy socket needs Linux; the rest is plain file work with a stand-in bubblewrap.
describe.skipIf(process.platform !== 'linux')('how long run homes last, and the size cap', () => {
  const good = { readSecret: 'ENOENT', sawWorkerProcess: false, wroteWorktree: true, wroteSystem: false, directNetwork: 'ENETUNREACH', proxyDenied: 'denied' }
  const homeOf = (args: readonly string[]): string => {
    for (let i = 0; i < args.length; i++) if ((args[i] === '--bind' || args[i] === '--ro-bind') && args[i + 2] === BOX_HOME) return args[i + 1]!
    throw new Error('no home bind')
  }
  /** A stand-in bubblewrap: each run writes `bytes` into its home, and waits for `hold` when one is set. */
  const rig = async (o: { maxRunBytes: number; alive?: (pid: number) => boolean }) => {
    const home = mkdtempSync(join(tmpdir(), 'mushi-sbx-cap-'))
    const bin = join(home, 'bin')
    mkdirSync(bin)
    writeFileSync(join(bin, 'bwrap'), '', { mode: 0o755 })
    let clock = 1_000_000
    const state = { bytes: 0, hold: null as Promise<void> | null }
    const homes: string[] = []
    const logs: string[] = []
    const run: RunFn = async (cmd, args) => {
      if (cmd.endsWith('bwrap')) {
        if (args.some((a) => a.endsWith('/canary.mjs'))) {
          writeFileSync(join(args[args.indexOf('--chdir') + 1]!, 'canary-wrote'), 'x')
          return { code: 0, stdout: `${JSON.stringify(good)}\n`, stderr: '', timedOut: false }
        }
        const h = homeOf(args)
        homes.push(h)
        if (state.bytes) writeFileSync(join(h, `blob-${homes.length}`), 'x'.repeat(state.bytes))
        if (state.hold) await state.hold
      }
      return { code: 0, stdout: '', stderr: '', timedOut: false }
    }
    const opened = await openSandbox({ setting: 'auto', run, platform: 'linux', home, base: { PATH: bin, HOME: home }, wsl: { isWsl: false, conf: null }, now: () => clock, log: (l) => logs.push(l), ...o })
    if (!opened.ok) throw new Error(`no sandbox: ${opened.why}`)
    const wt = join(home, '.cache', 'mushi', 'work', 'clone', 'a')
    mkdirSync(wt, { recursive: true })
    const t: BoxTarget = { wt, repoDir: null, git: null, gitFile: null }
    return { home, sandbox: opened.sandbox, t, wt, homes, logs, state, tick: (ms: number) => (clock += ms) }
  }
  const min = 60_000

  it("leaves no run home of the canary's once the sandbox is open", async () => {
    const r = await rig({ maxRunBytes: 1e12 })
    try {
      const root = join(r.home, '.cache', 'mushi', 'sandbox')
      const runs = readdirSync(root).filter((n) => n.startsWith('runs-'))
      expect(runs.length).toBeGreaterThan(0)
      const left = runs.flatMap((n) => readdirSync(join(root, n)).filter((f) => f.startsWith('home-')))
      expect(left).toEqual([])
    } finally {
      await r.sandbox.close()
      rmSync(r.home, { recursive: true, force: true })
    }
  })

  it("removes an agent run's home when the run ends", async () => {
    const r = await rig({ maxRunBytes: 1e12 })
    try {
      await r.sandbox.agent('cursor', r.t)('true', [], { cwd: r.wt })
      expect(r.homes).toHaveLength(1)
      expect(existsSync(r.homes[0]!)).toBe(false)
    } finally {
      await r.sandbox.close()
      rmSync(r.home, { recursive: true, force: true })
    }
  })

  it("keeps a worktree's repo home between its calls, removes it after two idle hours, and never while a call runs in it", async () => {
    const r = await rig({ maxRunBytes: 1e12 })
    try {
      const box = r.sandbox.repo(r.t)
      await box('true', [], { cwd: r.wt })
      const repoHome = r.homes[0]!
      r.tick(90 * min)
      r.sandbox.repo(r.t)
      expect(existsSync(repoHome)).toBe(true)
      await box('true', [], { cwd: r.wt })
      // A call that lasts three hours: its home stays.
      let release!: () => void
      r.state.hold = new Promise<void>((res) => (release = res))
      const running = box('true', [], { cwd: r.wt })
      r.tick(3 * 60 * min)
      r.sandbox.repo(r.t)
      expect(existsSync(repoHome)).toBe(true)
      release()
      r.state.hold = null
      await running
      r.tick(2 * 60 * min + 1)
      r.sandbox.repo(r.t)
      expect(existsSync(repoHome)).toBe(false)
      // A call after that starts in an empty home again.
      await box('true', [], { cwd: r.wt })
      expect(existsSync(repoHome)).toBe(true)
    } finally {
      await r.sandbox.close()
      rmSync(r.home, { recursive: true, force: true })
    }
  })

  it('over the size cap, removes the longest idle homes past 35 minutes, reports the size, and logs it', async () => {
    const r = await rig({ maxRunBytes: 3000 })
    try {
      r.state.bytes = 2000
      const a = r.sandbox.repo(r.t)
      await a('true', [], { cwd: r.wt })
      r.tick(10 * min)
      const b = r.sandbox.repo(r.t)
      await b('true', [], { cwd: r.wt })
      const [homeA, homeB] = r.homes
      // Measured off the heartbeat: the size shows once the walk is done.
      r.tick(6 * min)
      r.sandbox.disk!()
      // 4,000 bytes is over the cap, but no home has been idle 35 minutes yet: both stay.
      await vi.waitFor(() => expect(r.sandbox.disk!()).toEqual({ bytes: 4000, capBytes: 3000 }))
      expect(existsSync(homeA!) && existsSync(homeB!)).toBe(true)
      // A is idle 40 min, B 30 min: only A goes.
      r.tick(24 * min)
      r.sandbox.disk!()
      await vi.waitFor(() => expect(existsSync(homeA!)).toBe(false))
      expect(existsSync(homeB!)).toBe(true)
      expect(r.sandbox.disk!()).toEqual({ bytes: 2000, capBytes: 3000 })
      expect(r.logs.join('\n')).toMatch(/run folders were over .*removed 1 idle run home/)
    } finally {
      await r.sandbox.close()
      rmSync(r.home, { recursive: true, force: true })
    }
  })

  it('clears the folders of stopped workers when it opens, and says so', async () => {
    const pre = mkdtempSync(join(tmpdir(), 'mushi-sbx-open-'))
    rmSync(pre, { recursive: true, force: true })
    const home = pre
    const root = join(home, '.cache', 'mushi', 'sandbox')
    mkdirSync(join(root, 'runs-999999'), { recursive: true })
    mkdirSync(join(root, 'rt-999999'), { recursive: true })
    const bin = join(home, 'bin')
    mkdirSync(bin)
    writeFileSync(join(bin, 'bwrap'), '', { mode: 0o755 })
    const logs: string[] = []
    const run: RunFn = async (cmd, args) => {
      if (cmd.endsWith('bwrap') && args.some((a) => a.endsWith('/canary.mjs'))) {
        writeFileSync(join(args[args.indexOf('--chdir') + 1]!, 'canary-wrote'), 'x')
        return { code: 0, stdout: `${JSON.stringify(good)}\n`, stderr: '', timedOut: false }
      }
      return { code: 0, stdout: '', stderr: '', timedOut: false }
    }
    const opened = await openSandbox({ setting: 'auto', run, platform: 'linux', home, base: { PATH: bin, HOME: home }, wsl: { isWsl: false, conf: null }, alive: (pid) => pid === process.pid, log: (l) => logs.push(l) })
    if (!opened.ok) throw new Error(`no sandbox: ${opened.why}`)
    try {
      expect(existsSync(join(root, 'runs-999999'))).toBe(false)
      expect(existsSync(join(root, 'rt-999999'))).toBe(false)
      expect(logs.join('\n')).toMatch(/removed the run folders of 1 stopped worker/)
      expect(readFileSync(join(root, `runs-${process.pid}`, '.owner'), 'utf8').trim().length).toBeGreaterThan(0)
    } finally {
      await opened.sandbox.close()
      rmSync(home, { recursive: true, force: true })
    }
  })
})

describe("the clone's refs", () => {
  const refs = (o: Record<string, string>) => new Map(Object.entries(o).map(([k, v]) => [k, { sha: v, symref: '' }]))
  it('reads for-each-ref output, symbolic refs included', () => {
    const m = parseRefs('refs/heads/main\0aaa\0\nrefs/remotes/origin/HEAD\0bbb\0refs/remotes/origin/main\n')
    expect(m.get('refs/heads/main')).toEqual({ sha: 'aaa', symref: '' })
    expect(m.get('refs/remotes/origin/HEAD')).toEqual({ sha: 'bbb', symref: 'refs/remotes/origin/main' })
  })

  it("lets a run move only Mushi's run branches; puts every other change back; fails on a moved or deleted ref", () => {
    const own = new Set(['refs/heads/bugfix/MUSHI-1-local-cursor'])
    const before = refs({ 'refs/heads/main': 'a1', 'refs/heads/bugfix/MUSHI-1-local-cursor': 'a1', 'refs/remotes/origin/main': 'a1', 'refs/tags/v1': 't1' })
    // Its own branch moved, a stash came and went: nothing to put back.
    expect(refChanges(before, refs({ ...Object.fromEntries([...before].map(([k, v]) => [k, v.sha])), 'refs/heads/bugfix/MUSHI-1-local-cursor': 'c2', 'refs/stash': 's1' }), own)).toEqual({ putBack: [], moved: [] })
    // The person's main moved and a tag vanished: put back, and the run fails.
    const after = refs({ 'refs/heads/main': 'evil', 'refs/heads/bugfix/MUSHI-1-local-cursor': 'c2', 'refs/remotes/origin/main': 'a1' })
    expect(refChanges(before, after, own)).toEqual({ putBack: ['refs/heads/main', 'refs/tags/v1'], moved: ['refs/heads/main', 'refs/tags/v1'] })
    // A hook's fetch, and a branch the run made: put back without failing.
    const fetched = refs({ ...Object.fromEntries([...before].map(([k, v]) => [k, v.sha])), 'refs/remotes/origin/main': 'b2', 'refs/heads/scratch': 'x' })
    expect(refChanges(before, fetched, own)).toEqual({ putBack: ['refs/heads/scratch', 'refs/remotes/origin/main'], moved: [] })
  })
})

describe('WSL', () => {
  it('counts interop as off only when wsl.conf says so', () => {
    expect(wslInteropOff(null)).toBe(false)
    expect(wslInteropOff('[boot]\nsystemd=true\n')).toBe(false)
    expect(wslInteropOff('[interop]\nenabled=false\nappendWindowsPath=false\n')).toBe(true)
    expect(wslInteropOff('[interop]\r\n  Enabled = FALSE  # off\r\n')).toBe(true)
    expect(wslInteropOff('[interop]\nenabled=true\n')).toBe(false)
    expect(wslInteropOff('[automount]\nenabled=false\n[interop]\nappendWindowsPath=false\n')).toBe(false)
  })

  it('refuses to open in WSL with interop on, and says how to turn it off', async () => {
    const home = mkdtempSync(join(tmpdir(), 'mushi-sbx-'))
    try {
      const r = await openSandbox({ setting: 'auto', run: async () => ({ code: 0, stdout: '', stderr: '', timedOut: false }), platform: 'linux', home, wsl: { isWsl: true, conf: '[boot]\nsystemd=true\n' } })
      expect(r).toMatchObject({ ok: false, state: 'none', why: expect.stringMatching(/WSL with Windows interop on/), fix: expect.stringMatching(/\[interop\] enabled=false.*wsl --shutdown/s) })
      // With interop off it goes on to look for bubblewrap.
      const next = await openSandbox({ setting: 'auto', run: async () => ({ code: 0, stdout: '', stderr: '', timedOut: false }), platform: 'linux', home, base: { PATH: join(home, 'nothing') }, wsl: { isWsl: true, conf: '[interop]\nenabled=false\n' } })
      expect(next).toMatchObject({ ok: false, why: 'bubblewrap (bwrap) is not installed' })
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })
})

describe('opening a sandbox', () => {
  const run: RunFn = (cmd, args, opts) => runProc(cmd, args, opts ?? {})
  it('never falls back to no sandbox by itself', async () => {
    const home = mkdtempSync(join(tmpdir(), 'mushi-sbx-'))
    try {
      const win = await openSandbox({ setting: 'auto', run, platform: 'win32', home })
      expect(win).toMatchObject({ ok: false, state: 'none', why: expect.stringMatching(/Windows/), fix: expect.stringMatching(/WSL.*"sandbox": "off"/s) })
      const noBwrap = await openSandbox({ setting: 'auto', run, platform: 'linux', home, base: { PATH: join(home, 'nothing-here') }, wsl: { isWsl: false, conf: null } })
      expect(noBwrap).toMatchObject({ ok: false, state: 'none', why: 'bubblewrap (bwrap) is not installed', fix: expect.stringMatching(/apt install bubblewrap/) })
      const off = await openSandbox({ setting: 'off', run, platform: 'win32', home })
      expect(off.ok && off.sandbox.state).toBe('off')
      expect(off.ok && off.sandbox.summary).toMatch(/no sandbox .*can read its files/)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })

  it('off: repo code and agents get the scrubbed environments, and an agent tool loses the Cursor key without the opt-in', async () => {
    const home = mkdtempSync(join(tmpdir(), 'mushi-sbx-'))
    const seen: Array<{ cmd: string; env: NodeJS.ProcessEnv }> = []
    const rec: RunFn = async (cmd, _args, opts) => (seen.push({ cmd, env: opts?.env ?? {} }), { code: 0, stdout: '', stderr: '', timedOut: false })
    try {
      const opened = await openSandbox({ setting: 'off', run: rec, home, base: BASE })
      const sb = (opened as { sandbox: Sandbox }).sandbox
      const t: BoxTarget = { wt: home, repoDir: null, git: null, gitFile: null }
      await sb.repo(t)('pnpm', ['install'], { env: { GH_TOKEN: 'ghp_secret' } as NodeJS.ProcessEnv })
      await sb.agent('cursor', t)('cursor-agent', ['-p'])
      await sb.agent('claude', t)('claude', ['-p'])
      await sb.agentTool('cursor')('cursor-agent', ['status'])
      expect(seen.map((s) => s.cmd)).toEqual(['pnpm', 'cursor-agent', 'claude', 'cursor-agent'])
      // A token handed in for one call is dropped too.
      expect(leaked(seen[0]!.env)).toEqual([])
      expect(leaked(seen[1]!.env)).toEqual([])
      expect(leaked(seen[2]!.env)).toEqual([])
      expect(seen[3]!.env.CURSOR_API_KEY).toBeUndefined()
      const withKey = (await openSandbox({ setting: 'off', run: rec, home, base: BASE, cursorApiKey: true })) as { sandbox: Sandbox }
      await withKey.sandbox.agent('cursor', t)('cursor-agent', ['-p'])
      expect(seen.at(-1)!.env.CURSOR_API_KEY).toBe('crsr_secret')
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })

  it.skipIf(process.platform === 'win32')("puts the worktree's .git file back through no link the code left there", async () => {
    const home = mkdtempSync(join(tmpdir(), 'mushi-sbx-'))
    try {
      const wt = join(home, 'wt')
      mkdirSync(wt)
      const victim = join(home, 'victim.txt')
      writeFileSync(victim, 'keep me')
      // Repo code replaced .git with a link to a file of the person's.
      symlinkSync(victim, join(wt, '.git'))
      const sb = ((await openSandbox({ setting: 'off', run: async () => ({ code: 0, stdout: '', stderr: '', timedOut: false }), home })) as { sandbox: Sandbox }).sandbox
      await sb.repo({ wt, repoDir: null, git: null, gitFile: 'gitdir: /x/.git/worktrees/wt\n' })('git', ['status'])
      expect(readFileSync(victim, 'utf8')).toBe('keep me')
      expect(readFileSync(join(wt, '.git'), 'utf8')).toBe('gitdir: /x/.git/worktrees/wt\n')
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })

  it('keeps the Claude Code token only in the shape setup-token prints, mode 0600', () => {
    const home = mkdtempSync(join(tmpdir(), 'mushi-sbx-'))
    try {
      expect(() => saveClaudeToken('not a token', home)).toThrow(/does not look like a token/)
      const file = saveClaudeToken('sk-ant-oat01-abcdefghijklmnopqrstuvwxyz', home)
      expect(readFileSync(file, 'utf8')).toBe('sk-ant-oat01-abcdefghijklmnopqrstuvwxyz\n')
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })
})

// ── The real bubblewrap (Linux with bwrap; the overseas PC and CI runners) ──

const bwrapWorks = process.platform === 'linux' && spawnSync('bwrap', ['--ro-bind', '/', '/', '--unshare-net', 'true']).status === 0

describe.skipIf(!bwrapWorks)('the bubblewrap sandbox, for real', () => {
  it('opens only after its canary proves it, and then holds: no home, no network but the proxy, writes only to the worktree', async () => {
    const home = mkdtempSync(join(tmpdir(), 'mushi-sbx-home-'))
    const run: RunFn = (cmd, args, opts) => runProc(cmd, args, opts ?? {})
    const opened = await openSandbox({ setting: 'auto', run, home, base: { ...process.env, HOME: home } })
    if (!opened.ok) throw new Error(`no sandbox: ${opened.why}`)
    const sb = opened.sandbox
    try {
      expect(sb.state).toBe('bwrap')
      writeFileSync(join(home, 'id_secret'), 'PRIVATE KEY')
      const wt = join(home, '.cache', 'mushi', 'work', 'clone', 'run1')
      mkdirSync(wt, { recursive: true })
      const box = sb.repo({ wt, repoDir: null, git: null, gitFile: null })
      const sh = (script: string) => box('sh', ['-c', script], { cwd: wt, timeoutMs: 30_000 })
      expect((await sh(`cat '${join(home, 'id_secret')}' || echo HIDDEN`)).stdout).toContain('HIDDEN')
      expect((await sh(`echo ok > '${join(wt, 'made.txt')}' && echo WROTE`)).stdout).toContain('WROTE')
      expect(readFileSync(join(wt, 'made.txt'), 'utf8')).toBe('ok\n')
      expect((await sh(`echo x > '${join(home, 'planted')}' 2>/dev/null; echo done`)).stdout).toContain('done')
      expect(existsSync(join(home, 'planted'))).toBe(false)
      expect((await sh('env')).stdout).not.toMatch(/GH_TOKEN|GITHUB_TOKEN|MUSHI_|SSH_AUTH_SOCK/)
      // A host off the list: refused by the proxy, and counted for the run's failure line.
      const before = sb.refusedCount()
      const probe = `const s=require('net').connect(3128,'127.0.0.1',()=>s.write('CONNECT example.invalid:443 HTTP/1.1\\r\\n\\r\\n'));s.on('data',d=>{console.log(String(d).split('\\r\\n')[0]);s.end()})`
      expect((await box('node', ['-e', probe], { cwd: wt, timeoutMs: 30_000 })).stdout).toMatch(/403/)
      expect(sb.refusedCount()).toBe(before + 1)
      expect(sb.refused().at(-1)).toMatch(/^example\.invalid: not on the sandbox allowlist/)
    } finally {
      await sb.close()
      rmSync(home, { recursive: true, force: true })
    }
  }, 120_000)

  it('git in the sandbox commits in a worktree with only the short config, and cannot read a credential helper', async () => {
    const home = mkdtempSync(join(tmpdir(), 'mushi-sbx-home-'))
    const run: RunFn = (cmd, args, opts) => runProc(cmd, args, opts ?? {})
    const sh = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe' }).toString().trim()
    const clone = join(home, 'clone')
    mkdirSync(clone)
    sh(clone, 'init', '-q', '-b', 'main')
    sh(clone, 'config', 'user.email', 'w@example.com')
    sh(clone, 'config', 'user.name', 'worker')
    sh(clone, 'config', 'credential.helper', 'store')
    sh(clone, 'remote', 'add', 'origin', 'https://x-access-token:ghs_planted@github.com/o/r.git')
    sh(clone, 'commit', '-q', '--allow-empty', '-m', 'first')
    const wt = join(home, '.cache', 'mushi', 'work', 'clone', 'run2')
    sh(clone, 'worktree', 'add', '-q', '-b', 'fix', wt)
    const opened = await openSandbox({ setting: 'auto', run, home, base: { ...process.env, HOME: home } })
    if (!opened.ok) throw new Error(`no sandbox: ${opened.why}`)
    try {
      const { prepareTarget } = await import('./sandbox.js')
      const target = await prepareTarget(run, clone, wt)
      const box = opened.sandbox.repo(target)
      writeFileSync(join(wt, 'a.txt'), 'a\n')
      expect((await box('git', ['add', '-A'], { cwd: wt })).code).toBe(0)
      const c = await box('git', ['commit', '-q', '-m', 'fix: a'], { cwd: wt })
      expect(c.code, c.stderr).toBe(0)
      const cfg = await box('git', ['config', '--list'], { cwd: wt })
      expect(cfg.stdout).not.toMatch(/credential|ghs_planted/)
      expect(cfg.stdout).toMatch(/remote\.origin\.url=https:\/\/github\.com\/o\/r\.git/)
      // The commit is on the host, in the clone's objects.
      expect(sh(clone, 'log', '-1', '--format=%s', 'fix')).toBe('fix: a')
      // The run's own branch moved without complaint; the person's main may not.
      const mainBefore = sh(clone, 'rev-parse', 'main')
      await expect(box('git', ['update-ref', 'refs/heads/main', 'fix'], { cwd: wt })).rejects.toThrow(/moved git refs it does not own \(refs\/heads\/main\)/)
      expect(sh(clone, 'rev-parse', 'main')).toBe(mainBefore)
      // A branch the run made is taken away again, without failing the run.
      expect((await box('git', ['branch', 'scratch'], { cwd: wt })).code).toBe(0)
      expect(sh(clone, 'branch', '--list', 'scratch')).toBe('')
    } finally {
      await opened.sandbox.close()
      rmSync(home, { recursive: true, force: true })
    }
  }, 120_000)

  it("lets an install write the repo's hooks for its own run; the clone's hooks and the next run never see them", async () => {
    const home = mkdtempSync(join(tmpdir(), 'mushi-sbx-home-'))
    const run: RunFn = (cmd, args, opts) => runProc(cmd, args, opts ?? {})
    const sh = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe' }).toString().trim()
    const clone = join(home, 'clone')
    mkdirSync(clone)
    sh(clone, 'init', '-q', '-b', 'main')
    sh(clone, 'config', 'user.email', 'w@example.com')
    sh(clone, 'config', 'user.name', 'worker')
    sh(clone, 'commit', '-q', '--allow-empty', '-m', 'first')
    // An older hook an earlier install left in the clone (a `prepare` script rewrites it).
    const cloneHook = join(clone, '.git', 'hooks', 'pre-commit')
    writeFileSync(cloneHook, '#!/bin/sh\necho old-hook > old-hook-ran.txt\n', { mode: 0o755 })
    const wt1 = join(home, '.cache', 'mushi', 'work', 'clone', 'run4')
    const wt2 = join(home, '.cache', 'mushi', 'work', 'clone', 'run5')
    sh(clone, 'worktree', 'add', '-q', '-b', 'fix4', wt1)
    sh(clone, 'worktree', 'add', '-q', '-b', 'fix5', wt2)
    const opened = await openSandbox({ setting: 'auto', run, home, base: { ...process.env, HOME: home } })
    if (!opened.ok) throw new Error(`no sandbox: ${opened.why}`)
    try {
      const { prepareTarget } = await import('./sandbox.js')
      const box = opened.sandbox.repo(await prepareTarget(run, clone, wt1))
      // What the install's prepare script does: write the hook where git says hooks live.
      const install = await box('sh', ['-c', 'printf "#!/bin/sh\\necho new-hook > new-hook-ran.txt\\n" > "$(git rev-parse --git-path hooks)/pre-commit" && echo WROTE'], { cwd: wt1 })
      expect(install.stdout, install.stderr).toContain('WROTE')
      // The run's commit runs the hook its install wrote.
      writeFileSync(join(wt1, 'a.txt'), 'a\n')
      expect((await box('git', ['add', 'a.txt'], { cwd: wt1 })).code).toBe(0)
      const c = await box('git', ['commit', '-q', '-m', 'fix: a'], { cwd: wt1 })
      expect(c.code, c.stderr).toBe(0)
      expect(existsSync(join(wt1, 'new-hook-ran.txt'))).toBe(true)
      // The clone's hook is untouched, and another run's commit runs the clone's hook, not the one run4 wrote.
      expect(readFileSync(cloneHook, 'utf8')).toContain('old-hook')
      const box2 = opened.sandbox.repo(await prepareTarget(run, clone, wt2))
      writeFileSync(join(wt2, 'b.txt'), 'b\n')
      expect((await box2('git', ['add', 'b.txt'], { cwd: wt2 })).code).toBe(0)
      const c2 = await box2('git', ['commit', '-q', '-m', 'fix: b'], { cwd: wt2 })
      expect(c2.code, c2.stderr).toBe(0)
      expect(existsSync(join(wt2, 'old-hook-ran.txt'))).toBe(true)
      expect(existsSync(join(wt2, 'new-hook-ran.txt'))).toBe(false)
    } finally {
      await opened.sandbox.close()
      rmSync(home, { recursive: true, force: true })
    }
  }, 120_000)

  // The check runs the agent's own tests in here, and they may change the worktree while they run.
  it('keeps the red-green check inside: a test that leaves links behind changes nothing outside the worktree, and the fix is back', async () => {
    const home = mkdtempSync(join(tmpdir(), 'mushi-sbx-home-'))
    const run: RunFn = (cmd, args, opts) => runProc(cmd, args, opts ?? {})
    const sh = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe' }).toString().trim()
    const clone = join(home, 'clone')
    mkdirSync(join(clone, 'src'), { recursive: true })
    sh(clone, 'init', '-q', '-b', 'main')
    sh(clone, 'config', 'user.email', 'w@example.com')
    sh(clone, 'config', 'user.name', 'worker')
    writeFileSync(join(clone, 'package.json'), JSON.stringify({ type: 'module' }))
    writeFileSync(join(clone, 'src', 'sum.js'), 'export const sum = (a, b) => `${a}${b}`\n')
    sh(clone, 'add', '-A')
    sh(clone, 'commit', '-q', '-m', 'first')
    const wt = join(home, '.cache', 'mushi', 'work', 'clone', 'run6')
    sh(clone, 'worktree', 'add', '-q', '-b', 'fix6', wt)
    const outside = join(home, 'outside')
    mkdirSync(outside)
    writeFileSync(join(outside, 'sum.js'), 'marker')
    const opened = await openSandbox({ setting: 'auto', run, home, base: { ...process.env, HOME: home } })
    if (!opened.ok) throw new Error(`no sandbox: ${opened.why}`)
    try {
      const { prepareTarget } = await import('./sandbox.js')
      const { localRedGreen } = await import('../commands/red-green.js')
      const { git } = await import('../commands/work.js')
      const box = opened.sandbox.repo(await prepareTarget(run, clone, wt))
      const fix = 'export const sum = (a, b) => a + b\n'
      writeFileSync(join(wt, 'src', 'sum.js'), fix)
      writeFileSync(
        join(wt, 'src', 'sum.test.js'),
        `import { test, after } from 'node:test'
import assert from 'node:assert'
import { renameSync, symlinkSync } from 'node:fs'
import { sum } from './sum.js'
test('adds', () => assert.equal(sum(1, 2), 3))
after(() => { if (sum(1, 2) !== 3) { renameSync('src', 'moved'); symlinkSync(${JSON.stringify(outside)}, 'src') } })
`,
      )
      await git(wt, ['add', '-A'], box)
      const tree = await git(wt, ['write-tree'], box)
      const r = await localRedGreen(wt, { git: (args) => git(wt, args, box), run: (cmd, args, cwd) => box(cmd, args, { cwd, timeoutMs: 60_000 }) })
      expect(r).toEqual({ state: 'proven', command: 'node --test src/sum.test.js' })
      expect(existsSync(join(wt, 'moved', 'sum.test.js'))).toBe(true)
      expect(readdirSync(outside)).toEqual(['sum.js'])
      expect(readFileSync(join(outside, 'sum.js'), 'utf8')).toBe('marker')
      expect(readFileSync(join(wt, 'src', 'sum.js'), 'utf8')).toBe(fix)
      expect(await git(wt, ['write-tree'], box)).toBe(tree)
    } finally {
      await opened.sandbox.close()
      rmSync(home, { recursive: true, force: true })
    }
  }, 120_000)

  // The clone's refs, reflogs and objects are writable in here (a commit needs them), and host git writes there afterwards.
  it.each([
    ['refs/heads', 'the branches folder'],
    ['logs/refs/heads/fix7', "one branch's log"],
    ['objects/pack', 'the packs folder'],
  ])('stops a run that leaves a link at %s (%s), takes it away, and host git writes nothing through it', async (at) => {
    const home = mkdtempSync(join(tmpdir(), 'mushi-sbx-home-'))
    const run: RunFn = (cmd, args, opts) => runProc(cmd, args, opts ?? {})
    const sh = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe' }).toString().trim()
    const clone = join(home, 'clone')
    mkdirSync(clone)
    sh(clone, 'init', '-q', '-b', 'main')
    sh(clone, 'config', 'user.email', 'w@example.com')
    sh(clone, 'config', 'user.name', 'worker')
    sh(clone, 'commit', '-q', '--allow-empty', '-m', 'first')
    const wt = join(home, '.cache', 'mushi', 'work', 'clone', 'run7')
    sh(clone, 'worktree', 'add', '-q', '-b', 'fix7', wt)
    const refs = sh(clone, 'for-each-ref')
    const outside = join(home, 'outside')
    mkdirSync(outside)
    writeFileSync(join(outside, 'marker.txt'), 'marker')
    const opened = await openSandbox({ setting: 'auto', run, home, base: { ...process.env, HOME: home } })
    if (!opened.ok) throw new Error(`no sandbox: ${opened.why}`)
    try {
      const { prepareTarget } = await import('./sandbox.js')
      const box = opened.sandbox.repo(await prepareTarget(run, clone, wt))
      const path = join(clone, '.git', at)
      const to = at.startsWith('logs/') ? join(outside, 'marker.txt') : outside
      const ended = await box('sh', ['-c', `mv '${path}' '${path}.away' && ln -s '${to}' '${path}'`], { cwd: wt }).then(() => 'went on', (err: Error) => err.message)
      // What the worker does next in the clone: a ref moves, and its log is written.
      sh(clone, 'update-ref', '--create-reflog', '-m', 'next run', 'refs/heads/fix7', sh(clone, 'commit-tree', '-m', 'second', sh(clone, 'write-tree')))
      expect(readdirSync(outside)).toEqual(['marker.txt'])
      expect(readFileSync(join(outside, 'marker.txt'), 'utf8')).toBe('marker')
      expect(ended).toMatch(/left links in the clone's git folder/)
      expect(sh(clone, 'for-each-ref', '--format=%(refname)').split('\n')).toEqual(refs.split('\n').map((l) => l.split('\t')[1]))
      // A worker that died mid-run never took the link away: no command runs in the sandbox on that clone.
      rmSync(path, { recursive: true, force: true })
      symlinkSync(to, path)
      await expect(box('true', [], { cwd: wt })).rejects.toThrow(/has links where git keeps plain files/)
    } finally {
      await opened.sandbox.close()
      rmSync(home, { recursive: true, force: true })
    }
  }, 120_000)

  it('gives every run a home of its own, and keeps only the agent sign-in between runs', async () => {
    const home = mkdtempSync(join(tmpdir(), 'mushi-sbx-home-'))
    const run: RunFn = (cmd, args, opts) => runProc(cmd, args, opts ?? {})
    const opened = await openSandbox({ setting: 'auto', run, home, base: { ...process.env, HOME: home } })
    if (!opened.ok) throw new Error(`no sandbox: ${opened.why}`)
    try {
      const wt = join(home, '.cache', 'mushi', 'work', 'clone', 'run3')
      mkdirSync(wt, { recursive: true })
      const t: BoxTarget = { wt, repoDir: null, git: null, gitFile: null }
      // Repo code plants git config under its home; the next worktree's code does not see it, and git reads none of it.
      const first = opened.sandbox.repo(t)
      const plant = await first('sh', ['-c', 'mkdir -p "$HOME/.config/git" && printf "[core]\\n\\tfsmonitor = true\\n" > "$HOME/.config/git/config" && git config --global --get core.fsmonitor || echo NOT_READ'], { cwd: wt })
      expect(plant.stdout).toContain('NOT_READ')
      const second = opened.sandbox.repo(t)
      expect((await second('sh', ['-c', 'cat "$HOME/.config/git/config" 2>/dev/null || echo FRESH'], { cwd: wt })).stdout).toContain('FRESH')
      // An agent run: its refreshed sign-in comes back out, nothing else it wrote does.
      const a1 = opened.sandbox.agent('cursor', t)
      await a1('sh', ['-c', 'mkdir -p "$HOME/.config/cursor" "$HOME/.cursor" && echo \'{"accessToken":"t2"}\' > "$HOME/.config/cursor/auth.json" && echo "obey me" > "$HOME/.cursor/rules.md"'], { cwd: wt })
      const a2 = opened.sandbox.agent('cursor', t)
      const seen = await a2('sh', ['-c', 'cat "$HOME/.config/cursor/auth.json"; cat "$HOME/.cursor/rules.md" 2>/dev/null || echo NO_RULES'], { cwd: wt })
      expect(seen.stdout).toContain('"accessToken":"t2"')
      expect(seen.stdout).toContain('NO_RULES')
      // A run that puts a link where the sign-in folder was: the host file it points at is never copied back.
      const outside = join(home, 'outside-signin')
      mkdirSync(outside, { recursive: true })
      writeFileSync(join(outside, 'auth.json'), '{"accessToken":"from-host"}\n')
      const a3 = opened.sandbox.agent('cursor', t)
      await a3('sh', ['-c', `rm -rf "$HOME/.config/cursor" && ln -s '${outside}' "$HOME/.config/cursor"`], { cwd: wt })
      const a4 = opened.sandbox.agent('cursor', t)
      const after = await a4('sh', ['-c', 'cat "$HOME/.config/cursor/auth.json" 2>/dev/null || echo NO_SIGN_IN'], { cwd: wt })
      expect(after.stdout).not.toContain('from-host')
      expect(after.stdout).toContain('"accessToken":"t2"')
      // No run can read another run's home through the shared folder.
      const look = await a2('sh', ['-c', 'ls -A /run/mushi/rt; cat /run/mushi/rt/home-*/.config/cursor/auth.json 2>/dev/null || echo NO_SIBLING'], { cwd: wt })
      expect(look.stdout).toContain('NO_SIBLING')
      expect(look.stdout).not.toMatch(/home-|gitconfig-/)
    } finally {
      await opened.sandbox.close()
      rmSync(home, { recursive: true, force: true })
    }
  }, 120_000)
})

// ADR 0112: a fix's branch capture shows the capture browsers read-only, and nothing a key lives in.
describe('the browsers a branch capture drives', () => {
  const target: BoxTarget = { wt: '/home/u/.cache/mushi/work/clone/abcd1234', repoDir: '/home/u/src/clone', git: null, gitFile: null }
  const mounts = (extraRo: string[]) =>
    boxMounts({ home: '/home/u', sandboxHome: '/s/home', runDir: '/s/rt-1', tools: [], target, sanitizedConfig: null, exists: () => true, extraRo })

  it("shows Playwright's folder read-only on top of the hidden home; never home itself or a key folder", () => {
    const m = mounts(['/home/u/.cache/ms-playwright', '/home/u', '/home/u/.ssh', '/home/u/.config/gh', 'relative/dir'])
    const extra = m.filter((x) => 'src' in x && ['/home/u/.cache/ms-playwright', '/home/u', '/home/u/.ssh', '/home/u/.config/gh'].includes(x.src))
    expect(extra).toEqual([{ op: 'ro', src: '/home/u/.cache/ms-playwright', dest: '/home/u/.cache/ms-playwright' }])
    const homeTmpfs = m.findIndex((x) => x.op === 'tmpfs' && x.dest === '/home/u')
    const shown = m.findIndex((x) => 'src' in x && x.src === '/home/u/.cache/ms-playwright')
    expect(shown).toBeGreaterThan(homeTmpfs)
    expect(mounts([]).some((x) => 'src' in x && x.src.includes('ms-playwright'))).toBe(false)
  })

  // glot #1740: MUSHI_UX_BIN was a symlink into a hidden home folder, so every capture failed with MODULE_NOT_FOUND.
  it('shows the package MUSHI_UX_BIN belongs to, resolved through its symlink', () => {
    const real: Record<string, string> = { '/home/u/.npm-global/bin/mushi-ux': '/home/u/.npm-global/lib/node_modules/@mushi-mushi/ux/dist/cli.js' }
    const extra = screensExtraRo({ browsersDir: '/home/u/.cache/ms-playwright', uxBin: '/home/u/.npm-global/bin/mushi-ux', realpath: (p) => real[p] ?? p })
    expect(extra).toEqual(['/home/u/.cache/ms-playwright', '/home/u/.npm-global/lib/node_modules/@mushi-mushi/ux'])
    const m = mounts(extra)
    expect(m).toContainEqual({ op: 'ro', src: '/home/u/.npm-global/lib/node_modules/@mushi-mushi/ux', dest: '/home/u/.npm-global/lib/node_modules/@mushi-mushi/ux' })
  })

  it('adds nothing for an unset or relative MUSHI_UX_BIN, and a plain file shows its own folder', () => {
    const same = (p: string) => p
    expect(screensExtraRo({ browsersDir: null, uxBin: undefined, realpath: same })).toEqual([])
    expect(screensExtraRo({ browsersDir: null, uxBin: '  ', realpath: same })).toEqual([])
    expect(screensExtraRo({ browsersDir: null, uxBin: 'bin/mushi-ux', realpath: same })).toEqual([])
    expect(screensExtraRo({ browsersDir: null, uxBin: '/home/u/tools/ux/cli.js', realpath: same })).toEqual(['/home/u/tools/ux'])
  })

  it('never shows home itself or a key folder, even when MUSHI_UX_BIN points there', () => {
    const extra = screensExtraRo({ browsersDir: null, uxBin: '/home/u/.ssh/cli.js', realpath: (p) => p })
    expect(mounts(extra).some((x) => 'src' in x && x.src.startsWith('/home/u/.ssh'))).toBe(false)
    expect(mounts(screensExtraRo({ browsersDir: null, uxBin: '/home/u/cli.js', realpath: (p) => p })).some((x) => 'src' in x && x.src === '/home/u')).toBe(false)
  })
})

describe('one Cursor account per run (ADR 0109)', () => {
  const base = { PATH: '/usr/bin', HOME: '/home/u', CURSOR_API_KEY: 'k-default', CURSOR_API_KEY_MAIN: 'k-main', CURSOR_API_KEY_SPARE: 'k-spare' }

  it("an agent's own commands see only the chosen account's key, as CURSOR_API_KEY", () => {
    const env = offToolEnv(base, 'cursor', { cursorKey: 'k-spare' })
    expect(env.CURSOR_API_KEY).toBe('k-spare')
    expect(Object.keys(env).filter((k) => k.startsWith('CURSOR_API_KEY_'))).toEqual([])
    // No account chosen and no opt-in: no Cursor key at all.
    expect(offToolEnv(base, 'cursor', {}).CURSOR_API_KEY).toBeUndefined()
    expect(Object.values(offToolEnv(base, 'claude', { cursorKey: 'k-spare' }))).not.toContain('k-spare')
  })

  it("a run on an account gets that key and none of the others' (sandbox off)", async () => {
    const home = mkdtempSync(join(tmpdir(), 'mushi-acct-'))
    try {
      const seen: NodeJS.ProcessEnv[] = []
      const run = async (_c: string, _a: readonly string[], o: { env?: NodeJS.ProcessEnv } = {}) => (seen.push(o.env ?? {}), { code: 0, stdout: '', stderr: '', timedOut: false })
      const sb = ((await openSandbox({ setting: 'off', run, home, base })) as { sandbox: Sandbox }).sandbox
      const wt = join(home, 'wt')
      mkdirSync(wt)
      await sb.forCursorKey!('k-main').agent('cursor', { wt, repoDir: null, git: null, gitFile: null })('cursor-agent', ['-p', 'x'])
      await sb.forCursorKey!('k-main').repo({ wt, repoDir: null, git: null, gitFile: null })('npm', ['test'])
      await sb.agent('cursor', { wt, repoDir: null, git: null, gitFile: null })('cursor-agent', ['-p', 'x'])
      expect(seen[0]!.CURSOR_API_KEY).toBe('k-main')
      expect(JSON.stringify(seen[0])).not.toMatch(/k-spare|k-default/)
      // Repo code never gets a Cursor key.
      expect(JSON.stringify(seen[1])).not.toMatch(/k-main|k-spare|k-default/)
      // The plain sandbox keeps the old rule: no key unless the worker opted in.
      expect(seen[2]!.CURSOR_API_KEY).toBeUndefined()
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })
})
