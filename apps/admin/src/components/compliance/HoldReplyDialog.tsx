/**
 * FILE: apps/admin/src/components/compliance/HoldReplyDialog.tsx
 * PURPOSE: A ready reply for the person whose erasure waits for a legal hold
 *          (legal review L1, rule 6): what is kept, why, and where they can
 *          complain. English and Japanese. The owner sends it; Mushi does not.
 */
import { useState } from 'react'
import { Modal } from '../Modal'
import { HelpNote } from '../ui/HelpNote'
import { Btn, CopyButton, Textarea } from '../ui'

type Lang = 'en' | 'ja'

/** @internal Exported for tests. */
export function holdReply(lang: Lang, appName: string): string {
  if (lang === 'ja') {
    return [
      `${appName}のデータ削除のご依頼を受け付けました。`,
      '法的な請求への対応に必要なため、現時点では削除できません。',
      '保管しているもの: お送りいただいた報告、添付の画面画像やファイル、それらに紐づくアカウント情報。',
      '保管が不要になりましたら、削除いたします。',
      'ご不明な点やご異議がありましたら、このメッセージにご返信ください。個人情報保護委員会や、お住まいの国・地域のデータ保護機関に苦情を申し立てることも、裁判所に訴えることもできます。',
    ].join('\n\n')
  }
  return [
    `We received your request to delete your data in ${appName}.`,
    "We can't delete it yet, because we need it for a legal claim.",
    'What we keep: the reports you sent, the screenshots and files that came with them, and the account details linked to them.',
    'We will delete it when we no longer need it for that claim.',
    'If you have a question or disagree, reply to this message. You can also complain to the data protection authority where you live, or go to court.',
  ].join('\n\n')
}

export function HoldReplyDialog({ appName, onClose }: { appName: string; onClose: () => void }) {
  const [lang, setLang] = useState<Lang>('en')
  const [text, setText] = useState(() => holdReply('en', appName))
  const pick = (next: Lang) => {
    setLang(next)
    setText(holdReply(next, appName))
  }
  return (
    <Modal
      open
      onClose={onClose}
      title="Reply to this person"
      footer={
        <div className="flex justify-end">
          <Btn kind="quiet" variant="ghost" size="sm" onClick={onClose}>
            Close
          </Btn>
        </div>
      }
    >
      <div className="space-y-3 text-sm">
        <HelpNote>
          Send this yourself within one month of the request. Check that it fits your case first: it is a starting
          point, not legal advice.
        </HelpNote>
        <div className="flex items-center gap-2">
          <Btn kind="quiet" glyph="none" size="sm" variant={lang === 'en' ? 'primary' : 'ghost'} aria-pressed={lang === 'en'} onClick={() => pick('en')}>
            English
          </Btn>
          <Btn kind="quiet" glyph="none" size="sm" variant={lang === 'ja' ? 'primary' : 'ghost'} aria-pressed={lang === 'ja'} onClick={() => pick('ja')}>
            日本語
          </Btn>
          <CopyButton value={text} label="Copy reply" size="md" className="ml-auto" />
        </div>
        <Textarea label="Reply" value={text} onChange={(e) => setText(e.target.value)} rows={12} lang={lang} />
      </div>
    </Modal>
  )
}
