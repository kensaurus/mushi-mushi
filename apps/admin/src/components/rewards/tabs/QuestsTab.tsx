/**
 * FILE: apps/admin/src/components/rewards/tabs/QuestsTab.tsx
 * PURPOSE: The Rewards Quests tab.
 */

import { useState, useCallback } from 'react'
import { apiFetch } from '../../../lib/supabase'
import { usePageData } from '../../../lib/usePageData'
import { useToast } from '../../../lib/toast'
import { Section, Badge, Btn, Checkbox, Input, EmptyState, ErrorAlert, Tooltip } from '../../ui'
import { IconRewards, IconTrash } from '../../icons'
import { TableSkeleton } from '../../skeletons/TableSkeleton'
import { questRowState, questsForApp } from '../rewardsView'
import { CHIP_TONE } from '../../../lib/chipTone'
import { numberInRange } from '../../../lib/validators'
import { plainApiError } from '../../../lib/humanizeApiError'
import { useConfirmAction } from '../useConfirmAction'
import { HelpNote } from '../../ui/HelpNote'

interface QuestStep { action: string; label: string; metadata_match?: Record<string, unknown> | null }
interface QuestRow {
  id: string; name: string; description: string | null; steps: QuestStep[]
  completion_points: number; expires_after_days: number | null; enabled: boolean
  repeatable: boolean; project_id: string | null; created_at: string
  /** Labels of steps only the server records: with one of them nobody can complete the quest. */
  server_only_steps?: string[]
}

