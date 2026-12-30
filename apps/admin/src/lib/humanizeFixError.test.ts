import { describe, expect, it } from 'vitest'
import { humanizeFixError } from './humanizeFixError'

describe('humanizeFixError: no relevant code', () => {
  it('points at the web search setting when the fix worker says it is off', () => {
    const h = humanizeFixError(
      'No code context. Turning on "Search the web for known fixes" in Settings → Web tools can help: the agent then also reads how others fixed this error.',
      { category: 'no_relevant_code' },
    )
    expect(h?.hint).toContain('Web search is off')
    expect(h?.action).toEqual({
      label: 'Turn on web search',
      target: { kind: 'route', to: '/settings?tab=tools', hash: 'known-issues-search' },
    })
  })

  it('keeps the re-index advice and Retry otherwise', () => {
    const h = humanizeFixError('No code context.', { category: 'no_relevant_code' })
    expect(h?.hint).toContain('Re-index')
    expect(h?.action?.target).toEqual({ kind: 'retry' })
  })
})

describe('humanizeFixError: review gate', () => {
  // Real error from a 2026-10-16 dispatch on a Sentry web-vital report.
  const COMMENTS_ONLY =
    "review_failed: the proposed change only adds or removes comments, which is not a fix. The report is a Sentry 'Poor FCP' event of 8312ms on /chat with no reproduction steps."

  it('says there was nothing to change, and offers no retry', () => {
    const h = humanizeFixError(COMMENTS_ONLY)
    expect(h?.title).toBe('Mushi Mushi found no code change to make from this report.')
    expect(h?.hint).toContain('fix prompt')
    expect(h?.action).toBeUndefined()
    expect(h?.severity).toBe('hard')
  })

  it('keeps Retry for a patch the agent was unsure of', () => {
    const h = humanizeFixError('review_failed: the patch touches unrelated files')
    expect(h?.title).toBe('The fix agent was not confident in its own patch.')
    expect(h?.action?.target).toEqual({ kind: 'retry' })
  })
})

describe('humanizeFixError: Cursor cannot reach the repo', () => {
  const raw =
    "Cursor API 400 validation_error: Failed to verify existence of branch 'main' in repository kensaurus/yen-yen. Please ensure the branch name is correct."

  it('blames GitHub access, names the repo and offers no retry', () => {
    const h = humanizeFixError(raw)
    expect(h?.title).toBe("Cursor can't see this repository.")
    expect(h?.hint).toContain('kensaurus/yen-yen')
    expect(h?.hint).not.toContain('yen-yen..')
    expect(h?.severity).toBe('hard')
    expect(h?.action?.target).toEqual({ kind: 'external', url: 'https://cursor.com/dashboard?tab=integrations' })
  })

  it('keeps the schema-drift reading for other validation errors', () => {
    expect(humanizeFixError('Cursor API 400 validation_error: Unrecognized key "branchName"')?.title).toBe(
      'Mushi Mushi sent Cursor a field it no longer accepts.',
    )
  })
})

describe('humanizeFixError: the agent explained why it opened no PR', () => {
  it('already fixed: no Retry, by category or by the error line', () => {
    const byCat = humanizeFixError('anything', { category: 'already_fixed' })
    const byText = humanizeFixError('Agent found nothing to change: This crash is already fixed on main.')
    for (const h of [byCat, byText]) {
      expect(h?.title).toBe('The agent found nothing to change.')
      expect(h?.severity).toBe('hard')
      expect(h?.action).toBeUndefined()
    }
  })

  it('not actionable and needs a person: no Retry, by category or by the error line', () => {
    const cases: Array<[string, string, string]> = [
      ['not_actionable', 'Agent found nothing it can tie to code: The event has no stack.', 'The agent found nothing it can tie to code.'],
      ['needs_human', 'Agent says this needs a person: BL-175 still needs a product decision.', 'The agent needs a decision from you.'],
    ]
    for (const [category, line, title] of cases) {
      for (const h of [humanizeFixError('anything', { category }), humanizeFixError(line)]) {
        expect(h?.title).toBe(title)
        expect(h?.severity).toBe('hard')
        expect(h?.action).toBeUndefined()
      }
    }
  })

  it('wrong repo: points at the repos page', () => {
    const h = humanizeFixError('Agent says the code is in another repo: The payout check is not in this repository.')
    expect(h?.title).toBe('The fix belongs in another repo.')
    expect(h?.action?.target).toEqual({ kind: 'route', to: '/repo' })
  })
})

