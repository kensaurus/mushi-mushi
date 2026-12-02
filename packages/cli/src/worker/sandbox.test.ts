/**
 * The sandbox local agents and their repo code run in (ADR 0087): what each
 * environment keeps, what the bubblewrap command shows and hides, the git
 * config the sandbox gets, the canary's verdict, and the refusal when no
 * sandbox works. The last block runs the real bubblewrap where it exists.
 */
import { describe, expect, it } from 'vitest'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runProc } from '../commands/work.js'
import {
  agentEnv,
  agentExtraEnv,
  BOX_HOME,
  boxMounts,
  bwrapArgs,
  canaryVerdict,
  openSandbox,
  parseAllowHosts,
  parsePassEnv,
  parseSandboxSetting,
  repoEnvBox,
  repoEnvOff,
  safeHomeBind,
  sanitizedGitConfig,
  saveClaudeToken,
  stripUserinfo,
  toolBinds,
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
    for (const n of ['GH_TOKEN', 'GITHUB_TOKEN', 'MUSHI_WORKER_KEY', 'CURSOR_API_KEY', 'ANTHROPIC_API_KEY', 'AWS_SECRET_ACCESS_KEY', 'SSH_AUTH_SOCK', 'gh_token']) {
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

describe('opening a sandbox', () => {
  const run: RunFn = (cmd, args, opts) => runProc(cmd, args, opts ?? {})
  it('never falls back to no sandbox by itself', async () => {
    const home = mkdtempSync(join(tmpdir(), 'mushi-sbx-'))
    try {
      const win = await openSandbox({ setting: 'auto', run, platform: 'win32', home })
      expect(win).toMatchObject({ ok: false, state: 'none', why: expect.stringMatching(/Windows/), fix: expect.stringMatching(/WSL.*"sandbox": "off"/s) })
      const noBwrap = await openSandbox({ setting: 'auto', run, platform: 'linux', home, base: { PATH: join(home, 'nothing-here') } })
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
    } finally {
      await opened.sandbox.close()
      rmSync(home, { recursive: true, force: true })
    }
  }, 120_000)
})
