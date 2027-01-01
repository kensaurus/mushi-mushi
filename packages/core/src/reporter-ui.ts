// SPDX-License-Identifier: MIT
// Copyright (c) 2024–2026 kensaurus LLC — Mushi Mushi
/**
 * FILE: reporter-ui.ts
 * PURPOSE: The one reporter-facing vocabulary shared by every SDK widget
 *          (web, React Native, Capacitor): report categories, the end-user
 *          status table, the timeline kinds and their copy in every REPORTER_LOCALES language.
 *
 * OVERVIEW:
 * - `reporterStatus(report, locale)` maps all 14 internal `reports.status`
 *   values (plus the `awaiting_reporter` and duplicate-group overlays and the
 *   feature-request variants) onto eight end-user states. There is no branch
 *   that echoes the raw status: an unknown value reads as "Received".
 * - `reporterTimelineText(kind, params, locale)` renders pipeline events from
 *   a fixed template per kind. Stored notification payload text is never
 *   shown, so internal category / severity can not leak to a reporter.
 * - No state before confirmation says "fixed" (ADR 0139, D14): a report the
 *   reporter can still answer Yes / Not yet (`canVerify`) reads "Fix in the
 *   app", "Fix in v1.4" or "Fix coming in the next update". Only `verified`
 *   (the reporter said it works, or another E4 route) says "Confirmed fixed".
 *   reporter-ui-done-words.test.ts checks every locale.
 *
 * USAGE:
 * - `import { reporterStatus } from '@mushi-mushi/core/reporter-ui'`
 * - Shipped as a subpath so the main `@mushi-mushi/core` entry stays within
 *   its size budget; nothing here is re-exported from `index.ts`.
 *
 * Plan 018 (docs/execplans/reporter-loop-v2.md) §2.1 and §2.3.
 */

/** Every value `reports_status_check` allows. Pinned to the server list by a test. */
export const REPORTER_CANONICAL_STATUSES = [
  'new',
  'pending',
  'submitted',
  'queued',
  'classified',
  'grouped',
  'fixing',
  'fixed',
  'dismissed',
  'triaged',
  'in_progress',
  'resolved',
  'verified',
  'reopened',
] as const;

export type ReporterCanonicalStatus = (typeof REPORTER_CANONICAL_STATUSES)[number];

export const REPORTER_LOCALES = ['en', 'ja', 'es', 'th', 'zh', 'de', 'fr', 'ko'] as const;
export type ReporterLocale = (typeof REPORTER_LOCALES)[number];

/** Optional type chips on the one-screen report form, in display order. */
export const REPORTER_CATEGORIES = ['bug', 'slow', 'visual', 'confusing', 'idea'] as const;
export type ReporterCategory = (typeof REPORTER_CATEGORIES)[number];

/** `closed_reason` values the `reports_closed_reason_check` constraint allows. */
export const REPORTER_CLOSED_REASONS = [
  'duplicate',
  'not_reproducible',
  'wont_fix',
  'working_as_intended',
  'spam',
] as const;
export type ReporterClosedReason = (typeof REPORTER_CLOSED_REASONS)[number];

export type ReporterTone =
  | 'neutral'
  | 'info'
  | 'attention'
  | 'progress'
  | 'success'
  | 'success-muted'
  | 'muted';

/** The end-user state a report is shown in. */
export type ReporterStatusKey =
  | 'received'
  | 'reviewing'
  | 'reviewing_again'
  | 'fixing'
  | 'verified'
  | 'fixed_next'
  /** Merged, not seen in the app yet (`fix_rollout: 'checking'`, ADR 0131 N4). */
  | 'fixed_merged'
  /**
   * Merged 7+ days ago and never seen in a production deploy (`fix_rollout: 'unproven'`): not
   * "Fixed", because nothing confirmed it (ADR 0133: fixed only at E4). The reporter's answer is
   * the confirmation, so it still asks.
   */
  | 'fixed_unconfirmed'
  | 'fixed_version'
  | 'fixed'
  | 'closed'
  | 'waiting';

/** Base state per internal status, before overlays. Exhaustive by type. */
const BASE_STATE: Record<ReporterCanonicalStatus, ReporterStatusKey> = {
  new: 'received',
  pending: 'received',
  submitted: 'received',
  queued: 'received',
  classified: 'reviewing',
  triaged: 'reviewing',
  grouped: 'reviewing',
  reopened: 'reviewing_again',
  fixing: 'fixing',
  in_progress: 'fixing',
  verified: 'verified',
  fixed: 'fixed_next',
  resolved: 'fixed',
  dismissed: 'closed',
};

const TONE: Record<ReporterStatusKey, ReporterTone> = {
  received: 'neutral',
  reviewing: 'info',
  reviewing_again: 'info',
  fixing: 'progress',
  verified: 'success-muted',
  fixed_next: 'success',
  fixed_merged: 'progress',
  fixed_unconfirmed: 'progress',
  fixed_version: 'success',
  fixed: 'success',
  closed: 'muted',
  waiting: 'attention',
};

/** Timeline entry kinds the reporter detail view renders (§2.3). */
export const REPORTER_TIMELINE_KINDS = [
  'received',
  'reviewing',
  'duplicate_linked',
  'info_requested',
  'comment',
  'reporter_comment',
  'fix_started',
  'merged',
  'fixed',
  'released',
  'verified',
  'reopened',
  'closed',
] as const;
export type ReporterTimelineKind = (typeof REPORTER_TIMELINE_KINDS)[number];

export interface ReporterCopy {
  status: Record<ReporterStatusKey, string>;
  detail: Record<ReporterStatusKey, string>;
  idea: { received: string; reviewing: string; fixing: string; shipped: string; shippedVersion: string };
  /**
   * `expired_no_progress`: set aside after 30 days with no progress. Its reporter is told since
   * 2026-12-09 (no end user's report closes in silence).
   */
  closedReason: Record<Exclude<ReporterClosedReason, 'spam'>, string> & { expired_no_progress: string; none: string };
  others: { few: string; many: string };
  /**
   * `fixed` is the fix a person marked done; `fixed_live` and `fixed_unproven` are the same event
   * when its notice said why (`fix_reason`): seen in the app, or merged 7 days ago and never seen
   * live. None says "fixed": only the reporter's answer confirms it (ADR 0139, D14).
   */
  timeline: Record<Exclude<ReporterTimelineKind, 'comment' | 'closed'>, string> & { fixed_live: string; fixed_unproven: string };
  categories: Record<ReporterCategory, string>;
  ui: {
    yes: string;
    notYet: string;
    empty: string;
    loadError: string;
    retry: string;
    sending: string;
    sent: string;
    sendFailed: string;
    noReplies: string;
    you: string;
    developer: string;
    addWords: string;
    developerReplied: string;
    updates: string;
    /** `updates` for exactly one. */
    update: string;
    /** Receipt after sending (replaces the form in place). */
    receipt: string;
    /** The list while the last person on this device has not signed in again. */
    signIn: string;
    /** The receipt then: its replies open once they sign in. */
    sentSignIn: string;
    trackIt: string;
    done: string;
    /** Email opt-in on the receipt / report detail (never pre-ticked). */
    emailOptIn: string;
    emailPlaceholder: string;
    emailSubmit: string;
    emailCheckInbox: string;
    emailInvalid: string;
    emailFailed: string;
    /** Next-visit toast. */
    toastReplied: string;
    toastFixed: string;
    view: string;
    /** Link text to the pull request that fixed the report (`fix_url`); opens in a new tab. */
    seeFix: string;
  };
}

