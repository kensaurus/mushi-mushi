/**
 * FILE: packages/server/supabase/functions/_shared/humanize-error.ts
 * PURPOSE: Converts a raw fix-attempt error string into a human-readable
 *          title, hint, and optional action (server-side notifications).
 *
 * SYNC NOTE: Keep identical to apps/admin/src/lib/humanizeFixError.ts.
 * Enforced by scripts/check-humanize-parity.mjs (part of check:drift).
 */

export interface HumanizedFixError {
  /** ≤ 70 chars, sentence case, ends in a period. */
  title: string;
  /** 1-2 sentences, friendly. */
  hint: string;
  /** soft = retry might work; hard = user must change config. */
  severity: 'soft' | 'hard';
  action?: {
    label: string;
    target:
      | { kind: 'route'; to: string; hash?: string }
      | { kind: 'retry' }
      | { kind: 'external'; url: string };
  };
  /** Verbatim source for power-user forensics. */
  raw: string;
  /** false when no rule matched and the title is the generic fallback. */
  known?: false;
}

type Context = {
  agent?: string | null;
  category?: string | null;
};

export function humanizeFixError(
  rawError: string | null | undefined,
  context: Context = {},
): HumanizedFixError | null {
  if (!rawError) return null;
  const raw = rawError;
  const m = raw.toLowerCase();
  const { category } = context;

  // Cursor: invalid model slug
  const invalidModelMatch = raw.match(/Cursor API error 400.*invalid_model.*'([^']+)'/i);
  if (invalidModelMatch || category === 'cursor_invalid_model') {
    const slug = invalidModelMatch?.[1] ?? 'the selected model';
    return {
      title: `Cursor doesn't recognise the model \`${slug}\`.`,
      hint: 'Open Integrations → Cursor Cloud and choose a model from the dropdown. Mushi Mushi never runs a model nobody chose.',
      severity: 'hard',
      action: { label: 'Open Cursor Cloud settings', target: { kind: 'route', to: '/integrations/config', hash: 'cursor_cloud' } },
      raw,
    };
  }

  // Cloud agent finished without a PR and said why (_shared/cloud-agent-no-pr.ts).
  // Retrying reaches the same answer, so neither offers Retry.
  if (category === 'already_fixed' || m.startsWith('agent found nothing to change')) {
    return {
      title: 'The agent found nothing to change.',
      hint: 'It says this is already fixed, or that it does not happen on the current deploy. Read its notes on the attempt. If the bug is gone, mark the report fixed.',
      severity: 'hard',
      raw,
    };
  }
  if (category === 'not_actionable' || m.startsWith('agent found nothing it can tie to code')) {
    return {
      title: 'The agent found nothing it can tie to code.',
      hint: 'The report does not point at a defect the agent could find: the event has too little detail, or it comes from a tool outside this repo. Read its notes on the attempt, then add detail to the report or dismiss it.',
      severity: 'hard',
      raw,
    };
  }
  // The fix was stopped before the upload (_shared/fix-upload-guard.ts). Another try asks for the same
  // change, so there is no Retry.
  if (m.includes('never uploads that by itself')) {
    return {
      title: 'This fix wanted to change files that Mushi Mushi never uploads by itself.',
      hint: 'They decide what your CI, installs or checks run. Nothing was pushed. Details names the files; if you want the change, make it yourself.',
      severity: 'hard',
      raw,
    };
  }
  if (category === 'needs_human' || m.startsWith('agent says this needs a person')) {
    // Its own words: it asked for nothing (agent-request.ts), so there is no decision to look for.
    if (/\bneeds from you: nothing\b/.test(m)) {
      return {
        title: 'The agent stopped and asked you for nothing.',
        hint: 'Read its notes on the attempt. Add what you know to the report, then dispatch again, or close the bug.',
        severity: 'hard',
        raw,
      };
    }
    return {
      title: 'The agent needs a decision from you.',
      hint: 'It stopped at a product, design or account question it should not answer alone. Read its notes on the attempt, decide, add the answer to the report, then dispatch again.',
      severity: 'hard',
      raw,
    };
  }
  if (category === 'wrong_repo' || m.startsWith('agent says the code is in another repo')) {
    return {
      title: 'The fix belongs in another repo.',
      hint: 'The agent looked in the project\'s primary repo and found the code elsewhere. Link that repo to the project, then dispatch the fix against it.',
      severity: 'hard',
      action: { label: 'Open repos', target: { kind: 'route', to: '/repo' } },
      raw,
    };
  }
  // Local worker (`mushi work`): git refused the commit or the push on the
  // machine. A pre-commit hook usually stopped the commit; a missing package
  // in the worker's clone is the common cause (report 3a5cb64c, 2026-11-20:
  // MODULE_NOT_FOUND typescript in a hook script). Retrying fails the same way.
  if (m.includes('git commit failed') && (m.includes('module_not_found') || m.includes('cannot find module') || m.includes('cannot find package'))) {
    return {
      title: "The local worker couldn't commit: a pre-commit check failed (missing dependency).",
      hint: "A git hook in the worker's copy of the repo needs a package that is not installed there. Install the repo's dependencies in that copy (or on the worker machine), then send the fix again.",
      severity: 'hard',
      raw,
    };
  }
  // Git had no name and email to commit with: not a hook (2026-12-04: sandboxed CLI 0.44.0, whose
  // excerpt quoted a Node warning instead of git's own "Committer identity unknown").
  if (m.includes('git commit failed') && (m.includes('committer identity unknown') || m.includes('please tell me who you are') || m.includes('unable to auto-detect email'))) {
    return {
      title: "The local worker couldn't commit: git has no name and email on that machine.",
      hint: 'Update the Mushi Mushi CLI on that machine (npm i -g @mushi-mushi/cli@latest gives sandboxed runs their own), or set git user.name and user.email there. Then send the fix again.',
      severity: 'hard',
      raw,
    };
  }
  // The repo's own git hook refused the change (ADR 0131 N3/N4, report 2c2c9046, 2026-12-08): the
  // local worker ran the repo's pre-push or pre-commit hook and one of its checks failed
  // ("git push failed: the repo's pre-push hook refused the change: hook steps failed: knip-all.").
  // Before this rule it matched the push rule below and blamed GitHub sign-in. Names the checks;
  // never quotes their output.
  if (m.includes('hook steps failed:') || m.includes('pre-push hook refused') || m.includes('pre-commit hook refused')) {
    const named = /hook steps failed:\s*([^.\n|]+)/i.exec(raw)?.[1] ?? '';
    const checks = [...new Set(named.split(',').map((s) => s.trim()).filter((s) => s.length > 0 && s.length <= 60))];
    const which = checks.length === 0 ? '' : checks.length <= 2 ? `: ${checks.join(', ')}` : `: ${checks.slice(0, 2).join(', ')} and ${checks.length - 2} more`;
    const hook = m.includes('pre-commit') || (m.includes('git commit failed') && !m.includes('git push failed')) ? 'commit' : 'push';
    return {
      title: `Your repo's own ${hook} check stopped the fix${which}.`,
      hint: `The change never reached GitHub: a check in your repo's own git hook failed. If it fails on code this fix did not touch, fix that check in your repo first, then send the fix again.`,
      severity: 'hard',
      raw,
    };
  }
  if (m.includes('git commit failed')) {
    return {
      title: "The local worker couldn't commit: a pre-commit check failed.",
      hint: 'A git hook in the repo stopped the commit on the worker machine. Run the same commit there to see which check failed, fix it, then send the fix again.',
      severity: 'hard',
      raw,
    };
  }
  if (m.includes('git push failed')) {
    return {
      title: "The local worker couldn't push the fix branch.",
      hint: 'GitHub refused the push from the worker machine. Check that `gh auth status` is signed in there with write access to the repo, then send the fix again.',
      severity: 'hard',
      raw,
    };
  }

  // Cursor: the API key's Cursor account has no GitHub access to the repo.
  // Cursor reports this as "Failed to verify existence of branch 'main' in
  // repository owner/name" even when the branch exists. Retrying with the
  // same key fails the same way (2026-10-20, five private dogfood repos).
  if (m.includes('failed to verify existence of branch')) {
    const repo = raw.match(/in repository ([\w.-]+\/[\w.-]+?)\.?(?:\s|$)/i)?.[1] ?? 'this repository';
    return {
      title: "Cursor can't see this repository.",
      hint: `The Cursor account behind your API key has no GitHub access to ${repo}. Sign in to that Cursor account, connect GitHub under Integrations with access to the repo, then retry.`,
      severity: 'hard',
      action: { label: 'Open Cursor integrations', target: { kind: 'external', url: 'https://cursor.com/dashboard?tab=integrations' } },
      raw,
    };
  }

  // Cursor: unrecognised body key (schema drift like branchName removal)
  // Mushi sent a request shape Cursor's API rejects (field removed, or a
  // field combination such as envVars + agentId — fixed 2026-10-03).
  if (
    (m.includes('cursor api error 400') && m.includes('unrecognized key')) ||
    (m.includes('cursor api 400') && m.includes('validation_error'))
  ) {
    return {
      title: 'Mushi Mushi sent Cursor a field it no longer accepts.',
      hint: 'This is a Mushi Mushi-side issue from an API schema change. Retrying usually works; a Mushi Mushi update will fully fix it.',
      severity: 'soft',
      action: { label: 'Check Cursor changelog', target: { kind: 'external', url: 'https://cursor.com/changelog' } },
      raw,
    };
  }

  // Cursor: generic 400
  if (m.includes('cursor api error 400')) {
    return {
      title: 'Cursor rejected the fix request.',
      hint: 'Check that your Cursor API key is valid and your plan includes agent access.',
      severity: 'hard',
      action: { label: 'Re-save Cursor API key', target: { kind: 'route', to: '/integrations/config', hash: 'cursor_cloud' } },
      raw,
    };
  }

  // Cursor: auth rejected
  if (m.includes('cursor api error 401') || m.includes('cursor api error 403')) {
    return {
      title: 'Your Cursor API key was rejected.',
      hint: 'Re-save the full `crsr_…` token in Integrations → Cursor Cloud.',
      severity: 'hard',
      action: { label: 'Re-save Cursor API key', target: { kind: 'route', to: '/integrations/config', hash: 'cursor_cloud' } },
      raw,
    };
  }

  // Cursor: rate limited
  if (m.includes('cursor api error 429')) {
    return {
      title: 'Cursor temporarily rate-limited your account.',
      hint: 'Wait a minute and try again — rate limits usually clear within 60 seconds.',
      severity: 'soft',
      action: { label: 'Try again', target: { kind: 'retry' } },
      raw,
    };
  }

  // Cursor: server error
  if (/cursor api error 5\d\d/.test(m)) {
    return {
      title: 'Cursor Cloud had a server error.',
      hint: "This is on Cursor's side. Retrying usually resolves it in a few minutes.",
      severity: 'soft',
      action: { label: 'Try again', target: { kind: 'retry' } },
      raw,
    };
  }

  // Cursor: unreachable
  if (m.includes('cursor api unreachable')) {
    return {
      title: 'Mushi Mushi could not reach the Cursor API.',
      hint: 'Usually a transient network timeout. Try again in a moment.',
      severity: 'soft',
      action: { label: 'Try again', target: { kind: 'retry' } },
      raw,
    };
  }

  // Cursor: key not configured
  if (m.includes('cursor_api_key_ref not set') || m.includes('cursor api key vault lookup failed') || category === 'cursor_api_error' && m.includes('not set')) {
    return {
      title: "Cursor isn't connected for this project yet.",
      hint: 'Add a Cursor API key in Integrations → Cursor Cloud to enable cloud-agent fixes.',
      severity: 'hard',
      action: { label: 'Connect Cursor Cloud', target: { kind: 'route', to: '/integrations/config', hash: 'cursor_cloud' } },
      raw,
    };
  }

  // Claude: no changes (agent ran but found nothing to fix)
  if (m.includes('no changes') && m.includes('claude') || (category === 'claude_api_error' && m.includes('no changes'))) {
    return {
      title: 'Claude Code analyzed the codebase but made no changes.',
      hint: 'The bug may need a more specific prompt or manual investigation. Try again with a more detailed description.',
      severity: 'soft',
      action: { label: 'Retry with more detail', target: { kind: 'retry' } },
      raw,
    };
  }

  // Claude: key not configured
  if (m.includes('claude_code_agent requires an anthropic api key') || m.includes('claude api key vault lookup failed') || category === 'claude_api_error') {
    return {
      title: 'Claude Code Agent needs an Anthropic API key.',
      hint: 'Add your Anthropic API key in Integrations → Claude Code Agent.',
      severity: 'hard',
      action: { label: 'Connect Claude Code Agent', target: { kind: 'route', to: '/integrations/config', hash: 'claude_code_agent' } },
      raw,
    };
  }

  // Claude: workflow not found
  if (category === 'claude_workflow_missing' || m.includes('mushi-claude-fix workflow not found')) {
    return {
      title: 'The mushi-claude-fix GitHub Actions workflow is missing.',
      hint: 'Add the workflow YAML from Integrations → Claude Code Agent → Workflow YAML to .github/workflows/mushi-claude-fix.yml in your repo.',
      severity: 'hard',
      action: { label: 'View setup docs', target: { kind: 'route', to: '/integrations/config', hash: 'claude_code_agent' } },
      raw,
    };
  }

  // Claude: dispatch failed
  if (category === 'claude_repo_dispatch_failed' || m.includes('github dispatch error')) {
    return {
      title: 'Mushi Mushi could not trigger the GitHub Actions workflow.',
      hint: 'Check that your GitHub token has `actions:write` (or `contents:write`) permission on the repo.',
      severity: 'hard',
      action: { label: 'Re-save GitHub token', target: { kind: 'route', to: '/integrations/config', hash: 'github' } },
      raw,
    };
  }

  // GitHub: repo URL missing
  if (m.includes('cursor_cloud requires a github repo url') || m.includes('claude_code_agent requires a github repo url') || m.includes('github repo url')) {
    return {
      title: 'Cursor needs to know which repo to clone.',
      hint: 'Add a GitHub repo URL in Integrations → GitHub.',
      severity: 'hard',
      action: { label: 'Add GitHub repo', target: { kind: 'route', to: '/fixes' } },
      raw,
    };
  }

  // GitHub: token rejected
  if (m.includes('github') && m.includes('401')) {
    return {
      // The stored text does not say whose token it was; Mushi Mushi renews an App's by itself.
      title: 'GitHub did not accept the access this time.',
      hint: 'Try again first: Mushi Mushi may only need a new pass. If it fails again, the access has expired or was taken back, so connect GitHub again in Integrations.',
      severity: 'hard',
      action: { label: 'Check the GitHub connection', target: { kind: 'route', to: '/integrations/config', hash: 'platform-card-github' } },
      raw,
    };
  }

  // GitHub: rate limited
  if (m.includes('github') && (m.includes('403') || m.includes('429')) && m.includes('rate limit')) {
    return {
      title: 'GitHub rate-limited your token.',
      hint: 'The GitHub API rate limit resets every hour. Try again in a few minutes.',
      severity: 'soft',
      action: { label: 'Try again in a few minutes', target: { kind: 'retry' } },
      raw,
    };
  }

  // GitHub: 403s that name another reason than a missing permission
  if (m.includes('github') && /installation\b.*\bsuspended/.test(m)) {
    return {
      title: 'The GitHub App is suspended for this repo.',
      hint: "Unsuspend it in the GitHub settings of the account that owns the repo, under Applications, then try again.",
      severity: 'hard',
      action: { label: 'Check GitHub', target: { kind: 'route', to: '/integrations/config', hash: 'github' } },
      raw,
    };
  }
  if (m.includes('github') && m.includes('archived so is read-only')) {
    return {
      title: 'This repo is archived on GitHub, so nobody can change it.',
      hint: 'Unarchive it in its GitHub settings, or connect another repo.',
      severity: 'hard',
      action: { label: 'Check repo URL', target: { kind: 'route', to: '/integrations/config', hash: 'github' } },
      raw,
    };
  }
  if (m.includes('github') && /without `?workflows?`? (permission|scope)/.test(m)) {
    return {
      title: 'Mushi Mushi may not change workflow files in this repo.',
      hint: 'Give the GitHub App "Workflows: Read and write", or use a token with the workflow scope.',
      severity: 'hard',
      action: { label: 'Re-save GitHub token', target: { kind: 'route', to: '/integrations/config', hash: 'github' } },
      raw,
    };
  }

  // GitHub: forbidden
  if (m.includes('github') && m.includes('403') || category === 'github_403') {
    return {
      title: "Mushi Mushi doesn't have write access to the repo.",
      hint: "Check the token has `contents:write` and `pull_requests:write` permissions.",
      severity: 'hard',
      action: { label: 'Re-save GitHub token', target: { kind: 'route', to: '/integrations/config', hash: 'github' } },
      raw,
    };
  }

  // GitHub: not found
  if ((m.includes('github') && m.includes('404')) || category === 'github_404') {
    return {
      title: "Mushi Mushi can't find that GitHub repo or branch.",
      hint: 'Check the repo URL in Integrations → GitHub — the repo may have been renamed.',
      severity: 'hard',
      action: { label: 'Check repo URL', target: { kind: 'route', to: '/integrations/config', hash: 'github' } },
      raw,
    };
  }

  // LLM: structured-output failure
  if (m.includes('noobjectgeneratederror') || m.includes('no_object') || category === 'llm_no_object') {
    return {
      title: "The LLM gave a response that didn't fit the expected shape.",
      hint: 'Usually a transient model hiccup. The fix-worker already retried with a schema-repair hint — try once more.',
      severity: 'soft',
      action: { label: 'Retry once more', target: { kind: 'retry' } },
      raw,
    };
  }

  // LLM: schema violation
  if (m.includes('zoderror') || m.includes('zod schema') || category === 'llm_schema_violation') {
    return {
      title: "The LLM's response had the right format but the wrong shape.",
      hint: 'A second retry usually resolves this.',
      severity: 'soft',
      action: { label: 'Retry', target: { kind: 'retry' } },
      raw,
    };
  }

  // LLM: rate limit / all keys exhausted
  // Mushi's own keys (withPlatformRoute lists each vendor/model it tried): nothing the user can set up helps.
  if (/all_keys_exhausted for provider \S+ after \d+ attempt\(s\)\. last error: [\w.-]+\/[^\s;]+: (?:payment|quota|auth|transient_exhausted|fatal)[;.]/.test(m)) {
    return {
      title: "Mushi Mushi's own AI could not answer.",
      hint: 'The problem is on our side, and there is nothing to change in your settings. Retry in a few minutes.',
      severity: 'soft',
      action: { label: 'Retry', target: { kind: 'retry' } },
      raw,
    };
  }
  // The app's own keys. The same code is thrown when they were refused or the vendor is down,
  // so only the last key's error says whether it was the quota (llm-quota.ts and isPaymentMessage).
  const allExhausted = m.includes('all_keys_exhausted') &&
    /\b(?:429|402)\b|rate limit|quota|usage limit|credit balance is too low|billing_hard_limit|insufficient credits|payment required/
      .test(m.slice(m.lastIndexOf('last error:')));
  if (
    allExhausted ||
    m.includes('rate limit') ||
    m.includes('429') ||
    category === 'llm_rate_limit'
  ) {
    return {
      title: allExhausted
        ? 'All configured API keys have hit their quota.'
        : 'The LLM provider rate-limited this request.',
      hint: allExhausted
        ? 'Add a backup key in Settings → AI keys to continue without waiting.'
        : 'Mushi Mushi tried all your configured keys. Add a backup key in Settings → AI keys, or wait for the cooldown to clear.',
      severity: 'soft',
      action: {
        label: allExhausted ? 'Add backup key' : 'Manage keys',
        target: { kind: 'route', to: '/settings?tab=byok' },
      },
      raw,
    };
  }

  // Embedding provider returned HTML
  if (m.includes("unexpected token '<'") || m.includes('<!doctype') || category === 'embedding_provider_html_response') {
    return {
      title: 'The embedding provider returned an error page instead of a vector.',
      hint: 'Your OpenAI / OpenRouter key may be invalid or out of credits.',
      severity: 'hard',
      action: { label: 'Re-save API key', target: { kind: 'route', to: '/integrations/config', hash: 'byok' } },
      raw,
    };
  }

  // Upstream 500
  if (category === 'upstream_internal_server') {
    return {
      title: 'An upstream provider returned a server error.',
      hint: "This is on the provider's side. Retrying usually resolves it.",
      severity: 'soft',
      action: { label: 'Try again', target: { kind: 'retry' } },
      raw,
    };
  }

  // The size guard (ADR 0075, _shared/fix-size-guard.ts): the draft was too
  // big for one review, so no PR was opened. The plan to split it is the rest
  // of the error, shown under Details.
  if (m.startsWith('too_large:')) {
    return {
      title: 'This fix is too large for one review.',
      hint: 'No pull request was opened. Details has a plan to split it into smaller fixes; start a fix for each part.',
      severity: 'hard',
      raw,
    };
  }

  // The agent's own review gate refused the patch, or its edits did not
  // apply to the current code. Both stop before a PR is opened.
  if (m.startsWith('review_failed') && m.includes('could not be applied')) {
    return {
      title: "The fix's edits did not apply to your current code.",
      hint: 'The code changed after the agent read it. A retry reads the latest code.',
      severity: 'soft',
      action: { label: 'Retry', target: { kind: 'retry' } },
      raw,
    };
  }
  // The review gate refused a patch that only touched comments: the report
  // gave the agent nothing to change (no stack trace, no failing line), so a
  // retry reads the same report and stops the same way. Say so, and point at
  // the two things that help: the editor, or closing a non-code bug.
  if (m.startsWith('review_failed') && m.includes('only adds or removes comments')) {
    return {
      title: 'Mushi Mushi found no code change to make from this report.',
      hint: 'There is no stack trace or failing line to work from. Copy the fix prompt into your editor to dig in with the app running, or close the report if it is not a code bug.',
      severity: 'hard',
      raw,
    };
  }
  if (m.startsWith('review_failed') || category === 'review_failed') {
    return {
      title: 'The fix agent was not confident in its own patch.',
      hint: 'It flagged the change for human review, so no PR was opened. Read the reason in Details, then retry or fix it in your editor.',
      severity: 'soft',
      action: { label: 'Retry', target: { kind: 'retry' } },
      raw,
    };
  }

  // Sandbox timeout
  if ((m.includes('sandbox') && m.includes('timeout')) || category === 'sandbox_timeout') {
    return {
      title: 'The fix sandbox ran out of time before the agent finished.',
      hint: 'Retrying with a narrower scope often helps.',
      severity: 'soft',
      action: { label: 'Retry', target: { kind: 'retry' } },
      raw,
    };
  }

  // Context assembly failed: the embedding / retrieval call itself errored.
  // Must precede the "no relevant code" branch. The worker files a revoked
  // embedding key here, and the generic copy below sent users off to
  // re-index a repo whose index was fine (glot.it, 2026-09-23). Mirrors
  // apps/admin/src/lib/humanizeFixError.ts (check:humanize-parity).
  if (category === 'context_assembly_failed' || m.includes('embedding call failed')) {
    return {
      title: 'The code lookup failed before the agent could start.',
      hint: 'If the error mentions a 401 from the embedding provider, the BYOK OpenAI key is invalid or revoked — rotate it under Settings → AI keys and retry.',
      severity: 'hard',
      action: { label: 'Check BYOK keys', target: { kind: 'route', to: '/settings?tab=byok' } },
      raw,
    };
  }

  // No relevant code
  if (m.includes('no grounding context') || m.includes('skipped_no_context') || category === 'no_relevant_code') {
    // The fix worker names this setting when it is off (WEB_SEARCH_OFF_HINT).
    if (m.includes('search the web for known fixes')) {
      return {
        title: "Mushi Mushi couldn't find relevant code to fix.",
        hint: 'Web search is off for this app. Turn on "Search the web for known fixes" under Settings → Web tools, or re-index under Integrations → Codebase indexing, then retry.',
        severity: 'hard',
        action: { label: 'Turn on web search', target: { kind: 'route', to: '/settings?tab=tools', hash: 'known-issues-search' } },
        raw,
      };
    }
    return {
      title: "Mushi Mushi couldn't find relevant code to fix.",
      hint: "The codebase index may be out of date. Re-index under Integrations \u2192 Codebase indexing and retry.",
      severity: 'hard',
      action: { label: 'Retry', target: { kind: 'retry' } },
      raw,
    };
  }

  // Scope blocked
  if (category === 'scope_blocked' || m.includes('outside scope')) {
    return {
      title: 'The fix was blocked by the scope restriction setting.',
      hint: 'The agent tried to modify files outside the allowed scope. Expand the scope in Settings.',
      severity: 'hard',
      action: { label: 'Check scope settings', target: { kind: 'route', to: '/settings' } },
      raw,
    };
  }

  // Spec violation
  if (category === 'spec_violation' || m.includes('spec violation')) {
    return {
      title: 'The fix failed a spec validation gate.',
      hint: 'Expand the fix card to see the validation warnings.',
      severity: 'soft',
      action: { label: 'Retry', target: { kind: 'retry' } },
      raw,
    };
  }

  // Fallthrough
  return {
    title: 'The fix attempt failed.',
    hint: 'Expand the technical details below to see the full error. You can also open the Langfuse trace.',
    severity: 'soft',
    action: { label: 'Retry', target: { kind: 'retry' } },
    raw,
    known: false,
  };
}
