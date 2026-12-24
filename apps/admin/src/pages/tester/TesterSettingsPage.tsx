/**
 * TesterSettingsPage: what others see of a tester, the tax details for gift cards, a message to the
 * team, and the data: a copy of it, or deleting it.
 */
import { useState, useEffect } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { useAuth } from '../../lib/auth'
import { plainApiError } from '../../lib/humanizeApiError'
import { usePageData } from '../../lib/usePageData'
import { TESTER_API_OPTS } from '../../lib/tester-page-data'
import { apiFetch } from '../../lib/supabase'
import { useToast } from '../../lib/toast'
import { Btn, Callout, Checkbox, Input, PageColumns, Section, Textarea } from '../../components/ui'
import { Modal } from '../../components/Modal'
import { PageLoadError } from '../../components/PageLoadError'
import { PanelSkeleton } from '../../components/skeletons/PanelSkeleton'
import { KycForm } from '../../components/tester/KycForm'
import { TesterPageIntro } from '../../components/tester/tester-ui'
import { SELECTED_TONE, SELECTED_TONE_IDLE } from '../../lib/chipTone'
import { HelpNote } from '../../components/ui/HelpNote'
import { PAGE_CONTENT_STACK } from '../../lib/pageLayout'

const EXPERTISE_OPTIONS = [
  'web', 'ios', 'android', 'accessibility', 'security',
  'performance', 'i18n', 'ux', 'api', 'desktop',
]

interface TesterProfile {
  handle: string | null
  bio: string | null
  expertiseTags: string[]
  country: string | null
  kycStatus: 'none' | 'pending' | 'cleared' | 'rejected'
  kycClearedAt: string | null
  privacyPublicHandle: boolean
  privacyPublicLeaderboard: boolean
}