const EN: ReporterCopy = {
  status: {
    received: 'Received',
    reviewing: 'Looking into it',
    reviewing_again: 'Looking into it again',
    fixing: 'Fix in progress',
    verified: 'Confirmed fixed',
    fixed_next: 'Fix coming in the next update',
    fixed_merged: "Fix merged · checking it's live",
    fixed_unconfirmed: 'Fix merged · not seen live yet',
    fixed_version: 'Fix in v{version}',
    fixed: 'Fix in the app',
    closed: 'Closed',
    waiting: 'Waiting on you',
  },
  detail: {
    received: 'We got it.',
    reviewing: 'The developer has it on their list.',
    reviewing_again: 'Thanks — we reopened it.',
    fixing: 'A fix is being worked on.',
    verified: 'You confirmed the fix. Thank you!',
    fixed_next: 'It ships in the next release.',
    fixed_merged: "We'll tell you once it's in the app.",
    fixed_unconfirmed: 'Does it work for you now? Tell us either way.',
    fixed_version: 'Update to v{version}. Does it work for you now?',
    fixed: 'A fix is now in the app — does it work for you?',
    closed: 'Closed.',
    waiting: 'The developer asked a question — reply below.',
  },
  idea: {
    received: 'Thanks for the idea',
    reviewing: 'Under consideration',
    fixing: 'Being built',
    shipped: 'Shipped',
    shippedVersion: 'Shipped in v{version}',
  },
  closedReason: {
    duplicate: "Same as an earlier report — we'll update you there.",
    not_reproducible: "We couldn't reproduce it. Reply if it happens again.",
    wont_fix: 'We decided not to change this.',
    working_as_intended: 'This is expected behaviour.',
    expired_no_progress: "We couldn't get to it for now and closed it. Reply if it still happens.",
    none: 'Closed.',
  },
  others: {
    few: 'You and a few others reported this',
    many: 'Many people reported this',
  },
  timeline: {
    received: 'You reported this',
    reviewing: 'The developer is looking into it',
    duplicate_linked: "Same as an existing report — we'll update you there",
    info_requested: 'The developer asked: {text}',
    reporter_comment: 'You',
    fix_started: 'A fix is in progress',
    merged: "Fix merged — we'll tell you once it's in the app",
    fixed: 'The developer made a fix for your report. Does it work for you now?',
    fixed_live: 'A fix is now in the app — does it work for you?',
    fixed_unproven: 'A fix for your report was merged 7 days ago. Tap to tell us if it works for you.',
    released: 'Shipped in v{version} — update to get it',
    verified: "You confirmed it's fixed",
    reopened: 'Reopened',
  },
  categories: {
    bug: 'Bug',
    slow: 'Slow',
    visual: 'Looks wrong',
    confusing: 'Confusing',
    idea: 'Idea',
  },
  ui: {
    yes: 'Yes',
    notYet: 'Not yet',
    empty: 'Nothing yet — your reports will show up here with updates.',
    loadError: "Couldn't load updates",
    retry: 'Retry',
    sending: 'Sending…',
    sent: 'Sent',
    sendFailed: 'Failed',
    noReplies: 'No developer replies yet.',
    you: 'You',
    developer: 'Developer',
    addWords: 'Add a few words',
    developerReplied: 'Developer replied: “{text}”',
    updates: '{n} updates on your reports',
    update: '1 update on your report',
    receipt: "Sent. We'll let you know here when there's news.",
    signIn: 'Sign in to see your reports.',
    sentSignIn: 'Sent. Sign in to follow its progress.',
    trackIt: 'Track it',
    done: 'Done',
    emailOptIn: 'Get updates by email',
    emailPlaceholder: 'you@example.com',
    emailSubmit: 'Email me updates',
    emailCheckInbox: 'Check your inbox and tap the link to confirm.',
    emailInvalid: 'That does not look like an email address.',
    emailFailed: "Couldn't set up email updates. Try again later.",
    toastReplied: 'The developer replied to your report',
    toastFixed: 'A fix for your bug is ready',
    view: 'View',
    seeFix: 'See the fix',
  },
};

const JA: ReporterCopy = {
  status: {
    received: '受け付けました',
    reviewing: '確認中',
    reviewing_again: '再確認中',
    fixing: '修正中',
    verified: '修正を確認済み',
    fixed_next: '次のアップデートで修正予定',
    fixed_merged: '修正をマージ済み · 反映を確認中',
    fixed_unconfirmed: '修正をマージ済み · アプリへの反映は未確認',
    fixed_version: 'v{version} に修正が入りました',
    fixed: '修正がアプリに反映',
    closed: '終了',
    waiting: 'あなたの返信待ち',
  },
  detail: {
    received: '報告を受け取りました。',
    reviewing: '開発者が対応リストに入れました。',
    reviewing_again: 'ありがとうございます。再度確認しています。',
    fixing: '修正に取り組んでいます。',
    verified: '修正を確認いただきありがとうございます！',
    fixed_next: '次のリリースで反映されます。',
    fixed_merged: 'アプリに反映されたらお知らせします。',
    fixed_unconfirmed: '解決しましたか？どちらでも教えてください。',
    fixed_version: 'v{version} にアップデートしてください。解決しましたか？',
    fixed: '修正がアプリに入りました。直っているか確かめてもらえますか？',
    closed: '終了しました。',
    waiting: '開発者から質問があります。下から返信してください。',
  },
  idea: {
    received: 'アイデアをありがとうございます',
    reviewing: '検討中',
    fixing: '開発中',
    shipped: 'リリース済み',
    shippedVersion: 'v{version} でリリース済み',
  },
  closedReason: {
    duplicate: '以前の報告と同じ内容です。そちらで進捗をお知らせします。',
    not_reproducible: '再現できませんでした。再発したら返信してください。',
    wont_fix: 'この点は変更しないことにしました。',
    working_as_intended: 'これは想定どおりの動作です。',
    expired_no_progress: '今は対応できず、いったん閉じました。まだ起きる場合は返信してください。',
    none: '終了しました。',
  },
  others: {
    few: 'あなたを含め数人が報告しています',
    many: '多くの人が報告しています',
  },
  timeline: {
    received: 'あなたが報告しました',
    reviewing: '開発者が確認しています',
    duplicate_linked: '既存の報告と同じ内容です。そちらで進捗をお知らせします',
    info_requested: '開発者からの質問: {text}',
    reporter_comment: 'あなた',
    fix_started: '修正中です',
    merged: '修正をマージしました — アプリに反映されたらお知らせします',
    fixed: '開発者が修正を用意しました。直っているか確かめてもらえますか？',
    fixed_live: '修正がアプリに入りました。直っているか確かめてもらえますか？',
    fixed_unproven: '修正は7日前にマージされました。直っているか教えてください。',
    released: 'v{version} でリリース — アップデートしてください',
    verified: '修正を確認しました',
    reopened: '再オープンしました',
  },
  categories: {
    bug: 'バグ',
    slow: '遅い',
    visual: '表示がおかしい',
    confusing: 'わかりにくい',
    idea: 'アイデア',
  },
  ui: {
    yes: 'はい',
    notYet: 'まだ',
    empty: 'まだありません。報告するとここに進捗が表示されます。',
    loadError: '更新を読み込めませんでした',
    retry: '再試行',
    sending: '送信中…',
    sent: '送信しました',
    sendFailed: '送信失敗',
    noReplies: '開発者からの返信はまだありません。',
    you: 'あなた',
    developer: '開発者',
    addWords: 'もう少し詳しく書いてください',
    developerReplied: '開発者からの返信:「{text}」',
    updates: 'あなたの報告に {n} 件の更新があります',
    update: 'あなたの報告に 1 件の更新があります',
    receipt: '送信しました。進展があればここでお知らせします。',
    signIn: '報告を見るにはサインインしてください。',
    sentSignIn: '送信しました。サインインすると進み具合を確認できます。',
    trackIt: '経過を見る',
    done: '閉じる',
    emailOptIn: 'メールで更新を受け取る',
    emailPlaceholder: 'you@example.com',
    emailSubmit: 'メールで受け取る',
    emailCheckInbox: '受信トレイのメールのリンクをタップして確認してください。',
    emailInvalid: 'メールアドレスの形式が正しくありません。',
    emailFailed: 'メール通知を設定できませんでした。後でもう一度お試しください。',
    toastReplied: '開発者があなたの報告に返信しました',
    toastFixed: '報告した不具合の修正が届きました',
    view: '見る',
    seeFix: '修正内容を見る',
  },
};