// Report 3a5cb64c (2026-11-20): the story printed this whole Node stack as the step's headline.
describe('humanizeFixError: the local worker could not commit', () => {
  const raw =
    "mushi work: git commit failed: […] at wrapModuleLoad (node:internal/modules/cjs/loader:261:19) / at typescript (file:///C:/x/scripts/viz-token-emit.mjs:28:21) / { / code: 'MODULE_NOT_FOUND', / } / Node.js v26.13.1"

  it('says a pre-commit check failed on a missing dependency, in one plain line', () => {
    const h = humanizeFixError(raw)
    expect(h?.title).toBe("The local worker couldn't commit: a pre-commit check failed (missing dependency).")
    expect(h?.title).not.toMatch(/node:internal|MODULE_NOT_FOUND/)
    expect(h?.raw).toBe(raw)
    expect(h?.known).toBeUndefined()
  })

  // 2026-12-04: a sandboxed commit with no git identity read as a hook failure.
  it('says git has no name and email, not a hook, when the commit lacked an identity', () => {
    const h = humanizeFixError("mushi work: git commit failed: […] *** Please tell me who you are. / fatal: unable to auto-detect email address (got 'x@y.(none)')")
    expect(h?.title).toBe("The local worker couldn't commit: git has no name and email on that machine.")
    expect(h?.hint).toContain('npm i -g @mushi-mushi/cli@latest')
    expect(humanizeFixError('mushi work: git commit failed: Committer identity unknown')?.title).toContain('no name and email')
  })

  it('says a pre-commit check failed when the cause is something else', () => {
    expect(humanizeFixError('mushi work: git commit failed: lint-staged exited with code 1')?.title).toBe(
      "The local worker couldn't commit: a pre-commit check failed.",
    )
  })

  it('names a refused push separately', () => {
    expect(humanizeFixError('mushi work: git push failed: remote: Permission denied')?.title).toBe("The local worker couldn't push the fix branch.")
  })
})

describe('humanizeFixError: size guard (ADR 0075)', () => {
  it('reads a too-large draft as "split it", not as a retryable failure', () => {
    const h = humanizeFixError('too_large: This draft changes 12 files and 640 lines…', { category: 'validation_rejected' })
    expect(h?.title).toBe('This fix is too large for one review.')
    expect(h?.severity).toBe('hard')
    expect(h?.action).toBeUndefined()
  })
})

// ADR 0131 N3/N4, live walk 2026-12-08 (yen-yen 2c2c9046): the repo's own pre-push hook refused the
// push, and the reason read "couldn't push the fix branch … check gh auth status".
describe('a git hook in the repo refused the change', () => {
  const LIVE = "mushi work: git push failed: the repo's pre-push hook refused the change: hook steps failed: knip-all. knip-all: Unused files (16) | Unused dependencies (3) | Unused exports (1) | ELIFECYCLE  Command failed with exit code 1."

  it('names the check, not GitHub sign-in, and never quotes its output', () => {
    const h = humanizeFixError(LIVE)!
    expect(h.title).toBe("Your repo's own push check stopped the fix: knip-all.")
    expect(h.hint).not.toMatch(/gh auth/)
    expect(h.title).not.toMatch(/Unused/)
    expect(h.severity).toBe('hard')
  })

  it('a plain refused push is still the sign-in case', () => {
    expect(humanizeFixError('git push failed: remote: Permission to acme/app.git denied')!.title).toBe("The local worker couldn't push the fix branch.")
  })
})

// The text LlmFailoverError writes (_shared/llm-failover.ts). The server's copy is tested against the
// class itself in packages/server/src/__tests__/humanize-error-quota.test.ts.
describe('humanizeFixError: every AI key is spent', () => {
  const spent = (last: string) => humanizeFixError(`LLM failover: ALL_KEYS_EXHAUSTED for provider anthropic after 2 attempt(s). Last error: ${last}`)

  it.each(['429 rate limit exceeded', '400 invalid_request_error: Your credit balance is too low to access the Anthropic API.'])('says so: %s', (last) => {
    expect(spent(last)).toMatchObject({ title: 'All configured API keys have hit their quota.', action: { label: 'Add backup key' } })
  })

  it('does not call it a quota when the keys were refused', () => {
    expect(spent('401 invalid x-api-key')?.title ?? '').not.toContain('quota')
  })
})
