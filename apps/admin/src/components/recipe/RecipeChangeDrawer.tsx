/**
 * FILE: apps/admin/src/components/recipe/RecipeChangeDrawer.tsx
 * PURPOSE: Changes a part of the app from the App blueprint (gates, env and routes):
 *          read the part's fixed files (GET /recipe/sources), edit them in
 *          a form, preview the diff (dry run), then "Open draft PR" through
 *          POST /recipe/changes — the same API the propose_recipe_change MCP
 *          tool uses — and follow the job until the PR is open.
 *          Nothing is written to the default branch; the PR stays a draft.
 */

import type { ReactElement } from 'react'
import { Drawer } from '../Drawer'
import { PanelSkeleton } from '../skeletons/PanelSkeleton'
import { Callout, ErrorAlert } from '../ui'
import { usePageData } from '../../lib/usePageData'
import type { RecipeElementKey, RecipeSourceElement, RecipeSourceFile, RecipeSources } from '../../lib/recipeTypes'
import { EnvForm, GatesForm, RoutesForm, type ChangeFormProps } from './RecipeChangeForms'
import { RecipeChangePreview } from './RecipeChangePreview'
import { recipeChangeLocksInputs, useRecipeChange } from './useRecipeChange'

const CHANGE_ELEMENTS: readonly RecipeSourceElement[] = ['gates', 'env', 'routes']

export function hasChangeForm(key: RecipeElementKey): key is RecipeSourceElement {
  return (CHANGE_ELEMENTS as readonly string[]).includes(key)
}

const FORMS: Record<RecipeSourceElement, (p: ChangeFormProps) => ReactElement> = {
  gates: GatesForm,
  env: EnvForm,
  routes: RoutesForm,
}

/** Remount the form (fresh drafts) whenever the files it was built from change. */
function filesKey(files: readonly RecipeSourceFile[]): string {
  return files.map((f) => `${f.path}@${f.sha ?? 'absent'}`).join('|')
}

export function RecipeChangeDrawer({ projectId, element, label, onClose }: { projectId: string; element: RecipeSourceElement; label: string; onClose: () => void }) {
  return (
    <Drawer padded open onClose={onClose} title={`Change: ${label}`} width="lg">
      <Change projectId={projectId} element={element} />
    </Drawer>
  )
}

function Change({ projectId, element }: { projectId: string; element: RecipeSourceElement }) {
  const path = `/v1/admin/projects/${projectId}/recipe/sources?element=${element}`
  const { data, loading, error, reload } = usePageData<RecipeSources>(path)

  if (loading && !data) return <PanelSkeleton rows={3} label="Reading the files this change edits" inCard={false} />
  if (error) return <ErrorAlert title="The change form could not be read" message={error} onRetry={reload} />
  if (!data) return null
  if (!data.ok) {
    return (
      <Callout tone="warn" label="Nothing to edit yet">
        <p className="text-sm text-fg-secondary">{data.reason}</p>
      </Callout>
    )
  }
  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-fg-secondary">
        Read from <code>{data.branch}</code> at <code>{data.headSha.slice(0, 7)}</code>. Changes
        open as one draft pull request.
      </p>
      <ChangeFlow key={`${projectId}:${element}:${filesKey(data.files)}`} projectId={projectId} element={element} files={data.files} onReload={reload} />
    </div>
  )
}

function ChangeFlow({ projectId, element, files, onReload }: { projectId: string; element: RecipeSourceElement; files: RecipeSourceFile[]; onReload: () => void }) {
  const { state, preview, confirm, reset } = useRecipeChange(projectId, element)
  const Form = FORMS[element]
  const discard = () => {
    const finished = state.phase === 'done'
    reset()
    // After a PR (or a refusal), re-read the files so the next edit starts from the branch as it is now.
    if (finished) onReload()
  }
  return (
    <div className="flex flex-col gap-4">
      <Form
        files={files}
        locked={recipeChangeLocksInputs(state)}
        previewing={state.phase === 'previewing'}
        onPreview={(edits) => void preview(edits)}
        onEdit={() => {
          if (state.phase === 'previewed' || state.phase === 'error') reset()
        }}
      />
      <RecipeChangePreview state={state} onConfirm={() => void confirm()} onDiscard={discard} />
    </div>
  )
}