const ES: ReporterCopy = {
  status: {
    received: 'Recibido',
    reviewing: 'Lo estamos revisando',
    reviewing_again: 'Lo revisamos de nuevo',
    fixing: 'Corrección en curso',
    verified: 'Corrección confirmada',
    fixed_next: 'La corrección llega en la próxima actualización',
    fixed_merged: 'Corrección integrada · comprobando que ya está publicada',
    fixed_unconfirmed: 'Corrección integrada · aún sin confirmar en la app',
    fixed_version: 'Corrección en v{version}',
    fixed: 'Corrección en la app',
    closed: 'Cerrado',
    waiting: 'Esperando tu respuesta',
  },
  detail: {
    received: 'Lo recibimos.',
    reviewing: 'El desarrollador lo tiene en su lista.',
    reviewing_again: 'Gracias, lo reabrimos.',
    fixing: 'Se está trabajando en una corrección.',
    verified: 'Confirmaste la corrección. ¡Gracias!',
    fixed_next: 'Llega en la próxima versión.',
    fixed_merged: 'Te avisaremos cuando esté en la app.',
    fixed_unconfirmed: '¿Ya funciona? Cuéntanos en cualquier caso.',
    fixed_version: 'Actualiza a v{version}. ¿Ya funciona?',
    fixed: 'Ya hay una corrección en la app. ¿Te funciona?',
    closed: 'Cerrado.',
    waiting: 'El desarrollador hizo una pregunta: responde abajo.',
  },
  idea: {
    received: 'Gracias por la idea',
    reviewing: 'En consideración',
    fixing: 'En desarrollo',
    shipped: 'Publicado',
    shippedVersion: 'Publicado en v{version}',
  },
  closedReason: {
    duplicate: 'Es igual a un reporte anterior; te avisaremos allí.',
    not_reproducible: 'No pudimos reproducirlo. Responde si vuelve a pasar.',
    wont_fix: 'Decidimos no cambiar esto.',
    working_as_intended: 'Este es el comportamiento esperado.',
    expired_no_progress: 'Por ahora no pudimos atenderlo y lo cerramos. Responde si vuelve a pasar.',
    none: 'Cerrado.',
  },
  others: {
    few: 'Tú y algunas personas más reportaron esto',
    many: 'Muchas personas reportaron esto',
  },
  timeline: {
    received: 'Reportaste esto',
    reviewing: 'El desarrollador lo está revisando',
    duplicate_linked: 'Es igual a un reporte existente; te avisaremos allí',
    info_requested: 'El desarrollador preguntó: {text}',
    reporter_comment: 'Tú',
    fix_started: 'Hay una corrección en curso',
    merged: 'Corrección integrada: te avisaremos cuando esté en la app',
    fixed: 'El desarrollador preparó una corrección. ¿Ya te funciona?',
    fixed_live: 'Ya hay una corrección en la app. ¿Te funciona?',
    fixed_unproven: 'La corrección se integró hace 7 días. Cuéntanos si ya te funciona.',
    released: 'Publicado en v{version}: actualiza para tenerlo',
    verified: 'Confirmaste que está corregido',
    reopened: 'Reabierto',
  },
  categories: {
    bug: 'Error',
    slow: 'Lento',
    visual: 'Se ve mal',
    confusing: 'Confuso',
    idea: 'Idea',
  },
  ui: {
    yes: 'Sí',
    notYet: 'Todavía no',
    empty: 'Nada todavía: tus reportes aparecerán aquí con novedades.',
    loadError: 'No se pudieron cargar las novedades',
    retry: 'Reintentar',
    sending: 'Enviando…',
    sent: 'Enviado',
    sendFailed: 'Error al enviar',
    noReplies: 'El desarrollador aún no ha respondido.',
    you: 'Tú',
    developer: 'Desarrollador',
    addWords: 'Agrega algunas palabras',
    developerReplied: 'El desarrollador respondió: “{text}”',
    updates: '{n} novedades en tus reportes',
    update: '1 novedad en tu reporte',
    receipt: 'Enviado. Te avisaremos aquí cuando haya novedades.',
    signIn: 'Inicia sesión para ver tus reportes.',
    sentSignIn: 'Enviado. Inicia sesión para seguir su progreso.',
    trackIt: 'Seguirlo',
    done: 'Listo',
    emailOptIn: 'Recibir novedades por correo',
    emailPlaceholder: 'tu@example.com',
    emailSubmit: 'Enviarme novedades',
    emailCheckInbox: 'Revisa tu correo y toca el enlace para confirmar.',
    emailInvalid: 'Eso no parece un correo electrónico.',
    emailFailed: 'No pudimos activar las novedades por correo. Inténtalo más tarde.',
    toastReplied: 'El desarrollador respondió a tu reporte',
    toastFixed: 'Hay una corrección para tu error',
    view: 'Ver',
    seeFix: 'Ver la corrección',
  },
};

