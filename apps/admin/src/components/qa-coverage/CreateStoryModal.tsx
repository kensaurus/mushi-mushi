/**
 * FILE: apps/admin/src/components/qa-coverage/CreateStoryModal.tsx
 * PURPOSE: The New test form: a name, the page it opens, what must be true there, where and when it runs.
 */

import { useState } from 'react'
import { renderInlineCode } from './QaProviderGuideCard'
import { Btn, Input, SelectField, Textarea } from '../ui'
import { Modal } from '../Modal'
import { apiFetch } from '../../lib/supabase'
import { useToast } from '../../lib/toast'
import { cronExpression, url } from '../../lib/validators'

const SCHEDULE_PRESETS = [
  { label: 'Every hour', value: '0 * * * *' },
  { label: 'Every 6 hours', value: '0 */6 * * *' },
  { label: 'Every day at 00:00 UTC', value: '0 0 * * *' },
  { label: 'Every day at 09:00 UTC', value: '0 9 * * *' },
  { label: 'Every Monday at 09:00 UTC', value: '0 9 * * 1' },
  { label: 'Another schedule (cron)', value: 'custom' },
]

const PROVIDER_EXPLAINERS: Record<string, string> = {
  firecrawl_actions: 'Opens the page in the Firecrawl cloud. Add a Firecrawl key under Settings → Web tools.',
  browserbase: 'Opens a full browser in the Browserbase cloud. Add a Browserbase key under Settings → Web tools.',
  local: 'Runs only when you run `mushi qa run` on your computer. The schedule skips it.',
}

export interface CreateStoryModalProps {
  projectId: string
  onClose: () => void
  onCreated: () => void
}

export function CreateStoryModal({ projectId, onClose, onCreated }: CreateStoryModalProps) {
  const { success: toastSuccess } = useToast()
  /** Why it was not created, said in the form: the fields it is about are here. */
  const [problem, setProblem] = useState<string | null>(null)
  const [name, setName] = useState('')
  const [prompt, setPrompt] = useState('')
  const [targetUrl, setTargetUrl] = useState('')
  const [provider, setProvider] = useState<'local' | 'browserbase' | 'firecrawl_actions'>('firecrawl_actions')
  const [schedulePreset, setSchedulePreset] = useState(SCHEDULE_PRESETS[0].value)
  const [customCron, setCustomCron] = useState('')
  const [saving, setSaving] = useState(false)

  const scheduleCron = schedulePreset === 'custom' ? customCron : schedulePreset

  async function handleCreate() {
    if (!name.trim()) {
      setProblem('Give the test a name.')
      return
    }
    if (!targetUrl.trim() && provider !== 'local') {
      setProblem('Add the page address, so the test knows which page to open.')
      return
    }
    if (targetUrl.trim()) {
      const urlErr = url({ optional: false })(targetUrl.trim())
      if (urlErr) {
        setProblem(urlErr.message)
        return
      }
    }
    if (schedulePreset === 'custom') {
      const cronErr = cronExpression({ optional: false })(customCron.trim())
      if (cronErr) {
        setProblem(cronErr.message)
        return
      }
    }
    setProblem(null)
    setSaving(true)
    const res = await apiFetch(`/v1/admin/projects/${projectId}/qa-stories`, {
      method: 'POST',
      body: JSON.stringify({
        name: name.trim(),
        prompt: prompt.trim() || null,
        target_url: targetUrl.trim() || null,
        browser_provider: provider,
        schedule_cron: scheduleCron || '0 * * * *',
      }),
    })
    setSaving(false)
    if (res.ok) {
      toastSuccess('Scheduled test created')
      onCreated()
      onClose()
    } else {
      setProblem((res as { error?: { message?: string } }).error?.message ?? 'The test was not created. Try again.')
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      title="New scheduled test"
      size="sm"
      footer={
        <div className="flex flex-wrap items-center justify-end gap-2">
          {problem && <p role="alert" className="mr-auto text-sm text-danger">{problem}</p>}
          <Btn kind="quiet" variant="cancel" size="sm" onClick={onClose}>Cancel</Btn>
          <Btn kind="save" glyph="plus" size="sm" variant="primary" onClick={handleCreate} disabled={saving || !name.trim()}>
            {saving ? 'Creating…' : 'Create test'}
          </Btn>
        </div>
      }
    >
      <div className="space-y-4 p-4">

        <Input
          label="Name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && void handleCreate()}
          placeholder="Pricing page shows all 4 plans"
          name="qa-story-name"
          autoComplete="off"
        />

        <div>
          <Input
            label="Page address (target URL)"
            type="url"
            inputMode="url"
            value={targetUrl}
            onChange={(e) => setTargetUrl(e.target.value)}
            placeholder="https://yourapp.com/pricing"
            name="qa-story-target-url"
            autoComplete="off"
            className="font-mono"
            validate={provider !== 'local' ? url({ optional: false }) : url({ optional: true })}
          />
          <p className="mt-1 text-sm text-fg-secondary">{provider === 'local' ? 'The test opens this page first. You can leave it empty.' : 'The test opens this page first.'}</p>
        </div>

        <Textarea
          label="What must be true"
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          rows={3}
          placeholder="The page shows 4 plans, each with a price and a button"
          name="qa-story-prompt"
          autoComplete="off"
          className="resize-none"
        />

        <div>
          <SelectField
            label="Where it runs"
            value={provider}
            onChange={(e) => setProvider(e.target.value as typeof provider)}
          >
            <option value="firecrawl_actions">Cloud · Firecrawl (recommended)</option>
            <option value="browserbase">Cloud · Browserbase</option>
            <option value="local">On your computer</option>
          </SelectField>
          {PROVIDER_EXPLAINERS[provider] && (
            <p className="mt-1 text-sm text-fg-secondary">{renderInlineCode(PROVIDER_EXPLAINERS[provider])}</p>
          )}
        </div>

        <div>
          <SelectField
            label="When"
            value={schedulePreset}
            onChange={(e) => setSchedulePreset(e.target.value)}
          >
            {SCHEDULE_PRESETS.map((p) => (
              <option key={p.value} value={p.value}>{p.label}</option>
            ))}
          </SelectField>
          {schedulePreset === 'custom' && (
            <Input
              label="Cron, five fields, UTC"
              value={customCron}
              onChange={(e) => setCustomCron(e.target.value)}
              placeholder="*/30 * * * *"
              name="qa-story-cron"
              autoComplete="off"
              spellCheck={false}
              className="mt-2 font-mono"
              validate={cronExpression({ optional: false })}
            />
          )}
        </div>
      </div>
    </Modal>
  )
}