export function TesterSettingsPage() {
  const toast = useToast()
  const navigate = useNavigate()
  const { hash } = useLocation()
  const { signOut } = useAuth()
  const { data: profile, loading, error: profileError, reload } = usePageData<TesterProfile>('/v1/tester/me', TESTER_API_OPTS)
  const [saving, setSaving] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false)
  const [form, setForm] = useState<Partial<TesterProfile>>({})
  const [feedback, setFeedback] = useState({ subject: '', body: '' })
  const [feedbackState, setFeedbackState] = useState<'idle' | 'sending' | 'sent' | 'error'>('idle')

  useEffect(() => {
    if (profile) setForm(profile)
  }, [profile])

  // Wallet and Learn link here with #kyc / #feedback; an in-app navigation
  // does not scroll to the anchor by itself.
  useEffect(() => {
    if (!hash || loading) return
    document.getElementById(hash.slice(1))?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }, [hash, loading])

  const handleSave = async () => {
    setSaving(true)
    try {
      const res = await apiFetch('/v1/tester/me', {
        method: 'PUT',
        scope: 'none',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          handle: form.handle ?? null,
          bio: form.bio ?? null,
          expertiseTags: form.expertiseTags ?? [],
          country: form.country ?? null,
          privacyPublicHandle: form.privacyPublicHandle ?? false,
          privacyPublicLeaderboard: form.privacyPublicLeaderboard ?? false,
        }),
      })
      if (res.ok) {
        toast.success('Profile saved.')
        reload()
      } else {
        toast.error(plainApiError(res.error, 'Could not save your profile. Try again.'))
      }
    } finally {
      setSaving(false)
    }
  }

  const handleExport = async () => {
    const res = await apiFetch<Record<string, unknown>>('/v1/tester/export', { method: 'POST', scope: 'none' })
    if (!res.ok || res.data == null) {
      toast.error(res.error?.message ?? 'Export failed.')
      return
    }
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(res.data, null, 2)], { type: 'application/json' }),
    )
    const a = document.createElement('a')
    a.href = url
    a.download = 'mushi-tester-data.json'
    a.click()
    URL.revokeObjectURL(url)
    toast.success('Download started.')
  }

  const handleDelete = async () => {
    setDeleting(true)
    try {
      const res = await apiFetch('/v1/tester/delete', { method: 'POST', scope: 'none' })
      if (res.ok) {
        // Sign out before leaving: the old raw '/login' redirect skipped the
        // router base path (a 404 in production) and kept the session alive.
        toast.success('Your tester data was deleted.')
        if (await signOut()) navigate('/login', { replace: true })
        else setDeleting(false)
      } else {
        toast.error(plainApiError(res.error, 'Could not delete your tester data. Try again.'))
        setDeleting(false)
      }
    } catch {
      setDeleting(false)
      toast.error('Could not delete account. Check your connection and try again.')
    }
  }

  const handleSendFeedback = async () => {
    if (feedback.subject.trim().length < 3 || feedback.body.trim().length < 10) return
    setFeedbackState('sending')
    try {
      const res = await apiFetch('/v1/support/contact', {
        method: 'POST',
        scope: 'none',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...feedback, category: 'other' }),
      })
      if (res.ok) {
        setFeedbackState('sent')
        setFeedback({ subject: '', body: '' })
        toast.success('Feedback sent.')
      } else {
        setFeedbackState('error')
        toast.error(res.error?.message ?? 'Failed to send feedback.')
      }
    } catch {
      setFeedbackState('error')
      toast.error('Could not send feedback. Check your connection and try again.')
    }
  }

  const toggleTag = (tag: string) => {
    const current = form.expertiseTags ?? []
    setForm(f => ({
      ...f,
      expertiseTags: current.includes(tag)
        ? current.filter(t => t !== tag)
        : [...current, tag],
    }))
  }

  const profileForm = (
    <Section title="Public profile">
      <div className="max-w-xl space-y-4">
        <div>
          <Input id="tester-handle" label="Handle" placeholder="your-handle" value={form.handle ?? ''} onChange={(e) => setForm((f) => ({ ...f, handle: e.target.value }))} />
          <p className="mt-1 text-xs text-fg-secondary">Shown on the public leaderboard. No spaces.</p>
        </div>
        <Textarea id="tester-bio" label="Bio" placeholder="Tell developers what you test for…" rows={2} value={form.bio ?? ''} onChange={(e) => setForm((f) => ({ ...f, bio: e.target.value }))} />
        <div role="group" aria-label="Expertise tags">
          <p className="mb-2 text-xs font-medium text-fg-secondary">Expertise tags</p>
          <div className="flex flex-wrap gap-2">
            {EXPERTISE_OPTIONS.map((tag) => {
              const selected = (form.expertiseTags ?? []).includes(tag)
              return (
                <button
                  key={tag}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => toggleTag(tag)}
                  className={`min-h-8 rounded-full border px-3 py-1 text-xs font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/60 max-sm:min-h-10 ${selected ? SELECTED_TONE : SELECTED_TONE_IDLE}`}
                >
                  {tag}
                </button>
              )
            })}
          </div>
        </div>
        <Input
          id="tester-country"
          label="Country"
          placeholder="e.g. US, JP, TH"
          value={form.country ?? ''}
          onChange={(e) => setForm((f) => ({ ...f, country: e.target.value }))}
          maxLength={2}
          containerClassName="w-32"
        />
        <div className="flex flex-col items-start gap-2 border-t border-rule-subtle pt-4">
          <Checkbox label="Show my handle on the public tester leaderboard" checked={form.privacyPublicHandle ?? true} onChange={(v) => setForm((f) => ({ ...f, privacyPublicHandle: v }))} />
          <Checkbox label="Include my stats in the 30-day leaderboard" checked={form.privacyPublicLeaderboard ?? true} onChange={(v) => setForm((f) => ({ ...f, privacyPublicLeaderboard: v }))} />
        </div>
        <Btn kind="save" onClick={handleSave} loading={saving} className="max-sm:w-full">
          Save changes
        </Btn>
      </div>
    </Section>
  )

  const identity = (
    <Section title="Identity verification (KYC)" id="kyc">
      {profile?.kycStatus === 'cleared' ? (
        <div className="text-sm">
          <p className="font-medium text-fg">Identity verified</p>
          <p className="text-fg-secondary">Gift card redemptions up to $599/yr are unlocked.</p>
        </div>
      ) : profile?.kycStatus === 'pending' ? (
        <div className="text-sm">
          <p className="font-medium text-fg">Verification in progress</p>
          <p className="text-fg-secondary">Typically clears within 2 business days.</p>
        </div>
      ) : (
        <div className="max-w-xl space-y-4">
          {/* KYC copy stays on screen as one line (text walls round 3, regression fix). */}
          <HelpNote lead={<>W-9 or W-8BEN is required once redemptions reach $400 a year.</>} className="text-sm text-fg-secondary">
            Identity verification (W-9 or W-8BEN) is required once your gift-card redemptions reach $400 in a
            calendar year. You can also complete it proactively.
          </HelpNote>
          <KycForm countryCode={profile?.country ?? null} onSubmitted={() => reload()} />
        </div>
      )}
    </Section>
  )

  const contact = (
    <Section title="Send feedback" id="feedback">
      {feedbackState === 'sent' ? (
        <div className="text-sm" role="status">
          <p className="font-medium text-fg">Feedback sent</p>
          <p className="text-fg-secondary">We usually respond within 2 business days.</p>
        </div>
      ) : (
        <div className="space-y-4">
          <p className="text-sm text-fg-secondary">For a problem with Bounties itself, or an idea. It goes to the Mushi Mushi team.</p>
          <Input id="feedback-subject" label="Subject" placeholder="e.g. Wallet balance is wrong" value={feedback.subject} onChange={(e) => setFeedback((f) => ({ ...f, subject: e.target.value }))} />
          <Textarea id="feedback-body" label="What happened, or your idea" rows={4} value={feedback.body} onChange={(e) => setFeedback((f) => ({ ...f, body: e.target.value }))} />
          {feedbackState === 'error' ? (
            <Callout tone="danger" role="alert">
              <p className="text-sm text-fg">Could not send it. Your text is still here; try again.</p>
            </Callout>
          ) : null}
          <Btn
            kind="send"
            variant="ghost"
            loading={feedbackState === 'sending'}
            disabled={feedback.subject.trim().length < 3 || feedback.body.trim().length < 10}
            onClick={handleSendFeedback}
          >
            Send feedback
          </Btn>
        </div>
      )}
    </Section>
  )

  const data = (
    <Section title="Data & privacy">
      <p className="mb-3 text-sm text-fg-secondary">
        Under GDPR and CCPA, you can download a copy of your data or permanently delete your tester account.
      </p>
      <div className="flex flex-wrap gap-2">
        <Btn kind="bring" glyph="download" variant="ghost" onClick={handleExport}>
          Download my data
        </Btn>
        <Btn kind="destructive" variant="ghost" onClick={() => setShowDeleteConfirm(true)}>
          Delete account
        </Btn>
      </div>
    </Section>
  )

  return (
    <div className={PAGE_CONTENT_STACK}>
      <TesterPageIntro title="Profile settings" description="What others see of you, your tax details, and your data." />

      {loading ? <PanelSkeleton rows={4} label="Loading your profile" /> : null}
      {!loading && profileError ? <PageLoadError error={profileError} resource="your profile" onRetry={reload} /> : null}

      {!loading && !profileError ? (
        <PageColumns
          asideLabel="Feedback and your data"
          aside={
            <>
              {contact}
              {data}
            </>
          }
        >
          {profileForm}
          {identity}
        </PageColumns>
      ) : null}

      <Modal
        open={showDeleteConfirm}
        onClose={() => setShowDeleteConfirm(false)}
        title={<span className="text-danger">Delete tester account?</span>}
        footer={
          <div className="flex gap-2">
            <Btn kind="quiet" variant="ghost" className="flex-1 justify-center" onClick={() => setShowDeleteConfirm(false)}>
              Cancel
            </Btn>
            <Btn kind="destructive"
              variant="danger"
              className="flex-1 justify-center"
              disabled={deleting}
              onClick={handleDelete}
            >
              {deleting ? 'Deleting…' : 'Delete permanently'}
            </Btn>
          </div>
        }
      >
        {/* A warning before a destructive action is never behind an (i) (text walls round 3, regression fix). */}
        <p className="text-sm text-fg-secondary">
          This permanently deletes your tester profile, submissions and unredeemed balance. It cannot be undone; pending
          redemptions are cancelled.
        </p>
      </Modal>
    </div>
  )
}