const TH: ReporterCopy = {
  status: {
    received: 'ได้รับแล้ว',
    reviewing: 'กำลังตรวจสอบ',
    reviewing_again: 'กำลังตรวจสอบอีกครั้ง',
    fixing: 'กำลังแก้ไข',
    verified: 'ยืนยันว่าแก้แล้ว',
    fixed_next: 'การแก้ไขจะมาในอัปเดตถัดไป',
    fixed_merged: 'รวมการแก้ไขเข้าไปแล้ว · กำลังตรวจว่าอยู่ในแอปหรือยัง',
    fixed_unconfirmed: 'รวมการแก้ไขเข้าไปแล้ว · ยังไม่ยืนยันว่าอยู่ในแอป',
    fixed_version: 'มีการแก้ไขใน v{version}',
    fixed: 'การแก้ไขอยู่ในแอปแล้ว',
    closed: 'ปิดแล้ว',
    waiting: 'รอคำตอบจากคุณ',
  },
  detail: {
    received: 'เราได้รับรายงานแล้ว',
    reviewing: 'นักพัฒนาใส่ไว้ในรายการแล้ว',
    reviewing_again: 'ขอบคุณ — เราเปิดเรื่องนี้อีกครั้งแล้ว',
    fixing: 'กำลังดำเนินการแก้ไข',
    verified: 'คุณยืนยันการแก้ไขแล้ว ขอบคุณ!',
    fixed_next: 'จะมาในรุ่นถัดไป',
    fixed_merged: 'เราจะแจ้งเมื่อการแก้ไขอยู่ในแอปแล้ว',
    fixed_unconfirmed: 'ใช้งานได้แล้วหรือยัง? บอกเราได้ทั้งสองกรณี',
    fixed_version: 'อัปเดตเป็น v{version} ตอนนี้ใช้ได้หรือยัง?',
    fixed: 'การแก้ไขอยู่ในแอปแล้ว ตอนนี้ใช้ได้หรือยัง?',
    closed: 'ปิดแล้ว',
    waiting: 'นักพัฒนามีคำถาม — ตอบด้านล่าง',
  },
  idea: {
    received: 'ขอบคุณสำหรับไอเดีย',
    reviewing: 'กำลังพิจารณา',
    fixing: 'กำลังสร้าง',
    shipped: 'เปิดใช้แล้ว',
    shippedVersion: 'เปิดใช้แล้วใน v{version}',
  },
  closedReason: {
    duplicate: 'เหมือนกับรายงานก่อนหน้า — เราจะแจ้งความคืบหน้าที่นั่น',
    not_reproducible: 'เราทำให้เกิดซ้ำไม่ได้ ตอบกลับหากเกิดขึ้นอีก',
    wont_fix: 'เราตัดสินใจไม่เปลี่ยนส่วนนี้',
    working_as_intended: 'นี่เป็นการทำงานตามที่ตั้งใจไว้',
    expired_no_progress: 'ตอนนี้เรายังดูเรื่องนี้ไม่ทัน จึงปิดไว้ก่อน ตอบกลับได้ถ้ายังเกิดอยู่',
    none: 'ปิดแล้ว',
  },
  others: {
    few: 'คุณและอีกไม่กี่คนรายงานเรื่องนี้',
    many: 'มีหลายคนรายงานเรื่องนี้',
  },
  timeline: {
    received: 'คุณรายงานเรื่องนี้',
    reviewing: 'นักพัฒนากำลังตรวจสอบ',
    duplicate_linked: 'เหมือนกับรายงานที่มีอยู่ — เราจะแจ้งความคืบหน้าที่นั่น',
    info_requested: 'นักพัฒนาถามว่า: {text}',
    reporter_comment: 'คุณ',
    fix_started: 'กำลังแก้ไข',
    merged: 'รวมการแก้ไขเข้าไปแล้ว — เราจะแจ้งเมื่ออยู่ในแอปแล้ว',
    fixed: 'นักพัฒนาเตรียมการแก้ไขไว้ให้ ตอนนี้ใช้ได้หรือยัง?',
    fixed_live: 'การแก้ไขอยู่ในแอปแล้ว ตอนนี้ใช้ได้หรือยัง?',
    fixed_unproven: 'รวมการแก้ไขเข้าไปเมื่อ 7 วันก่อน บอกเราได้ไหมว่าใช้ได้หรือยัง',
    released: 'เปิดใช้ใน v{version} — อัปเดตเพื่อรับการแก้ไข',
    verified: 'คุณยืนยันว่าแก้แล้ว',
    reopened: 'เปิดอีกครั้ง',
  },
  categories: {
    bug: 'บั๊ก',
    slow: 'ช้า',
    visual: 'แสดงผลผิด',
    confusing: 'สับสน',
    idea: 'ไอเดีย',
  },
  ui: {
    yes: 'ใช่',
    notYet: 'ยังไม่',
    empty: 'ยังไม่มี — รายงานของคุณจะแสดงที่นี่พร้อมความคืบหน้า',
    loadError: 'โหลดความคืบหน้าไม่ได้',
    retry: 'ลองอีกครั้ง',
    sending: 'กำลังส่ง…',
    sent: 'ส่งแล้ว',
    sendFailed: 'ส่งไม่สำเร็จ',
    noReplies: 'ยังไม่มีคำตอบจากนักพัฒนา',
    you: 'คุณ',
    developer: 'นักพัฒนา',
    addWords: 'เพิ่มรายละเอียดอีกเล็กน้อย',
    developerReplied: 'นักพัฒนาตอบว่า: “{text}”',
    updates: 'มีความคืบหน้า {n} รายการในรายงานของคุณ',
    update: 'มีความคืบหน้า 1 รายการในรายงานของคุณ',
    receipt: 'ส่งแล้ว เราจะแจ้งคุณที่นี่เมื่อมีความคืบหน้า',
    signIn: 'ลงชื่อเข้าใช้เพื่อดูรายงานของคุณ',
    sentSignIn: 'ส่งแล้ว ลงชื่อเข้าใช้เพื่อติดตามความคืบหน้า',
    trackIt: 'ติดตาม',
    done: 'เสร็จ',
    emailOptIn: 'รับความคืบหน้าทางอีเมล',
    emailPlaceholder: 'you@example.com',
    emailSubmit: 'ส่งความคืบหน้าทางอีเมล',
    emailCheckInbox: 'ตรวจสอบกล่องจดหมายแล้วแตะลิงก์เพื่อยืนยัน',
    emailInvalid: 'ดูเหมือนจะไม่ใช่อีเมลที่ถูกต้อง',
    emailFailed: 'ตั้งค่าการแจ้งทางอีเมลไม่สำเร็จ ลองใหม่ภายหลัง',
    toastReplied: 'นักพัฒนาตอบกลับรายงานของคุณแล้ว',
    toastFixed: 'มีการแก้ไขบั๊กที่คุณรายงานมาให้แล้ว',
    view: 'ดู',
    seeFix: 'ดูการแก้ไข',
  },
};

const ZH: ReporterCopy = {
  status: {
    received: '已收到',
    reviewing: '处理中',
    reviewing_again: '重新查看中',
    fixing: '修复中',
    verified: '已确认修复',
    fixed_next: '修复将在下次更新上线',
    fixed_merged: '修复已合并 · 正在确认上线',
    fixed_unconfirmed: '修复已合并 · 尚未确认上线',
    fixed_version: 'v{version} 包含修复',
    fixed: '修复已进入应用',
    closed: '已关闭',
    waiting: '等待你的回复',
  },
  detail: {
    received: '我们已收到你的反馈。',
    reviewing: '开发者已把它加入待处理列表。',
    reviewing_again: '谢谢，我们正在重新查看。',
    fixing: '正在修复。',
    verified: '感谢你确认修复！',
    fixed_next: '会在下一个版本中上线。',
    fixed_merged: '上线到应用后我们会通知你。',
    fixed_unconfirmed: '现在可以正常使用了吗？无论结果如何都请告诉我们。',
    fixed_version: '请更新到 v{version}。问题解决了吗？',
    fixed: '修复已进入应用，现在正常了吗？',
    closed: '已关闭。',
    waiting: '开发者有问题想问你，请在下方回复。',
  },
  idea: {
    received: '谢谢你的想法',
    reviewing: '考虑中',
    fixing: '开发中',
    shipped: '已上线',
    shippedVersion: '已在 v{version} 上线',
  },
  closedReason: {
    duplicate: '和之前的一条反馈相同，我们会在那条里通知进展。',
    not_reproducible: '我们没能复现。如果再次发生，请回复。',
    wont_fix: '我们决定不修改这一点。',
    working_as_intended: '这是预期的行为。',
    expired_no_progress: '我们暂时没能处理，先关闭了。如果问题仍然出现，请回复。',
    none: '已关闭。',
  },
  others: {
    few: '包括你在内，有几个人反馈了这个问题',
    many: '很多人反馈了这个问题',
  },
  timeline: {
    received: '你提交了反馈',
    reviewing: '开发者正在查看',
    duplicate_linked: '和已有反馈相同，我们会在那条里通知进展',
    info_requested: '开发者的问题：{text}',
    reporter_comment: '你',
    fix_started: '正在修复',
    merged: '修复已合并 — 上线到应用后会通知你',
    fixed: '开发者准备了修复，现在正常了吗？',
    fixed_live: '修复已进入应用，现在正常了吗？',
    fixed_unproven: '修复已在 7 天前合并，请告诉我们现在是否正常。',
    released: '已在 v{version} 发布 — 请更新',
    verified: '已确认修复',
    reopened: '已重新打开',
  },
  categories: {
    bug: '错误',
    slow: '慢',
    visual: '显示问题',
    confusing: '难以理解',
    idea: '想法',
  },
  ui: {
    yes: '是',
    notYet: '还没有',
    empty: '还没有反馈。提交后会在这里显示进展。',
    loadError: '无法加载更新',
    retry: '重试',
    sending: '发送中…',
    sent: '已发送',
    sendFailed: '发送失败',
    noReplies: '开发者还没有回复。',
    you: '你',
    developer: '开发者',
    addWords: '请再多写几个字',
    developerReplied: '开发者回复：“{text}”',
    updates: '你的反馈有 {n} 条更新',
    update: '你的反馈有 1 条更新',
    receipt: '已发送。有进展时会在这里通知你。',
    signIn: '登录后即可查看你的反馈。',
    sentSignIn: '已发送。登录后即可跟进进展。',
    trackIt: '查看进展',
    done: '完成',
    emailOptIn: '通过邮件接收更新',
    emailPlaceholder: 'you@example.com',
    emailSubmit: '用邮件接收',
    emailCheckInbox: '请点击收件箱中邮件里的链接完成确认。',
    emailInvalid: '邮箱地址格式不正确。',
    emailFailed: '无法设置邮件通知，请稍后再试。',
    toastReplied: '开发者回复了你的反馈',
    toastFixed: '你反馈的问题有修复了',
    view: '查看',
    seeFix: '查看修复',
  },
};

