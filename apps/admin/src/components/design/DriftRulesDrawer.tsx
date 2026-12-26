/**
 * FILE: apps/admin/src/components/design/DriftRulesDrawer.tsx
 * PURPOSE: The rules the drift check uses, one block per rule: on or off, how serious it is, what it lets
 *          pass. "Propose rules change" previews the diff of mushi.recipe.json before a draft pull request;
 *          only the changed fields are sent. The page keeps the drafts and the preview, so closing the
 *          drawer drops nothing.
 */

import { useMemo } from 'react'
import { DESIGN_RULE_IDS } from '../../lib/recipeTypes'
import type { DesignEditability, DesignRuleConfig, DesignRuleId, FindingSeverity } from '../../lib/recipeTypes'
import { Drawer } from '../Drawer'
import { Btn, ErrorAlert, Input, SelectField, Toggle } from '../ui'
import { DesignChangePreview } from './DesignChangePreview'
import { diffRuleDraft, ruleLabel, ruleToDraft, type RuleChange, type RuleDraft } from './designTokens'
import { changeLocksInputs, type DesignChangeState } from './useDesignChange'

const SEVERITIES: ReadonlyArray<{ id: FindingSeverity; label: string }> = [
  { id: 'info', label: 'Note' },
  { id: 'warn', label: 'Warning' },
  { id: 'error', label: 'Error' },
]

/** What was typed, for the rules it was typed over: rules that changed since start over. */
export interface RuleDrafts {
  key: string
  byId: Record<string, RuleDraft>
}

/** Canonical rule order from the contract; rules it does not know go last. */
function orderRules(rules: readonly DesignRuleConfig[]): DesignRuleConfig[] {
  const rank = (id: string) => {
    const i = (DESIGN_RULE_IDS as readonly string[]).indexOf(id)
    return i === -1 ? DESIGN_RULE_IDS.length : i
  }
  return [...rules].sort((a, b) => rank(a.id) - rank(b.id))
}

interface DriftRulesDrawerProps {
  rules: readonly DesignRuleConfig[]
  editable: DesignEditability
  drafts: RuleDrafts | null
  onDrafts: (drafts: RuleDrafts) => void
  change: DesignChangeState
  onPreview: (rules: Partial<Record<DesignRuleId, RuleChange>>) => void
  onConfirm: () => void
  onDiscard: () => void
  onClose: () => void
}

export function DriftRulesDrawer({ rules, editable, drafts, onDrafts, change, onPreview, onConfirm, onDiscard, onClose }: DriftRulesDrawerProps) {
  const key = JSON.stringify(rules)
  const current = useMemo(() => (drafts?.key === key ? drafts.byId : Object.fromEntries(rules.map((r) => [r.id, ruleToDraft(r)]))), [drafts, key, rules])
  const canWrite = editable.manifestWritable
  // Inputs freeze while a preview or a pull request is on its way, or its result is shown.
  const locked = changeLocksInputs(change)
  const off = !canWrite || locked

  const diff = useMemo(() => {
    const changes: Partial<Record<DesignRuleId, RuleChange>> = {}
    const errors: string[] = []
    for (const rule of rules) {
      const draft = current[rule.id]
      if (!draft) continue
      const d = diffRuleDraft(rule, draft)
      if (!d.ok) errors.push(`${ruleLabel(rule.id)}: ${d.error}`)
      else if (d.change) changes[rule.id] = d.change
    }
    return { changes, errors, count: Object.keys(changes).length }
  }, [rules, current])

  const update = (id: DesignRuleId, patch: Partial<RuleDraft>) => {
    const base = current[id]
    if (!base) return
    onDrafts({ key, byId: { ...current, [id]: { ...base, ...patch } } })
    // Any edit invalidates a preview: confirm may only send what was shown.
    if (change.phase === 'previewed' || change.phase === 'error') onDiscard()
  }

  const blocked = diff.errors.length > 0 ? 'Fix the rule named above first.' : diff.count === 0 ? 'Change a rule first.' : locked ? 'Finish or discard the current change first.' : null

  return (
    <Drawer padded open onClose={onClose} title="Drift rules" width="lg">
      <div className="flex flex-col gap-4 text-sm">
        <p className="max-w-reading text-fg-secondary">
          {canWrite ? <>They live in your repo&apos;s <code>mushi.recipe.json</code>. A change opens a draft pull request.</> : <>Read-only: {editable.reason ?? 'mushi.recipe.json is not writable for this project.'}</>}
        </p>
        {orderRules(rules).map((rule) => {
          const d = current[rule.id] ?? ruleToDraft(rule)
          const name = ruleLabel(rule.id)
          return (
            <section key={rule.id} aria-label={name} className="flex flex-col gap-3 border-t border-rule-subtle pt-3" data-testid="drift-rule">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h3 className="font-semibold text-fg">{name}</h3>
                  <p className="text-fg-secondary">{rule.fromManifest ? 'From your mushi.recipe.json' : 'Mushi Mushi default'}</p>
                </div>
                <Toggle checked={d.enabled} disabled={off} onChange={(v) => update(rule.id, { enabled: v })} ariaLabel={`${name} enabled`} />
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <SelectField label="Severity" value={d.severity} disabled={off} aria-label={`${name} severity`} onChange={(e) => update(rule.id, { severity: e.target.value as FindingSeverity })}>
                  {SEVERITIES.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
                </SelectField>
                <Input label="Allowed values" value={d.allowValues} disabled={off} aria-label={`${name} allowed values, comma separated`} placeholder="1px, 2px" onChange={(e) => update(rule.id, { allowValues: e.target.value })} />
                <Input label="Skipped files" value={d.allowFiles} disabled={off} aria-label={`${name} skipped file globs, comma separated`} placeholder="src/legacy/**" onChange={(e) => update(rule.id, { allowFiles: e.target.value })} />
              </div>
              {rule.id === 'raw_interactive_element' ? (
                <Input label="Use these components instead" value={d.primitives} disabled={off} placeholder="button=Btn, a=Link" onChange={(e) => update(rule.id, { primitives: e.target.value })} />
              ) : null}
            </section>
          )
        })}
        {diff.errors.length > 0 ? <ErrorAlert title="A rule needs a fix" message={diff.errors.join(' ')} /> : null}
        {canWrite && change.phase !== 'submitted' ? (
          <div className="flex flex-wrap items-center gap-3 border-t border-rule-subtle pt-3">
            <Btn
              kind="send"
              size="sm"
              variant={change.phase === 'previewed' || change.phase === 'submitting' ? 'ghost' : 'primary'}
              onClick={() => onPreview(diff.changes)}
              disabled={blocked !== null}
              loading={change.phase === 'previewing'}
              title={blocked ?? 'Preview the mushi.recipe.json diff before opening a draft PR'}
            >
              Propose rules change
            </Btn>
            {diff.count > 0 ? <span className="text-fg-secondary">{diff.count} rule{diff.count === 1 ? '' : 's'} changed</span> : null}
          </div>
        ) : null}
        <DesignChangePreview state={change} onConfirm={onConfirm} onDiscard={onDiscard} />
      </div>
    </Drawer>
  )
}
