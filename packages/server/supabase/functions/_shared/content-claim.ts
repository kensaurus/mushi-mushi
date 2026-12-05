/**
 * FILE: packages/server/supabase/functions/_shared/content-claim.ts
 * PURPOSE: "Not a code bug": a report that says some real-world content is
 *          wrong (a fact, a price, a date or opening hours, legal or tax
 *          wording, a translation, or what a plan includes) rather than the
 *          app misbehaving. A coding agent cannot know the right answer; it
 *          can only make one up and ship it. Such a report goes to a person,
 *          never to an agent on Mushi's own initiative (automatic dispatch,
 *          spend-down, a lane picking open reports, the Cursor plugin).
 *          A person who reads it and starts a fix themselves still may.
 *
 *          Two signals, either one is enough:
 *            1. Stage 2's own label (stage2_analysis.contentClaim), set by
 *               the classifier model from the whole report.
 *            2. The report's words: one sentence that names such content AND
 *               says it is wrong ("the price is wrong", "営業時間が違う",
 *               "แปลผิด"). Wrong both ways is the safe side: a false hit only
 *               means a person looks first.
 *
 * WHY (2026-12-05): a widget report that a Thai tone was wrong became a code
 *          change that only the AI review caught; the existing tone was right.
 *
 *          Pure, no imports: vitest loads it directly.
 */

export const CONTENT_CLAIM_KINDS = ['fact', 'price', 'hours', 'legal', 'translation', 'entitlement'] as const
export type ContentClaimKind = (typeof CONTENT_CLAIM_KINDS)[number]

/** How the console and the skip reason name each kind. */
export const CONTENT_CLAIM_LABELS: Record<ContentClaimKind, string> = {
  fact: 'a fact',
  price: 'a price',
  hours: 'a date or opening hours',
  legal: 'legal or tax wording',
  translation: 'a translation',
  entitlement: 'what a plan includes',
}

export interface ContentClaimReport {
  summary?: string | null
  title?: string | null
  description?: string | null
  stage2_analysis?: Record<string, unknown> | null
}

export interface ContentClaim {
  kind: ContentClaimKind
  /** 'diagnosis': Stage 2 labelled it; 'words': a sentence of the report says so. */
  from: 'diagnosis' | 'words'
}

export function isContentClaimKind(v: unknown): v is ContentClaimKind {
  return typeof v === 'string' && (CONTENT_CLAIM_KINDS as readonly string[]).includes(v)
}

/** Says something is wrong or should differ. English, Japanese, Thai. */
const WRONG =
  /\b(?:wrong|incorrect|inaccurate|outdated|out of date|not (?:correct|right|accurate|true)|should (?:be|say|read|show|include|have|cost)|is actually|are actually|supposed to (?:be|have|include|cost)|mistake|mistaken|error in)\b|間違|違う|違います|誤り|誤っ|正しくな|おかしい|ผิด|ไม่ถูก/i

/** Content nouns per kind. Order matters: the first kind whose noun is in the sentence wins. */
const NOUNS: ReadonlyArray<[ContentClaimKind, RegExp]> = [
  ['translation', /\b(?:translation|translated|mistranslat\w*|transliteration|romani[sz]ation|pronunciation|tone marks?|meaning of)\b|翻訳|訳が|和訳|英訳|読み方|声調|คำแปล|แปล|วรรณยุกต์|การออกเสียง/i],
  ['price', /\b(?:price|prices|pricing|priced|costs?|fees?|fare|fares|rates?)\b|価格|料金|値段|金額|ราคา|ค่าบริการ/i],
  ['hours', /\b(?:opening (?:hours|times|days)|business hours|operating hours|store hours|office hours|holiday hours|closing time|opening time|open (?:on|until|from)|closed on|timetable|event date)\b|営業時間|定休日|開店|閉店|スケジュール|เวลาเปิด|เวลาทำการ|วันหยุด/i],
  ['legal', /\b(?:tax|taxes|vat|gst|sales tax|legal|law|laws|lawful|illegal|terms of (?:service|use)|privacy policy|refund policy|regulation|regulations|compliance|license|licence|disclaimer)\b|税|消費税|法律|法的|規約|利用規約|プライバシーポリシー|ภาษี|กฎหมาย|ข้อกำหนด/i],
  ['entitlement', /\b(?:my plan|the plan|plus plan|pro plan|premium|subscription|subscribers?|free tier|free plan|trial|tier)\b[^.!?\n]{0,60}\b(?:include|includes|included|get|gets|allow|allows|limit|quota|allowance|access)\b|プラン|サブスク|แพ็กเกจ|สมาชิก/i],
  ['fact', /\b(?:fact|facts|factual|information|info|address|phone number|statistic|statistics|figures?|population|capital of|founded in|born in)\b|情報|住所|電話番号|事実|ข้อมูล|ที่อยู่/i],
]

/** Code-bug words: a sentence about a key, a crash or a layout is about the app, not the content. */
const CODE_WORDS =
  /\b(?:missing|untranslated|not translated|key|keys|placeholder|undefined|null|nan|crash(?:es|ed)?|error code|exception|stack|overflow(?:s|ing)?|cut off|truncat\w*|overlap\w*|layout|button|click|tap|loading|spinner|blank|format(?:ting|ted)?|currency symbol|decimal|rounding|timezone|time zone|picker|calendar widget)\b/i

const SENTENCE = /[.!?。！？\n]+/

/** The words-only half: one sentence naming content and saying it is wrong. */
export function contentClaimFromWords(text: string): ContentClaimKind | null {
  for (const raw of text.slice(0, 4000).split(SENTENCE)) {
    const s = raw.trim()
    if (!s || !WRONG.test(s) || CODE_WORDS.test(s)) continue
    for (const [kind, re] of NOUNS) if (re.test(s)) return kind
  }
  return null
}

/** Is this report a content claim, and which kind? null: a code bug as far as Mushi can tell. */
export function contentClaimOf(r: ContentClaimReport | null | undefined): ContentClaim | null {
  if (!r) return null
  const label = r.stage2_analysis?.contentClaim
  if (isContentClaimKind(label)) return { kind: label, from: 'diagnosis' }
  const text = [r.title, r.summary, r.description].filter((t): t is string => typeof t === 'string' && t.trim() !== '').join('\n')
  const kind = text ? contentClaimFromWords(text) : null
  return kind ? { kind, from: 'words' } : null
}

/** The skip line for a content claim, in the brakes' voice. */
export function contentClaimReason(c: ContentClaim): string {
  return `Needs you: this report says ${CONTENT_CLAIM_LABELS[c.kind]} is wrong. That is content, not code: a coding agent cannot know the right answer, so Mushi never sends it one on its own. Check it and correct it yourself, or start a fix if it really is code.`
}
