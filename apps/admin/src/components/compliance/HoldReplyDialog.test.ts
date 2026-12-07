import { describe, expect, it } from 'vitest'
import { holdReply } from './HoldReplyDialog'

describe('reply to a person whose erasure waits for a legal hold', () => {
  it('says what is kept, why, and where to complain, in both languages', () => {
    const en = holdReply('en', 'Acme')
    for (const part of ['Acme', 'legal claim', 'What we keep', 'data protection authority', 'court']) expect(en).toContain(part)
    const ja = holdReply('ja', 'Acme')
    for (const part of ['Acme', '法的な請求', '保管しているもの', '個人情報保護委員会', '裁判所']) expect(ja).toContain(part)
  })
})