const DE: ReporterCopy = {
  status: {
    received: 'Eingegangen',
    reviewing: 'Wird geprüft',
    reviewing_again: 'Wird noch einmal geprüft',
    fixing: 'Korrektur in Arbeit',
    verified: 'Bestätigt behoben',
    fixed_next: 'Korrektur kommt mit dem nächsten Update',
    fixed_merged: 'Korrektur übernommen · wir prüfen, ob sie in der App ist',
    fixed_unconfirmed: 'Korrektur übernommen · noch nicht in der App gesehen',
    fixed_version: 'Korrektur in v{version}',
    fixed: 'Korrektur in der App',
    closed: 'Geschlossen',
    waiting: 'Wartet auf deine Antwort',
  },
  detail: {
    received: 'Deine Meldung ist angekommen.',
    reviewing: 'Sie steht beim Entwicklerteam auf der Liste.',
    reviewing_again: 'Danke! Wir haben sie wieder geöffnet.',
    fixing: 'An einer Korrektur wird gearbeitet.',
    verified: 'Du hast die Korrektur bestätigt. Danke!',
    fixed_next: 'Sie kommt mit der nächsten Version.',
    fixed_merged: 'Wir sagen dir Bescheid, sobald sie in der App ist.',
    fixed_unconfirmed: 'Funktioniert es jetzt bei dir? Sag uns in jedem Fall Bescheid.',
    fixed_version: 'Aktualisiere auf v{version}. Funktioniert es jetzt bei dir?',
    fixed: 'Eine Korrektur ist jetzt in der App. Funktioniert es bei dir?',
    closed: 'Geschlossen.',
    waiting: 'Das Entwicklerteam hat eine Frage. Antworte unten.',
  },
  idea: {
    received: 'Danke für die Idee',
    reviewing: 'Wird überlegt',
    fixing: 'Wird gebaut',
    shipped: 'Veröffentlicht',
    shippedVersion: 'Veröffentlicht in v{version}',
  },
  closedReason: {
    duplicate: 'Dazu gibt es schon eine frühere Meldung. Dort halten wir dich auf dem Laufenden.',
    not_reproducible: 'Wir konnten es nicht nachstellen. Antworte, wenn es wieder passiert.',
    wont_fix: 'Wir haben entschieden, das nicht zu ändern.',
    working_as_intended: 'Das ist so vorgesehen.',
    expired_no_progress: 'Wir sind vorerst nicht dazu gekommen und haben die Meldung geschlossen. Antworte, wenn es noch passiert.',
    none: 'Geschlossen.',
  },
  others: {
    few: 'Du und ein paar andere haben das gemeldet',
    many: 'Viele haben das gemeldet',
  },
  timeline: {
    received: 'Du hast das gemeldet',
    reviewing: 'Das Entwicklerteam sieht es sich an',
    duplicate_linked: 'Dazu gibt es schon eine Meldung. Dort halten wir dich auf dem Laufenden',
    info_requested: 'Das Entwicklerteam fragt: {text}',
    reporter_comment: 'Du',
    fix_started: 'Eine Korrektur ist in Arbeit',
    merged: 'Korrektur übernommen. Wir sagen dir Bescheid, sobald sie in der App ist',
    fixed: 'Das Entwicklerteam hat eine Korrektur für deine Meldung gemacht. Funktioniert es jetzt bei dir?',
    fixed_live: 'Eine Korrektur ist jetzt in der App. Funktioniert es bei dir?',
    fixed_unproven: 'Eine Korrektur für deine Meldung wurde vor 7 Tagen übernommen. Tippe hier und sag uns, ob es bei dir funktioniert.',
    released: 'Veröffentlicht in v{version}. Aktualisiere, um sie zu bekommen',
    verified: 'Du hast bestätigt, dass es behoben ist',
    reopened: 'Wieder geöffnet',
  },
  categories: {
    bug: 'Fehler',
    slow: 'Langsam',
    visual: 'Sieht falsch aus',
    confusing: 'Unklar',
    idea: 'Idee',
  },
  ui: {
    yes: 'Ja',
    notYet: 'Noch nicht',
    empty: 'Noch nichts da. Deine Meldungen erscheinen hier, mit allen Neuigkeiten.',
    loadError: 'Neuigkeiten konnten nicht geladen werden',
    retry: 'Noch einmal versuchen',
    sending: 'Wird gesendet…',
    sent: 'Gesendet',
    sendFailed: 'Fehlgeschlagen',
    noReplies: 'Noch keine Antwort vom Entwicklerteam.',
    you: 'Du',
    developer: 'Entwicklerteam',
    addWords: 'Schreib noch ein paar Worte',
    developerReplied: 'Antwort vom Entwicklerteam: „{text}“',
    updates: '{n} Neuigkeiten zu deinen Meldungen',
    update: '1 Neuigkeit zu deiner Meldung',
    receipt: 'Gesendet. Wir sagen dir hier Bescheid, wenn es etwas Neues gibt.',
    signIn: 'Melde dich an, um deine Meldungen zu sehen.',
    sentSignIn: 'Gesendet. Melde dich an, um zu sehen, wie es weitergeht.',
    trackIt: 'Verfolgen',
    done: 'Fertig',
    emailOptIn: 'Neuigkeiten per E-Mail bekommen',
    emailPlaceholder: 'du@example.com',
    emailSubmit: 'Per E-Mail Bescheid geben',
    emailCheckInbox: 'Sieh in dein Postfach und tippe zur Bestätigung auf den Link.',
    emailInvalid: 'Das sieht nicht wie eine E-Mail-Adresse aus.',
    emailFailed: 'E-Mail-Neuigkeiten konnten nicht eingerichtet werden. Versuch es später noch einmal.',
    toastReplied: 'Das Entwicklerteam hat auf deine Meldung geantwortet',
    toastFixed: 'Für deinen Fehler gibt es eine Korrektur',
    view: 'Ansehen',
    seeFix: 'Korrektur ansehen',
  },
};