/** `paused`: the app's rewards are off, so an enabled quest awards nothing right now. */
export function QuestsTab({ canEdit, paused = false, projectId = null }: { canEdit: boolean; paused?: boolean; projectId?: string | null }) {
  const toast = useToast()
  const { data: allQuests, loading, error, reload } = usePageData<QuestRow[]>('/v1/admin/rewards/quests')
  // The open app's quests and team-wide ones; other apps' quests are counted, not listed
  // (2026-11-19: glot.it's "Welcome to glot.it" under "one app at a time: kensaur.us").
  const { mine: quests, otherApps } = questsForApp(allQuests ?? [], projectId)
  const [showForm, setShowForm] = useState(false)
  const [saving, setSaving] = useState(false)
  const [form, setForm] = useState({
    name: '', description: '', completion_points: 50,
    expires_after_days: '' as string | number, repeatable: false,
    steps: [{ action: '', label: '' }] as QuestStep[],
  })

  const addStep = useCallback(() => setForm((f) => ({ ...f, steps: [...f.steps, { action: '', label: '' }] })), [])
  const removeStep = useCallback((i: number) => setForm((f) => ({ ...f, steps: f.steps.filter((_, idx) => idx !== i) })), [])
  const patchStep = useCallback((i: number, field: keyof QuestStep, value: string) =>
    setForm((f) => { const steps = [...f.steps]; steps[i] = { ...steps[i], [field]: value }; return { ...f, steps } }), [])

  const saveQuest = useCallback(async () => {
    if (!form.name || form.steps.some((s) => !s.action || !s.label)) { toast.error('Name and all step actions/labels are required'); return }
    const pointsErr = numberInRange({ min: 0, max: 100_000, optional: false })(String(form.completion_points))
    if (pointsErr) { toast.error(pointsErr.message); return }
    const expiresRaw = form.expires_after_days === '' ? null : Number(form.expires_after_days)
    if (expiresRaw != null) {
      const expErr = numberInRange({ min: 1, max: 3650, optional: false })(String(expiresRaw))
      if (expErr) { toast.error(expErr.message); return }
    }
    setSaving(true)
    const res = await apiFetch('/v1/admin/rewards/quests', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: form.name,
        description: form.description || null,
        completion_points: form.completion_points,
        expires_after_days: expiresRaw,
        repeatable: form.repeatable,
        steps: form.steps.map((s) => ({ action: s.action, label: s.label })),
      }),
    })
    setSaving(false)
    if (res.ok) {
      toast.success('Quest saved'); setShowForm(false)
      setForm({ name: '', description: '', completion_points: 50, expires_after_days: '', repeatable: false, steps: [{ action: '', label: '' }] })
      reload()
    } else toast.error(plainApiError(res.error, 'Could not save the quest. Try again.'))
  }, [form, reload, toast])

  const deleteQuest = useCallback(async (id: string) => {
    const res = await apiFetch(`/v1/admin/rewards/quests/${id}`, { method: 'DELETE' })
    if (res.ok) { toast.success('Quest deleted'); reload() }
    else toast.error(plainApiError(res.error, 'Could not delete the quest. Try again.'))
  }, [reload, toast])
  const confirmQuest = useConfirmAction()

  const toggleQuest = useCallback(async (quest: QuestRow) => {
    const res = await apiFetch('/v1/admin/rewards/quests', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...quest, enabled: !quest.enabled }),
    })
    if (res.ok) reload()
    else toast.error('Failed to update quest')
  }, [reload, toast])

  if (loading) return <TableSkeleton rows={3} />
  if (error) return <ErrorAlert message={error} />

  return (
    <Section
      title="Quests"
      icon={<IconRewards />}
      action={
        canEdit ? (
          <Btn kind="save" glyph="plus" variant="ghost" size="sm" onClick={() => setShowForm(!showForm)}>New quest</Btn>
        ) : undefined
      }
    >
      <HelpNote className="mb-3">
        Multi-step goals users complete to earn bonus points. Each step matches an SDK activity action.
        When all steps complete in order the quest awards bonus points and fires a webhook.
      </HelpNote>

      {showForm && (
        <div className="mb-3 space-y-2.5 border-b border-edge-subtle pb-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <Input
              label="Quest name"
              placeholder="Tour the app"
              value={form.name}
              onChange={(ev) => setForm((f) => ({ ...f, name: ev.target.value }))}
            />
            <Input
              label="Bonus points on completion"
              type="number"
              value={String(form.completion_points)}
              onChange={(ev) => setForm((f) => ({ ...f, completion_points: parseInt(ev.target.value, 10) || 0 }))}
            />
          </div>
          <Input
            label="Description (optional)"
            value={form.description}
            onChange={(ev) => setForm((f) => ({ ...f, description: ev.target.value }))}
          />
          <Input
            label="Expires after (days, optional)"
            type="number"
            placeholder="e.g. 7"
            value={String(form.expires_after_days)}
            onChange={(ev) => setForm((f) => ({ ...f, expires_after_days: ev.target.value }))}
          />
          <div>
            <Checkbox label="Repeatable" checked={form.repeatable} onChange={(repeatable) => setForm((f) => ({ ...f, repeatable }))} />
            <p className="mt-0.5 text-xs text-fg-muted">
              A repeatable quest pays at most once per person and day (UTC). A step counts only when its event was accepted, so not after a daily cap.
            </p>
          </div>
          <div>
            <div className="text-2xs font-medium text-fg-secondary mb-1.5">Steps (in order)</div>
            {form.steps.map((step, i) => (
              <div key={i} className="flex gap-2 items-end mb-1.5">
                <div className="flex-1">
                  <Input label={`Step ${i + 1} action`} placeholder="screen_view_unique_per_day" value={step.action} onChange={(ev) => patchStep(i, 'action', ev.target.value)} />
                </div>
                <div className="flex-1">
                  <Input label="Label" placeholder="Visit /pricing" value={step.label} onChange={(ev) => patchStep(i, 'label', ev.target.value)} />
                </div>
                {form.steps.length > 1 && <Btn kind="destructive" glyph="none" variant="ghost" size="sm" onClick={() => removeStep(i)}>×</Btn>}
              </div>
            ))}
            <Btn kind="save" glyph="edit" variant="ghost" size="sm" onClick={addStep}>+ Add step</Btn>
          </div>
          <div className="flex gap-2 justify-end pt-1">
            <Btn kind="quiet" variant="cancel" size="sm" onClick={() => setShowForm(false)}>Cancel</Btn>
            <Btn kind="save" variant="primary" size="sm" loading={saving} onClick={saveQuest}>Save quest</Btn>
          </div>
        </div>
      )}

      {otherApps > 0 && (
        <p className="text-xs text-fg-muted mb-3" data-testid="rewards-quests-other-apps">
          {otherApps} more {otherApps === 1 ? 'quest belongs' : 'quests belong'} to your other apps. Switch app to see {otherApps === 1 ? 'it' : 'them'}.
        </p>
      )}

      {quests.length === 0 && !showForm ? (
        <EmptyState
          title="No quests yet"
          description="Create multi-step goals to guide users through key app flows and reward exploration."
        />
      ) : (
        // Flat rows in the section card, not a card per quest.
        <div className="divide-y divide-edge-subtle" data-testid="rewards-quest-rows">
          {quests.map((q) => {
            const state = questRowState(q.enabled, paused)
            return (
            <div key={q.id} className="py-3 first:pt-0 last:pb-0">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="font-medium text-xs text-fg">{q.name}</span>
                    <Badge
                      className={state.tone === 'on' ? `text-2xs ${CHIP_TONE.ok}` : `text-2xs ${CHIP_TONE.neutral}`}
                      title={state.tone === 'paused' ? 'Rewards are off for this app, so this quest awards nothing until you turn them on.' : undefined}
                    >
                      {state.label}
                    </Badge>
                    <Badge tone="neutral" className="text-2xs">+{q.completion_points} pts</Badge>
                    {q.repeatable && <Badge tone="info" className="text-2xs">Repeatable</Badge>}
                  </div>
                  {q.description && <p className="text-xs text-fg-muted mt-0.5">{q.description}</p>}
                  <div className="flex gap-1.5 flex-wrap mt-1.5">
                    {q.steps.map((s, i) => (
                      <Badge tone="neutral" key={i}>
                        {i + 1}. {s.label}
                      </Badge>
                    ))}
                  </div>
                  {(q.server_only_steps ?? []).length > 0 && (
                    <p className="text-xs text-warn-foreground mt-1.5" data-testid="rewards-quest-impossible">
                      Nobody can complete this quest: only Mushi Mushi records “{q.server_only_steps!.join('”, “')}”. Make a new quest with steps your app sends.
                    </p>
                  )}
                  {q.expires_after_days && (
                    <p className="text-xs text-fg-faint mt-0.5">Expires {q.expires_after_days}d after start</p>
                  )}
                </div>
                {canEdit && (
                  <div className="flex gap-1.5 shrink-0">
                    <Btn kind={q.enabled ? 'destructive' : 'save'} variant="ghost" size="sm" onClick={() => toggleQuest(q)}>{q.enabled ? 'Disable' : 'Enable'}</Btn>
                    <Tooltip content="Delete quest">
                      <Btn kind="destructive" glyph="none"
                        variant="ghost"
                        size="sm"
                        className="px-2"
                        aria-label={`Delete quest ${q.name}`}
                        onClick={() => confirmQuest.ask({
                          title: `Delete the quest "${q.name}"?`,
                          body: 'Contributors lose their progress on it. Disable it instead if you may bring it back.',
                          confirmLabel: 'Delete quest',
                          run: () => deleteQuest(q.id),
                        })}
                      >
                        <IconTrash />
                      </Btn>
                    </Tooltip>
                  </div>
                )}
              </div>
            </div>
            )
          })}
        </div>
      )}
    </Section>
  )
}
