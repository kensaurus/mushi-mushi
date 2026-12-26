/**
 * FILE: apps/admin/src/components/recipe/RecipeFilePane.tsx
 * PURPOSE: The app's recipe file (mushi.recipe.json) in hand: whether it was found, which commit was read,
 *          and every problem in it.
 */

import { docsUrl } from '../../lib/docsUrl'
import type { RecipeIssue, RecipeManifestStatus } from '../../lib/recipeTypes'
import { StatusPill, type RunStatus } from '../signal/StatusMark'
import { PanePart } from '../split/PanePart'
import { Btn, RelativeTime } from '../ui'
import { RecipeIssueList } from './RecipeIssueList'

/** "No mushi.recipe.json at the repo root" restates that there is no file: said once. */
function fileProblems(manifest: RecipeManifestStatus): RecipeIssue[] {
  return manifest.present ? manifest.validationErrors : manifest.validationErrors.filter((i) => i.code !== 'MANIFEST_MISSING')
}

export function recipeFileState(manifest: RecipeManifestStatus): { status: RunStatus; label: string; words: string; problems: RecipeIssue[] } {
  const problems = fileProblems(manifest)
  if (problems.length > 0) return { status: 'waiting', label: 'Needs you', words: `${problems.length} ${problems.length === 1 ? 'problem' : 'problems'} in the file`, problems }
  if (manifest.present) return { status: 'passed', label: 'OK', words: `Found ${manifest.path ?? 'mushi.recipe.json'}`, problems }
  return { status: 'idle', label: 'Not added', words: 'Optional', problems }
}

export function RecipeFilePane({ manifest, builtAt }: { manifest: RecipeManifestStatus; builtAt: string | null }) {
  const state = recipeFileState(manifest)
  return (
    <article className="flex min-w-0 flex-col gap-4" data-testid="recipe-file">
      <header className="flex min-w-0 flex-col gap-1.5">
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-fg-secondary">
          <StatusPill status={state.status} label={state.label} />
          {manifest.capturedAt ? <span>Read <RelativeTime value={manifest.capturedAt} /></span> : null}
        </p>
        <h3 className="text-xl leading-7 font-semibold tracking-tight text-fg">Recipe file</h3>
        <p className="max-w-reading text-sm text-fg">
          {manifest.present ? (
            <>Found <code>{manifest.path ?? 'mushi.recipe.json'}</code> in your repo{manifest.commitSha ? <> at commit <code title={manifest.commitSha}>{manifest.commitSha.slice(0, 7)}</code></> : null}.</>
          ) : (
            <>Add <code>mushi.recipe.json</code> at your repo root to declare design tokens, deploy targets and budgets.</>
          )}
        </p>
        {builtAt ? <p className="text-sm text-fg-secondary">Page built <RelativeTime value={builtAt} /></p> : null}
      </header>
      {manifest.present ? null : (
        <div>
          <Btn kind="open" size="sm" variant="ghost" href={docsUrl('/concepts/app-recipe')}>What goes in the file</Btn>
        </div>
      )}
      {state.problems.length > 0 ? (
        <PanePart title="Problems in the file">
          <p className="text-sm text-fg-secondary">Fix them in the repo, then press Refresh.</p>
          <RecipeIssueList issues={state.problems} />
        </PanePart>
      ) : null}
    </article>
  )
}