const FR: ReporterCopy = {
  status: {
    received: 'Reçu',
    reviewing: 'En cours d’examen',
    reviewing_again: 'De nouveau en cours d’examen',
    fixing: 'Correction en cours',
    verified: 'Corrigé, confirmé par vous',
    fixed_next: 'Correction dans la prochaine mise à jour',
    fixed_merged: 'Correction intégrée · nous vérifions qu’elle est en ligne',
    fixed_unconfirmed: 'Correction intégrée · pas encore vue en ligne',
    fixed_version: 'Correction dans la v{version}',
    fixed: 'Correction dans l’appli',
    closed: 'Fermé',
    waiting: 'En attente de votre réponse',
  },
  detail: {
    received: 'Nous l’avons bien reçu.',
    reviewing: 'Il est sur la liste de l’équipe.',
    reviewing_again: 'Merci, nous l’avons rouvert.',
    fixing: 'Une correction est en préparation.',
    verified: 'Vous avez confirmé la correction. Merci !',
    fixed_next: 'Elle arrive avec la prochaine version.',
    fixed_merged: 'Nous vous préviendrons dès qu’elle sera dans l’appli.',
    fixed_unconfirmed: 'Est-ce que ça marche maintenant ? Dites-le-nous dans tous les cas.',
    fixed_version: 'Passez à la v{version}. Est-ce que ça marche maintenant ?',
    fixed: 'Une correction est maintenant dans l’appli. Est-ce que ça marche chez vous ?',
    closed: 'Fermé.',
    waiting: 'L’équipe vous a posé une question. Répondez ci-dessous.',
  },
  idea: {
    received: 'Merci pour l’idée',
    reviewing: 'À l’étude',
    fixing: 'En préparation',
    shipped: 'Disponible',
    shippedVersion: 'Disponible dans la v{version}',
  },
  closedReason: {
    duplicate: 'C’est le même problème qu’un signalement précédent. Nous vous tiendrons au courant là-bas.',
    not_reproducible: 'Nous n’avons pas réussi à reproduire le problème. Répondez s’il revient.',
    wont_fix: 'Nous avons décidé de ne pas changer cela.',
    working_as_intended: 'C’est le fonctionnement prévu.',
    expired_no_progress: 'Nous n’avons pas pu nous en occuper pour l’instant et l’avons fermé. Répondez si le problème est toujours là.',
    none: 'Fermé.',
  },
  others: {
    few: 'Vous et quelques autres personnes l’avez signalé',
    many: 'Beaucoup de personnes l’ont signalé',
  },
  timeline: {
    received: 'Vous avez signalé ceci',
    reviewing: 'L’équipe l’examine',
    duplicate_linked: 'C’est le même problème qu’un signalement existant. Nous vous tiendrons au courant là-bas',
    info_requested: 'L’équipe demande : {text}',
    reporter_comment: 'Vous',
    fix_started: 'Une correction est en cours',
    merged: 'Correction intégrée. Nous vous préviendrons dès qu’elle sera dans l’appli',
    fixed: 'L’équipe a préparé une correction pour votre signalement. Est-ce que ça marche maintenant ?',
    fixed_live: 'Une correction est maintenant dans l’appli. Est-ce que ça marche chez vous ?',
    fixed_unproven: 'Une correction pour votre signalement a été intégrée il y a 7 jours. Touchez ici pour nous dire si ça marche chez vous.',
    released: 'Disponible dans la v{version}. Faites la mise à jour pour l’obtenir',
    verified: 'Vous avez confirmé que c’est corrigé',
    reopened: 'Rouvert',
  },
  categories: {
    bug: 'Bug',
    slow: 'Lent',
    visual: 'Mal affiché',
    confusing: 'Pas clair',
    idea: 'Idée',
  },
  ui: {
    yes: 'Oui',
    notYet: 'Pas encore',
    empty: 'Rien pour l’instant. Vos signalements apparaîtront ici, avec leurs nouvelles.',
    loadError: 'Impossible de charger les nouvelles',
    retry: 'Réessayer',
    sending: 'Envoi…',
    sent: 'Envoyé',
    sendFailed: 'Échec de l’envoi',
    noReplies: 'Pas encore de réponse de l’équipe.',
    you: 'Vous',
    developer: 'L’équipe',
    addWords: 'Ajoutez quelques mots',
    developerReplied: 'Réponse de l’équipe : « {text} »',
    updates: '{n} nouvelles sur vos signalements',
    update: '1 nouvelle sur votre signalement',
    receipt: 'Envoyé. Nous vous préviendrons ici dès qu’il y a du nouveau.',
    signIn: 'Connectez-vous pour voir vos signalements.',
    sentSignIn: 'Envoyé. Connectez-vous pour suivre son avancement.',
    trackIt: 'Suivre',
    done: 'Terminé',
    emailOptIn: 'Recevoir les nouvelles par e-mail',
    emailPlaceholder: 'vous@example.com',
    emailSubmit: 'M’écrire par e-mail',
    emailCheckInbox: 'Ouvrez votre boîte de réception et touchez le lien pour confirmer.',
    emailInvalid: 'Cela ne ressemble pas à une adresse e-mail.',
    emailFailed: 'Impossible d’activer les nouvelles par e-mail. Réessayez plus tard.',
    toastReplied: 'L’équipe a répondu à votre signalement',
    toastFixed: 'Une correction est prête pour votre bug',
    view: 'Voir',
    seeFix: 'Voir la correction',
  },
};

const KO: ReporterCopy = {
  status: {
    received: '접수됨',
    reviewing: '확인 중',
    reviewing_again: '다시 확인 중',
    fixing: '수정 중',
    verified: '해결 확인됨',
    fixed_next: '다음 업데이트에 수정 사항이 들어갑니다',
    fixed_merged: '수정 사항 반영 · 앱에 적용되었는지 확인 중',
    fixed_unconfirmed: '수정 사항 반영 · 앱에서 아직 확인되지 않음',
    fixed_version: 'v{version}에 수정 사항 포함',
    fixed: '앱에 수정 사항 적용',
    closed: '종료됨',
    waiting: '답변을 기다리고 있어요',
  },
  detail: {
    received: '제보를 잘 받았어요.',
    reviewing: '개발자의 확인 목록에 올라가 있어요.',
    reviewing_again: '감사합니다. 다시 살펴볼게요.',
    fixing: '고치는 중이에요.',
    verified: '확인해 주셔서 감사합니다!',
    fixed_next: '다음 버전에 들어가요.',
    fixed_merged: '앱에 들어가면 알려 드릴게요.',
    fixed_unconfirmed: '이제 잘 되나요? 어느 쪽이든 알려 주세요.',
    fixed_version: 'v{version}(으)로 업데이트해 주세요. 이제 잘 되나요?',
    fixed: '수정 사항이 앱에 들어갔어요. 이제 잘 되나요?',
    closed: '종료되었습니다.',
    waiting: '개발자가 질문을 남겼어요. 아래에서 답해 주세요.',
  },
  idea: {
    received: '아이디어 감사합니다',
    reviewing: '검토 중',
    fixing: '만드는 중',
    shipped: '출시됨',
    shippedVersion: 'v{version}에서 출시됨',
  },
  closedReason: {
    duplicate: '이전 제보와 같은 내용이에요. 새 소식은 그쪽에서 알려 드릴게요.',
    not_reproducible: '같은 문제를 재현하지 못했어요. 다시 생기면 답장해 주세요.',
    wont_fix: '이 부분은 바꾸지 않기로 했어요.',
    working_as_intended: '원래 이렇게 동작해요.',
    expired_no_progress: '지금은 살펴보지 못해 종료했어요. 아직도 생기면 답장해 주세요.',
    none: '종료되었습니다.',
  },
  others: {
    few: '나와 다른 몇 명이 제보했어요',
    many: '많은 사람이 제보했어요',
  },
  timeline: {
    received: '내가 제보했어요',
    reviewing: '개발자가 살펴보고 있어요',
    duplicate_linked: '이미 있는 제보와 같은 내용이에요. 새 소식은 그쪽에서 알려 드릴게요',
    info_requested: '개발자의 질문: {text}',
    reporter_comment: '나',
    fix_started: '고치는 중이에요',
    merged: '수정 사항을 반영했어요. 앱에 들어가면 알려 드릴게요',
    fixed: '개발자가 제보하신 문제의 수정 사항을 만들었어요. 이제 잘 되나요?',
    fixed_live: '수정 사항이 앱에 들어갔어요. 이제 잘 되나요?',
    fixed_unproven: '제보하신 문제의 수정 사항을 7일 전에 반영했어요. 눌러서 잘 되는지 알려 주세요.',
    released: 'v{version}에서 출시됨. 업데이트하면 받을 수 있어요',
    verified: '해결된 것을 확인해 주셨어요',
    reopened: '다시 열림',
  },
  categories: {
    bug: '오류',
    slow: '느림',
    visual: '화면이 이상함',
    confusing: '헷갈림',
    idea: '아이디어',
  },
  ui: {
    yes: '네',
    notYet: '아직이요',
    empty: '아직 없어요. 제보하면 여기에 새 소식과 함께 표시돼요.',
    loadError: '새 소식을 불러오지 못했어요',
    retry: '다시 시도',
    sending: '보내는 중…',
    sent: '보냈어요',
    sendFailed: '보내지 못했어요',
    noReplies: '아직 개발자의 답장이 없어요.',
    you: '나',
    developer: '개발자',
    addWords: '조금만 더 적어 주세요',
    developerReplied: '개발자의 답장: “{text}”',
    updates: '내 제보에 새 소식 {n}개',
    update: '내 제보에 새 소식 1개',
    receipt: '보냈어요. 새 소식이 있으면 여기에서 알려 드릴게요.',
    signIn: '내 제보를 보려면 로그인하세요.',
    sentSignIn: '보냈어요. 로그인하면 진행 상황을 볼 수 있어요.',
    trackIt: '진행 상황 보기',
    done: '완료',
    emailOptIn: '이메일로 새 소식 받기',
    emailPlaceholder: 'you@example.com',
    emailSubmit: '이메일로 받기',
    emailCheckInbox: '받은편지함에서 링크를 눌러 확인해 주세요.',
    emailInvalid: '이메일 주소 형식이 아니에요.',
    emailFailed: '이메일 알림을 설정하지 못했어요. 나중에 다시 시도해 주세요.',
    toastReplied: '개발자가 내 제보에 답장했어요',
    toastFixed: '제보하신 오류의 수정 사항이 준비됐어요',
    view: '보기',
    seeFix: '수정 내용 보기',
  },
};

const COPY: Record<ReporterLocale, ReporterCopy> = { en: EN, ja: JA, es: ES, th: TH, zh: ZH, de: DE, fr: FR, ko: KO };

/** Resolve a BCP-47 tag (`ja-JP`, `es-419`) to a supported locale; English otherwise. */
export function resolveReporterLocale(tag: string | null | undefined): ReporterLocale {
  const base = (tag ?? '').toLowerCase().split(/[-_]/)[0];
  return (REPORTER_LOCALES as readonly string[]).includes(base) ? (base as ReporterLocale) : 'en';
}

/** The full copy table for a locale (unknown tags fall back to English). */
export function reporterCopy(locale: string = 'en'): ReporterCopy {
  return COPY[resolveReporterLocale(locale)];
}

/** Replace `{name}` placeholders; a missing value leaves an empty string. */
export function fillReporterTemplate(
  template: string,
  params: Record<string, string | number | null | undefined> = {},
): string {
  return template.replace(/\{(\w+)\}/g, (_, key: string) => {
    const value = params[key];
    return value === null || value === undefined ? '' : String(value);
  });
}

/** Fields of a reporter-list row `reporterStatus` reads. All but `status` are optional. */
export interface ReporterStatusInput {
  status: string;
  /** True (or a timestamp) while the developer waits for the reporter. */
  awaiting_reporter?: boolean | null;
  awaiting_reporter_at?: string | null;
  fixed_in_version?: string | null;
  closed_reason?: string | null;
  /** Bucketed duplicate count; never a raw number. */
  group_bucket?: 'none' | 'few' | 'many' | null;
  /** `user_category`; "Feature request" / "idea" selects the idea labels. */
  user_category?: string | null;
  /**
   * Where a fixed report's fix is (ADR 0131 N4): 'checking' = merged, not seen
   * in the app yet; 'live' = seen in a production deploy; 'unproven' = merged 7+
   * days ago and never seen live. Absent (older servers, a fix not merged by
   * Mushi): the old "Fixed — coming in the next update".
   */
  fix_rollout?: 'live' | 'checking' | 'unproven' | null;
}

export interface ReporterStatusView {
  key: ReporterStatusKey;
  label: string;
  tone: ReporterTone;
  detail: string;
  /** Show the Yes / Not yet verification buttons. */
  canVerify: boolean;
  /** "You and a few others reported this", or null. */
  othersNote: string | null;
  /** `closed_reason = 'spam'`: hide the report from the reporter entirely. */
  hidden: boolean;
}

const OPEN_KEYS: ReadonlySet<ReporterStatusKey> = new Set([
  'received',
  'reviewing',
  'reviewing_again',
  'fixing',
]);

function isCanonical(status: string): status is ReporterCanonicalStatus {
  return (REPORTER_CANONICAL_STATUSES as readonly string[]).includes(status);
}

/** True when the row is a feature request rather than a bug. */
export function isReporterIdea(input: Pick<ReporterStatusInput, 'user_category'>): boolean {
  const cat = (input.user_category ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  // The web widget and the ingest path send 'feature'; older clients sent
  // 'Feature request'. The server's isFeatureRequest() accepts the same set.
  return cat === 'feature' || cat === 'feature_request' || cat === 'idea';
}

/**
 * The end-user view of a report. Overlays are checked before the base
 * status: "Waiting on you" wins for any open report, and the duplicate-group
 * note is added on top of whatever the base state is.
 */
export function reporterStatus(input: ReporterStatusInput, locale: string = 'en'): ReporterStatusView {
  const copy = reporterCopy(locale);
  const status = (input.status ?? '').trim();
  // No raw passthrough: anything the table does not know reads as Received.
  let key: ReporterStatusKey = isCanonical(status) ? BASE_STATE[status] : 'received';

  const version = input.fixed_in_version?.trim() || null;
  if ((status === 'fixed' || status === 'resolved') && version) key = 'fixed_version';
  // No release version: say where the merged fix is. A fix not in the app yet can not be confirmed.
  else if (status === 'fixed' || status === 'resolved') {
    if (input.fix_rollout === 'checking') key = 'fixed_merged';
    else if (input.fix_rollout === 'unproven') key = 'fixed_unconfirmed';
    else if (input.fix_rollout === 'live') key = 'fixed';
  }

  const awaiting = Boolean(input.awaiting_reporter) || Boolean(input.awaiting_reporter_at);
  if (awaiting && OPEN_KEYS.has(key)) key = 'waiting';

  const idea = isReporterIdea(input);
  let label = copy.status[key];
  let detail = copy.detail[key];
  if (idea) {
    if (key === 'received') label = copy.idea.received;
    else if (key === 'reviewing' || key === 'reviewing_again') label = copy.idea.reviewing;
    else if (key === 'fixing' || key === 'fixed_merged' || key === 'fixed_unconfirmed') label = copy.idea.fixing;
    else if (key === 'fixed_version') label = copy.idea.shippedVersion;
    else if (key === 'fixed_next' || key === 'fixed') label = copy.idea.shipped;
  }

  const reason = input.closed_reason ?? null;
  if (key === 'closed') {
    detail =
      reason && reason !== 'spam' && reason in copy.closedReason
        ? copy.closedReason[reason as keyof ReporterCopy['closedReason']]
        : copy.closedReason.none;
  }

  const bucket = input.group_bucket ?? 'none';
  const othersNote =
    OPEN_KEYS.has(key) || key === 'waiting'
      ? bucket === 'few'
        ? copy.others.few
        : bucket === 'many'
          ? copy.others.many
          : null
      : null;

  return {
    key,
    label: fillReporterTemplate(label, { version }),
    tone: TONE[key],
    detail: fillReporterTemplate(detail, { version }),
    canVerify: key === 'fixed_next' || key === 'fixed_version' || key === 'fixed' || key === 'fixed_unconfirmed',
    othersNote,
    hidden: key === 'closed' && reason === 'spam',
  };
}

/** Parameters a timeline template may interpolate. */
export interface ReporterTimelineParams {
  /** Verbatim developer text for `comment` and `info_requested`; the reporter's own for `reporter_comment`. */
  text?: string | null;
  version?: string | null;
  closed_reason?: string | null;
  /** For `fixed`: why its notice went ('live', 'unproven'); absent for a fix a person marked done. */
  fix_reason?: string | null;
}

/**
 * Render one timeline entry. Pipeline kinds always come from the template for
 * their kind; only the developer's own words (`comment`, `info_requested`) are
 * passed through, verbatim.
 */
export function reporterTimelineText(
  kind: ReporterTimelineKind,
  params: ReporterTimelineParams = {},
  locale: string = 'en',
): string {
  const copy = reporterCopy(locale);
  if (kind === 'comment') return params.text ?? '';
  if (kind === 'closed') {
    const reason = params.closed_reason ?? '';
    return reason && reason !== 'spam' && reason in copy.closedReason
      ? copy.closedReason[reason as keyof ReporterCopy['closedReason']]
      : copy.closedReason.none;
  }
  if (kind === 'reporter_comment') return params.text ?? copy.timeline.reporter_comment;
  if (kind === 'fixed' && params.fix_reason === 'live') return copy.timeline.fixed_live;
  if (kind === 'fixed' && params.fix_reason === 'unproven') return copy.timeline.fixed_unproven;
  return fillReporterTemplate(copy.timeline[kind], { text: params.text, version: params.version });
}

/** Reporter-facing label for a category chip. */
export function reporterCategoryLabel(category: ReporterCategory, locale: string = 'en'): string {
  return reporterCopy(locale).categories[category];
}

// ---------------------------------------------------------------------------
// Widget rules shared by web and React Native (Plan 018 §1.1, §2.3, §4.2)
// ---------------------------------------------------------------------------

/** A few words are enough; an attachment speaks for itself (§1.1). */
export const REPORTER_MIN_DESCRIPTION = 8;

/** Characters Send needs: `min` (default 8), or 0 with a screenshot / element attached. */
export function reporterRequiredLength(min: number | undefined, hasAttachment: boolean): number {
  if (hasAttachment) return 0;
  return typeof min === 'number' && Number.isFinite(min) && min >= 0 ? Math.floor(min) : REPORTER_MIN_DESCRIPTION;
}

/** Whether Send is enabled: some text or an attachment, and enough words. */
export function reporterCanSend(text: string, hasAttachment: boolean, min?: number): boolean {
  const trimmed = text.trim();
  if (!trimmed && !hasAttachment) return false;
  return trimmed.length >= reporterRequiredLength(min, hasAttachment);
}

/** Wire category for an optional chip: none → `other` (triage sets the type); Idea → a feature request. */
export function reporterChipToReport(
  chip: ReporterCategory | null,
): { category: 'bug' | 'slow' | 'visual' | 'confusing' | 'other'; userCategory?: string } {
  if (!chip) return { category: 'other' };
  if (chip === 'idea') return { category: 'other', userCategory: 'feature' };
  return { category: chip };
}

/** One entry of `GET /v1/reporter/reports/:id` → `timeline` (subset the widgets read). */
export interface ReporterTimelineEntry {
  kind: string;
  text: string;
  /** Developer- or project-written text: show `text` as is. */
  custom?: boolean;
  body?: string;
  version?: string;
  closed_reason?: string;
  /** For `fixed`: 'live' or 'unproven' (why its notice went); absent from older servers. */
  fix_reason?: string;
}

/** True for the people talking (developer / reporter), false for pipeline events. */
export function isReporterConversation(entry: Pick<ReporterTimelineEntry, 'kind'>): boolean {
  return entry.kind === 'comment' || entry.kind === 'reporter_comment' || entry.kind === 'info_requested';
}

/** Text for one timeline entry in the reporter's locale; custom wording is shown as is. */
export function reporterTimelineEntryText(entry: ReporterTimelineEntry, locale: string = 'en'): string {
  if (entry.custom || !(REPORTER_TIMELINE_KINDS as readonly string[]).includes(entry.kind)) return entry.text;
  return reporterTimelineText(
    entry.kind as ReporterTimelineKind,
    { text: entry.body ?? null, version: entry.version ?? null, closed_reason: entry.closed_reason ?? null, fix_reason: entry.fix_reason ?? null },
    locale,
  );
}

export const REPORTER_TOAST_INTERVAL_MS = 24 * 60 * 60 * 1000;

/** The next-visit toast: one per session and at most one a day, only with something unread (§4.2). */
export function reporterShouldShowToast(input: {
  enabled: boolean;
  unreadTotal: number;
  shownThisSession: boolean;
  lastShownAt: number | null;
  now: number;
}): boolean {
  if (!input.enabled || input.unreadTotal <= 0 || input.shownThisSession) return false;
  return input.lastShownAt === null || input.now - input.lastShownAt >= REPORTER_TOAST_INTERVAL_MS;
}

/**
 * What the update toast is about, or null for no toast. A person's answer (a
 * reply or a question) always gets its own, once: `answerSeenAt` is the `at`
 * of the newest answer already shown. Everything else waits for `allowed`
 * (`reporterShouldShowToast`), and an answer already shown is not news again.
 */
export function reporterToastNews<U extends { kind: string | null; at: string }>(
  updates: { unread_total: number; latest: U[] },
  answerSeenAt: string,
  allowed: boolean,
): { unread_total: number; latest: U[]; answerAt?: string } | null {
  const isAnswer = (u: U) => u.kind === 'comment' || u.kind === 'info_requested';
  const answers = updates.latest.filter(isAnswer);
  const fresh = answers.filter((u) => u.at > answerSeenAt);
  if (fresh.length) return { unread_total: fresh.length, latest: fresh, answerAt: fresh[0]!.at };
  const unread_total = updates.unread_total - answers.length;
  return allowed && unread_total > 0 ? { unread_total, latest: updates.latest.filter((u) => !isAnswer(u)) } : null;
}

/** "The developer replied…", "A fix for your bug is ready", or "3 updates on your reports". */
export function reporterToastMessage(
  updates: { unread_total: number; latest: Array<{ kind: string | null }> },
  locale: string = 'en',
): string {
  const ui = reporterCopy(locale).ui;
  const kind = updates.unread_total === 1 ? updates.latest[0]?.kind : null;
  if (kind === 'comment' || kind === 'info_requested') return ui.toastReplied;
  if (kind === 'fixed' || kind === 'released') return ui.toastFixed;
  return updates.unread_total === 1 ? ui.update : ui.updates.replace('{n}', String(updates.unread_total));
}

/** The one report all of a toast's news is about: View opens it. Null when there are several: View opens the list. */
export function reporterToastReportId(updates: { latest: Array<{ report_id: string }> }): string | null {
  const ids = new Set(updates.latest.map((u) => u.report_id));
  return ids.size === 1 ? [...ids][0]! : null;
}

/** The order of "Your reports": unread first, then newest activity. */
export function orderReporterReports<R extends { created_at: string; last_event_at?: string | null; unread_count?: number }>(reports: R[]): R[] {
  const at = (r: R) => Date.parse(r.last_event_at ?? r.created_at) || 0;
  return [...reports].sort((a, b) => Number((b.unread_count ?? 0) > 0) - Number((a.unread_count ?? 0) > 0) || at(b) - at(a));
}

/** A plain GitHub pull request page, the only link My reports shows for a fix. */
const FIX_URL_RE = /^https:\/\/github\.com\/[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100}\/pull\/\d{1,9}$/;
const FIX_LINK_STATUSES: ReadonlySet<string> = new Set(['fixed', 'resolved']);

/**
 * The "See the fix" link for a fixed report (plan A2, §I.5), or null. The
 * server sends `fix_url` only for a fixed report and only as a GitHub PR page;
 * this checks both again so a widget never links anywhere else.
 */
export function reporterFixLink(input: { status: string; fix_url?: string | null }): string | null {
  const url = input.fix_url;
  if (!url || !FIX_LINK_STATUSES.has(input.status)) return null;
  return FIX_URL_RE.test(url) ? url : null;
}

/** A typo screen for the email opt-in box; the server validates the address. */
export function isPlausibleReporterEmail(raw: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(raw.trim());
}
