/**
 * Japanese copy for the landing page (/ja), owner 2026-12-08: "add Japanese to
 * the landing page — translate naturally". The same components render both
 * pages; each one picks its copy with `landingCopy(lang)` (or the `*_JA`
 * constants below), so there is one layout and two sets of words.
 *
 * Written for a Japanese indie builder (個人開発者): です・ます, short, product
 * names in English. The console and the diagnoses are English only, so the
 * copy never promises a Japanese diagnosis. Widget terms follow
 * packages/web/src/i18n/ja.ts (報告ボタン, 不具合) and the reporter copy in
 * packages/core/src/reporter-ui.ts (修正済み).
 *
 * Every `*_JA` constant is typed as `Localized<typeof EN>`: the same shape,
 * strings free to differ, ids and kinds kept identical (analytics ids and
 * literal unions stay the same on both pages). Funnel `src` values differ
 * (`ja-landing-*`) so the two pages can be told apart.
 */
import { ADMIN_DEMO_BASE } from '../data/admin-screenshots'
import {
  LANDING_BEFORE_AFTER,
  LANDING_CHECK,
  LANDING_COMMUNITY,
  LANDING_FAQ,
  LANDING_FEATURE_MOCKS,
  LANDING_FAQ_GROUPS,
  LANDING_FIX_PROMPT,
  LANDING_HERO,
  LANDING_HERO_START,
  LANDING_HOW_IT_WORKS,
  LANDING_HOW_STEPS,
  LANDING_INSTALL,
  LANDING_INSTALL_LEAD,
  LANDING_INSTALL_LOVABLE,
  LANDING_OPERATOR,
  LANDING_PLUG_IN,
  LANDING_PRICING_STRIP,
  LANDING_PROMISE,
  LANDING_REAL_DIAGNOSIS,
  LANDING_SAMPLE_LINK,
  LANDING_SETUP_PROMPT,
  LANDING_TRUST_HEADLINE,
  LANDING_TRUST_LINKS,
  type LandingFaqItem,
} from './landing-copy'

export type LandingLang = 'en' | 'ja'

/** Keys whose values are ids or literal unions: identical on both pages. */
type Kept = 'id' | 'group' | 'glyph' | 'kind' | 'tierIds' | 'level'

/** The shape of an English copy constant, with its words free to change. */
type Localized<T> = T extends string
  ? string
  : T extends readonly unknown[]
    ? { readonly [I in keyof T]: Localized<T[I]> }
    : T extends object
      ? { readonly [K in keyof T]: K extends Kept ? T[K] : Localized<T[K]> }
      : T

export const LANDING_HERO_JA: Localized<typeof LANDING_HERO> = {
  eyebrow: 'オープンソース',
  lead: 'アプリにボタンを置くだけ。ユーザーがバグを報告すると、Mushi Mushi がスクリーンショットとコンソール、通信ログを読んでコードの中から原因を見つけ、Cursor・Claude Code・Lovable・Bolt でそのまま使える修正プロンプトを書きます。',
  facts: [
    'アプリ 3 本まで無料（診断は月 300 件、カード登録なし）',
    'セットアップは 5 分ほど',
    'Lovable や Bolt ならコードを書かずに使えます',
  ],
}

const LANDING_SAMPLE_LINK_JA: Localized<typeof LANDING_SAMPLE_LINK> = {
  id: LANDING_SAMPLE_LINK.id,
  label: '診断のサンプルを見る（英語）',
  href: LANDING_SAMPLE_LINK.href,
}

const LANDING_CHECK_JA: Localized<typeof LANDING_CHECK> = {
  id: LANDING_CHECK.id,
  src: 'ja-landing-hero',
  heading: '公開中のアプリを無料でチェック',
  inputLabel: '公開中のアプリのアドレス',
  placeholder: 'your-app.com',
  button: 'チェックする',
  note: '登録もインストールも不要です。30 秒ほどで終わります。',
  emptyError: 'アプリのアドレスを入力してください（例：your-app.com）。',
}

const LANDING_INSTALL_LEAD_JA: Localized<typeof LANDING_INSTALL_LEAD> = 'アプリに報告ボタンを追加する'

const LANDING_HERO_START_JA: Localized<typeof LANDING_HERO_START> = {
  console: { id: LANDING_HERO_START.console.id, label: '無料で登録', href: `${ADMIN_DEMO_BASE}/signup?src=ja-landing-hero` },
  cursor: { id: LANDING_HERO_START.cursor.id, label: 'Cursor に追加' },
  npx: { id: LANDING_HERO_START.npx.id, label: 'アプリに報告ボタンを追加', cmd: LANDING_HERO_START.npx.cmd },
  more: { id: LANDING_HERO_START.more.id, label: 'ほかのエディタ', href: LANDING_HERO_START.more.href },
}

/** Pasted into an AI editor: Japanese works there, and the commands stay as they are. */
const LANDING_SETUP_PROMPT_JA: Localized<typeof LANDING_SETUP_PROMPT> =
  'このアプリに Mushi Mushi を追加してください。プロジェクトのフォルダで `npx mushi-mushi --yes` を実行し、私がブラウザでサインインを終えるまで待ってください。そのあと `npx mushi-mushi test` を実行し、Mushi Mushi のツールで、そのテスト報告と診断を見せてください。'

const LANDING_FIX_PROMPT_JA: Localized<typeof LANDING_FIX_PROMPT> = 'Mushi Mushi に届いた最新の報告を取得して、修正してください。'

const LANDING_INSTALL_JA: Localized<typeof LANDING_INSTALL> = {
  label: '使っているツール',
  tabs: [
    { id: 'lovable', label: 'Lovable・Bolt', connect: '無料で登録して、セットアップ画面の Script tag タブからスクリプトタグをコピーします。' },
    { id: 'claude-code', label: 'Claude Code', connect: 'ターミナルで実行すると、Claude Code に Mushi Mushi が追加されます。' },
    { id: 'cursor', label: 'Cursor', connect: 'クリックして Cursor に Mushi Mushi を追加し、チャットを開きます。' },
    { id: 'other', label: 'ほかのエディタ', connect: 'VS Code、Windsurf、Zed、Claude Desktop などから選べます。' },
  ],
  steps: {
    connect: 'エディタをつなぐ',
    setup: 'このプロンプトを貼る',
    fix: '実際のバグを直す',
  },
  setupCheck: 'アプリに報告ボタンが付き、最初のテスト報告とその診断が届きます。',
  fixLead: 'バグが報告されたら、AI にこう頼みます：',
  fixCheck: '原因、変更するファイル、確かめ方がわかります。変更は公開前に自分で確認します。',
  cursorAlt: 'Cursor に Mushi Mushi を追加',
  otherLabel: 'エディタを選ぶ',
  otherHref: LANDING_INSTALL.otherHref,
  noEditor: 'AI エディタを使っていない場合は、自分で実行します：',
}

const LANDING_INSTALL_LOVABLE_JA: Localized<typeof LANDING_INSTALL_LOVABLE> = {
  steps: {
    connect: 'スクリプトタグを用意する',
    setup: 'Lovable・Bolt に貼る',
    fix: '壊れた理由を読む',
  },
  setupLead: 'これは例です。登録すると、自分用の 1 行が用意されています。',
  copyLabel: '例をコピー',
  // Same script tag; only the instruction above it is in Japanese.
  prompt: LANDING_INSTALL_LOVABLE.prompt.replace(
    /^[^\n]*\n/,
    'index.html の <head> の中に、次のスクリプトタグを書かれているとおりに追加してください。ほかは何も変更しないでください：\n',
  ),
  setupCheck: '公開したアプリに報告ボタンが付きます。押して、自分宛てに最初の報告を送ってみてください。',
  fixLead: '届いた報告にはそれぞれ、Mushi Mushi の管理画面で診断と修正プロンプトが付きます（英語）。プロンプトを Lovable や Bolt にコピーしてください。',
  connector: { label: 'Mushi Mushi コネクタを使えば、Lovable の中で報告を読むこともできます →', href: LANDING_INSTALL_LOVABLE.connector.href },
  guide: { label: 'くわしい手順（英語）→', href: LANDING_INSTALL_LOVABLE.guide.href },
}

const LANDING_FAQ_GROUPS_JA: Localized<typeof LANDING_FAQ_GROUPS> = [
  { id: 'no-code', label: 'コードを書かない方' },
  { id: 'developers', label: '開発者の方' },
]

export const LANDING_FAQ_HEADING = { en: 'Frequently asked questions', ja: 'よくある質問' } as const

/** Same questions, same order and groups as LANDING_FAQ (a test holds them equal in count). */
const LANDING_FAQ_JA: readonly LandingFaqItem[] = [
  {
    group: 'no-code',
    q: 'コードが書けなくても使えますか？',
    a: 'はい。Lovable や Bolt で作っているなら、プロンプトを 1 つ貼るだけで追加でき、ターミナルは使いません。バグが届いたら短い説明（英語）を読み、修正の指示を Lovable や Bolt に貼り戻します。公開する前に、変更内容を確認してください。',
  },
  {
    group: 'no-code',
    q: 'セットアップにはどのくらいかかりますか？',
    a: '5 分ほどです。Lovable や Bolt なら、登録してスクリプトタグをコピーし、追加を頼むだけです。Cursor や Claude Code なら、コマンド 1 つかクリック 1 回です。テスト報告の診断は 10 秒ほどで届きます。',
  },
  {
    group: 'no-code',
    q: 'Mushi Mushi とは、ひとことで言うと何ですか？',
    a: 'バグ報告の受付箱と、報告されたバグを 1 件ずつ説明してくれる AI です。アプリを使う人は、困ったことを 1 タップで報告できます。Mushi Mushi は報告ごとに「何が起きたか」と「どう直すか」を短くまとめ、Lovable や Bolt に貼れる指示、またはコードエディタの AI がそのまま読める形で渡します。登録なしで、公開中のサイトを 1 回無料でチェックすることもできます（エラーになるページ、リンク切れや表示されない画像、「Lovable App」のままのタイトルなど）。名前の由来は「虫（バグ）」です。',
  },
  {
    group: 'no-code',
    q: 'Lovable や Bolt で作っていて、ターミナルがありません。使えますか？',
    a: 'はい。無料で登録し、セットアップ画面に表示されるスクリプトタグ（プロジェクト ID とキーは入力済み）をコピーして、index.html の <head> に追加するよう Lovable や Bolt に頼みます。公開したアプリに報告ボタンが付き、報告ごとに診断と、Lovable や Bolt に貼り戻せる修正プロンプトが届きます。',
  },
  {
    group: 'no-code',
    q: 'ユーザーから何を集めますか？',
    a: '報告が送られたときに集めるのは、入力された文章、添付された場合は画面のスクリーンショット（送る前に本人が確認・削除でき、パスワード欄とカード番号欄は黒塗りになります）、ページのアドレス、ブラウザと画面サイズ、アプリの直近のエラーメッセージです。ページの訪問数もランダムな ID で数えますが、トラッキングを拒否しているブラウザは数えません。アプリが渡さない限り、名前やメールアドレスは集めません。無料プランでは、報告は 30 日後に削除されます。',
    more: { label: '集める項目の一覧と、プライバシーポリシーに使える一文（英語）→', href: '/quickstart/lovable-bolt#what-it-collects-from-your-users' },
  },
  {
    group: 'no-code',
    q: '外したいときは？',
    a: 'Lovable や Bolt に「index.html から Mushi Mushi のスクリプトタグを削除して」と頼み、公開し直します。報告ボタンが消え、それ以降は何も送られません。集めたデータも消すには、Mushi Mushi の管理画面の Manage apps でプロジェクトを削除します。',
    more: { label: '外し方の手順（英語）→', href: '/quickstart/lovable-bolt#how-to-remove-it' },
  },
  {
    group: 'no-code',
    q: '自分の AI キーは必要ですか？',
    a: 'いいえ。診断は Mushi Mushi の AI が書きます。無料プランは、アプリ 3 本・月 300 件の診断まで、カード登録なしで使えます。修正はエディタの AI（Cursor、Claude Code、Lovable）が、Mushi Mushi の渡すプロンプトをもとに行います。',
  },
  {
    group: 'no-code',
    q: '誰が作っていますか？今すぐ使えますか？',
    a: '日本の開発者がひとりで作っています（Kensaurus 合同会社）。自分の公開中のアプリやサイトでも、実際に使っています。ホスト版は稼働中で、ライブラリは npm、ソースコードは GitHub で公開しています。iOS・Android・Flutter のネイティブライブラリは、まだプレビュー版です。',
  },
  {
    group: 'developers',
    q: 'Sentry の代わりになりますか？',
    a: '代わりにも、併用にもなります。Sentry は「コードが投げたエラー」を中心に作られていて、ユーザーフィードバックのウィジェットやリプレイも備えています。Mushi Mushi は「ユーザーが報告したこと」から始まり、Sentry のエラーも取り込んで、1 件ずつ平易な英語で説明し、エージェントが着手できる修正プロンプトを渡します。Sentry があってもなくても、ひとつのキューで扱えます。',
  },
  {
    group: 'developers',
    q: 'Sentry は必要ですか？',
    a: 'いいえ。Mushi Mushi だけで動きます。すでに Sentry（コードがクラッシュしたときのエラーを記録する定番サービス）を使っているなら、そのアラートを Mushi Mushi に向けられます。エラーはユーザーの報告と同じ一覧に入り、重複はまとめられ、1 件ずつ説明が付きます。修正がマージされると、Sentry 側でも解決済みになります。',
  },
  {
    group: 'developers',
    q: 'npx mushi-mushi は何をしますか？',
    a: '手元でセットアップウィザードを動かします。アプリのフレームワーク（React、Next.js、Vue、Nuxt、Svelte、Angular、React Native、Expo、Capacitor、Node）を見分けて対応する Mushi Mushi のライブラリをインストールし、設定を env ファイルに保存します（そのファイルが .gitignore に入っていなければ警告します）。コードにセットアップ用のスニペットを足す前には確認を取ります。コミットやプッシュはせず、Git の履歴にも触れません。ソースコードは GitHub で公開しています。',
  },
  {
    group: 'developers',
    q: 'Cursor や Claude Code が書いたアプリは、どうデバッグしますか？',
    a: 'このページ上部のインストール欄から、エディタを Mushi Mushi につなぎます。Claude Code はコマンド 1 つ、Cursor はクリック 1 回です。つなぐ仕組みは MCP（AI エディタが外部ツールとつながるための標準）です。以後、バグ報告は AI アシスタントが読める診断として届き、修正プロンプトもそろっているので、エディタを離れずに直せます。',
  },
  {
    group: 'developers',
    q: 'オープンソースですか？セルフホストできますか？',
    a: 'はい。アプリに入れるライブラリ（SDK）は MIT ライセンス、サーバーは AGPLv3 です。コマンド 1 つで、全体を自分のサーバーで動かせます。ホスト版の無料プラン（アプリ 3 本、月 300 件の診断、カード登録なし）も使えます。',
  },
  {
    group: 'developers',
    q: 'AI エージェントに修正を書かせられますか？',
    a: 'はい、希望すれば。GitHub のリポジトリをつないで自動修正をオンにすると、診断の済んだバグについてエージェントがプルリクエストを作ります。内蔵の修正エージェントは、自分のキーなしで使えます。Cursor のエージェントを使うなら、Cursor のキーを追加するか、mushi work で自分のパソコン上で動かします。自分の Anthropic キーがあれば、別の AI がそのプルリクエストを元の報告と照らし合わせて「マージしてよい」「先に直す」「マージしない」を判断するので、症状を隠すだけの修正を見逃しません。自分でマージするか、自動マージをオンにしない限り、何もマージされません。',
  },
  {
    group: 'developers',
    q: '対応しているフレームワークは？',
    a: 'Web は React、Vue、Svelte、Angular、それ以外のサイトはブラウザ用のウィジェットで。モバイルは React Native と Capacitor、サーバーは Node です。どれもひとつのウィザードでインストールできます。iOS・Android・Flutter のネイティブ SDK はプレビュー版で、GitHub のリポジトリからインストールします。',
  },
]

const LANDING_HOW_STEPS_JA: Localized<typeof LANDING_HOW_STEPS> = [
  {
    step: 'ステップ 1',
    name: 'ボタンを追加する',
    glyph: 'install',
    you: 'Mushi Mushi から 1 行をコピーして、Lovable や Bolt に追加を頼みます。Cursor や Claude Code ならコマンド 1 つ。5 分ほどです。',
    role: 'アプリの情報を入れた状態で、その 1 行を用意します。',
  },
  {
    step: 'ステップ 2',
    name: 'ユーザーが問題を報告する',
    glyph: 'report',
    you: '特にありません。',
    role: 'ユーザーがボタンを押して、ひとこと書きます。Mushi Mushi が画面のスクリーンショット、開いていたページ、直前の操作を添えます。',
  },
  {
    step: 'ステップ 3',
    name: '何が起きたかを読む',
    glyph: 'diagnose',
    you: '報告を開きます。短い説明です（英語）。',
    role: 'ありそうな原因を突き止め、深刻度と確からしさを示し、同じバグの報告をひとつにまとめます。',
  },
  {
    step: 'ステップ 4',
    name: 'AI に直してもらう',
    glyph: 'ship',
    you: '修正の指示を Lovable、Bolt、Cursor、Claude Code に貼ります。変更を確認してから公開します。',
    role: 'AI ビルダー向けに修正の指示を書きます。修正済みにすると、報告したユーザーに知らせることもできます。',
  },
]

const LANDING_HOW_IT_WORKS_JA: Localized<typeof LANDING_HOW_IT_WORKS> = {
  heading: '使い方の流れ',
  youLabel: 'やること：',
  mushiLabel: 'Mushi Mushi：',
  stayInCharge: '最後に決めるのは自分です。承認するまで、アプリには何も変更が入りません。',
  sampleLead: 'ひとつのバグを例に、報告の文面から集まった情報、原因、修正プロンプトまでを通して見られます。',
}

/** "$29 / mo" → "月額 29 ドル", "$0" → "無料". Anything else is shown as it is. */
export function jaTierPrice(monthly: string): string {
  if (monthly === '$0') return '無料'
  const m = /^\$([\d,.]+) \/ mo$/.exec(monthly)
  return m ? `月額 ${m[1]} ドル` : monthly
}

const LANDING_PRICING_STRIP_JA: Localized<typeof LANDING_PRICING_STRIP> = {
  heading: '料金',
  lead: 'プランは、Mushi Mushi に見てもらうアプリの数で決まります。どのプランにも診断（Mushi Mushi が説明するバグ 1 件）が含まれ、エラーのたびに課金されることはありません。重複やノイズは無料で取り除かれ、有料プランには自分で決める利用上限があります。',
  tierIds: LANDING_PRICING_STRIP.tierIds,
  startHere: 'まずはここから',
  diagnosesLabel: '月の診断件数',
  appsLabel: 'アプリ数',
  perMonth: '／月',
  priceNote: '料金は米ドル建てで、該当する地域では税金が別途かかります。',
  cta: '料金の詳細と見積もり（英語）→',
  href: LANDING_PRICING_STRIP.href,
  ctaId: LANDING_PRICING_STRIP.ctaId,
}

const LANDING_TRUST_HEADLINE_JA: Localized<typeof LANDING_TRUST_HEADLINE> =
  'オープンソース（SDK は MIT ライセンス）・自分のサーバーでも動かせます・追加の AI キーは不要'

const LANDING_TRUST_LINKS_JA: Localized<typeof LANDING_TRUST_LINKS> = [
  { label: 'ライセンス', text: 'SDK は MIT・サーバーは AGPL', href: LANDING_TRUST_LINKS[0].href },
  { label: 'セルフホスト', text: 'コマンド 1 つで構築', href: LANDING_TRUST_LINKS[1].href },
  { label: 'ソース', text: 'kensaurus/mushi-mushi', href: LANDING_TRUST_LINKS[2].href },
  { label: '実績', text: '自分の公開中アプリで稼働・数字も公開', href: LANDING_TRUST_LINKS[3].href },
  { label: 'セキュリティ', text: '各アカウントは自分のデータだけを見られます', href: LANDING_TRUST_LINKS[4].href },
]

const LANDING_OPERATOR_JA: Localized<typeof LANDING_OPERATOR> = {
  question: '自分のアプリで試してみる',
  soloCta: '無料で始める →',
  soloHref: `${ADMIN_DEMO_BASE}/signup?src=ja-landing-closing`,
  soloCtaId: LANDING_OPERATOR.soloCtaId,
}

const LANDING_COMMUNITY_JA: Localized<typeof LANDING_COMMUNITY> = {
  lead: 'AI がほとんど書いたアプリを公開して、ユーザーからバグの連絡を受けていますか？その連絡を今どう扱っているか、ぜひ教えてください。',
  label: 'GitHub Discussions →',
  href: LANDING_COMMUNITY.href,
}

/** Small strings inside the landing components that have no constant of their own. */
export const LANDING_UI = {
  en: {
    factsLabel: 'What it takes',
    checkBusy: 'Starting…',
    installLabel: 'Install Mushi Mushi',
    youllSee: 'You’ll see:',
    copy: 'Copy',
    copied: 'Copied',
    copiedAria: 'Copied to clipboard',
    copyPromptAria: 'Copy this prompt',
    copyCmdAria: (cmd: string) => `Copy: ${cmd}`,
    playAria: (min: number) => `Watch a real bug get fixed, a ${min} minute video`,
    playShort: 'Watch',
    playLong: ' a real bug get fixed',
    minutes: (min: number) => `${min} min`,
    trustAria: 'Open source trust',
  },
  ja: {
    factsLabel: '必要なもの',
    checkBusy: '開始しています…',
    installLabel: 'Mushi Mushi を導入する',
    youllSee: 'うまくいけば：',
    copy: 'コピー',
    copied: 'コピーしました',
    copiedAria: 'クリップボードにコピーしました',
    copyPromptAria: 'このプロンプトをコピー',
    copyCmdAria: (cmd: string) => `コピー：${cmd}`,
    playAria: (min: number) => `実際のバグが直るまでの動画（約 ${min} 分）`,
    playShort: '再生',
    playLong: '：実際のバグが直るまで',
    minutes: (min: number) => `${min} 分`,
    trustAria: 'オープンソースとしての信頼性',
  },
} as const

/** "Who it's for": same three groups as LandingAudience, same anchors on /who-its-for. */
export const LANDING_AUDIENCE_JA = {
  heading: 'こんな方に',
  more: 'できること（英語）→',
  situationsLead: 'こんな状況なら：',
  groups: {
    'you-build-apps-with-ai-mostly-on-your-own': {
      who: 'AI を使って、ほぼひとりでアプリを作っている',
      pain: '「動かない」と言われても、そのコードは自分で書いたものではない。',
    },
    'youre-a-developer-and-you-own-your-code': {
      who: 'コードを自分で管理している開発者',
      pain: '朝がバグの仕分けで消え、エージェントの PR も念入りに読む必要がある。',
    },
    'you-run-a-team-or-a-company': {
      who: 'チームや会社を運営している',
      pain: 'バグ報告が Slack、サポート、レビュー、Sentry に散らばっている。',
    },
  },
  situations: {
    '/use-cases/no-code-founder': 'Lovable や Bolt で作った',
    '/use-cases/agency-client-apps': 'クライアント向けのアプリ',
    '/use-cases/mobile-app': 'スマホアプリ',
  },
} as const

/** "More than bug reports": the three FeatureTour cards on the landing, in Japanese. */
export const LANDING_FEATURES_JA = {
  heading: 'バグ報告だけではありません',
  lead: 'バグに当たった人の多くは、何も言わずに去っていきます。ここにあるチェックは、誰かが報告する前にバグを探します。必要になったらオンにしてください。それぞれ、必要なものを書いています。',
  more: 'ほかにできることと、それぞれに必要なもの（英語）→',
  items: {
    vulnerabilities: {
      name: '既知のセキュリティホール',
      pain: 'AI が何百ものパッケージを追加しました。どれに既知の脆弱性があるのか、見分けがつきません。',
    },
    'site-watch': {
      name: '公開サイトの見張り',
      pain: '夜中にサイトが壊れても、気づくのは何日も後、ユーザーからの連絡で。',
    },
    'first-user-test': {
      name: '初めて使う人のテスト',
      pain: '自分のアプリを、初めて見る人の目で使うことはできません。どのボタンがどこにあるか、もう知っているからです。',
    },
  } as Record<string, { name: string; pain: string }>,
  needLabels: {
    connect: 'お使いのアカウントをつなぐ',
    'paid-key': '他サービスの有料キーが必要',
    computer: '起動したままの自分のパソコンが必要',
    'paid-key-or-computer': '有料キー、または自分のパソコンが必要',
    'sdk-or-paid-key': 'アプリへの SDK 追加、または有料キーが必要',
  },
} as const

/** @internal Exported for tests. "Built on one promise" (ADR 0131), in Japanese. Widget terms from packages/web/src/i18n/ja.ts. */
export const LANDING_PROMISE_JA: Localized<typeof LANDING_PROMISE> = {
  heading: 'ひとつの約束から作っています',
  promise: 'ユーザーが「やろうとしていたこと」を途中で止めさせない。止まってしまったときは、何が起きたかを見せて、元に戻せるようにする。',
  why: 'だから診断は、ユーザーがやろうとしていたことから始まります。そして「修正済み」と伝えるのは、修正が本当にアプリに届いてからです。',
  loopLabel: 'この約束が守る流れ',
  loop: [
    { step: '使っている', line: 'やりたいことを進めている。' },
    { step: 'つまずく', line: '何かに止められる。' },
    { step: '見える', line: '何が起きたかがわかる。' },
    { step: '立て直す', line: 'やり直す、取り消す、案内に従う、または修正。そしてまた流れに戻る。' },
  ],
  loopBack: 'また流れに戻る',
  promisesLabel: 'この段階で守る約束',
  promises: [
    { id: 'N1', name: '意図から考える', line: 'その人が何をしようとしていたかから始める。' },
    { id: 'N2', name: '時間の流れを切らない', line: '押せばすぐ反応し、遅いときは進み具合を見せる。入力したものは消さない。' },
    { id: 'N3', name: '道具は目立たず、壊れたら主導権を返す', line: 'エラーは必ず、何が起きたかと次にやることを伝える。' },
    { id: 'N4', name: '表示は互いに、そして現実と一致させる', line: '「修正済み」は、本当にアプリに届いてから。' },
    { id: 'N5', name: '体と習慣を大切にする', line: '押しやすく、読みやすく。慣れたボタンの位置を黙って動かさない。' },
    { id: 'N6', name: '誰がやったことも、見えて取り消せる', line: 'AI による変更は、どれも見えて、説明できて、元に戻せる。' },
    { id: 'N7', name: '感じたことと記録を結びつける', line: '報告した人の言葉を、ログやコードと並べて見る。' },
  ],
  readPromise: '体験の約束（英語）→',
  readBroke: '体験の壊れ方（英語）→',
}

/** @internal Exported for tests. One bug report, with and without Mushi Mushi, on one clock. */
export const LANDING_BEFORE_AFTER_JA: Localized<typeof LANDING_BEFORE_AFTER> = {
  caption: 'ひとつのバグ報告を、同じ時間の流れで比べると。',
  axisLabel: '報告からの経過時間',
  axis: {
    report: '報告',
    seconds: '数秒',
    minutes: '数分',
    hours: '数時間',
    days: '数日',
    week: '1 週間',
  },
  without: {
    title: 'Mushi Mushi がない場合',
    outcome: '何日もたち、ユーザーは去っていく。',
    steps: {
      broken: '「動かない」',
      whichPage: '「どのページ？」',
      daysLost: '何日も過ぎる',
      guess: '当てずっぽうで直す',
      leave: 'ユーザーが去る',
    },
  },
  with: {
    title: 'Mushi Mushi がある場合',
    outcome: '直って、本人にも伝わる。',
    steps: {
      tap: 'ボタンを押す',
      evidence: 'スクリーンショットとログが一緒に届く',
      cause: '原因：',
      fix: 'AI が直す',
      tell: '直ったと本人に伝える',
    },
  },
}

/** @internal Exported for tests. What it takes, as a flow: in, the one list, out. */
export const LANDING_PLUG_IN_JA: Localized<typeof LANDING_PLUG_IN> = {
  label: 'バグがどこから届き、修正がどこへ行くか',
  inHeading: 'バグが届くところ',
  outHeading: '修正が向かうところ',
  optional: '任意',
  inputs: [
    { id: 'users', label: 'ユーザー', detail: '報告ボタンを 1 回押すだけ' },
    { id: 'sentry', label: 'Sentry', detail: 'Sentry が記録しているエラー' },
    { id: 'slack', label: 'Slack', detail: 'Slack から送ったバグ' },
  ],
  core: { name: 'Mushi Mushi', line: 'ひとつの一覧に、バグごとの原因つきで' },
  outputs: [
    { id: 'editor', label: 'AI エディタ', detail: 'Cursor、Claude Code、Lovable、Bolt' },
    { id: 'pr', label: 'GitHub のドラフトのプルリクエスト', detail: '取り込む前に中身を読めます' },
    { id: 'released', label: 'リリースして、ユーザーに知らせる', detail: '「修正済み」は公開されてから' },
  ],
}

/** @internal Exported for tests. The small product pictures on the three extra checks, in Japanese. */
export const LANDING_FEATURE_MOCKS_JA: Localized<typeof LANDING_FEATURE_MOCKS> = {
  example: '例',
  vulnerabilities: {
    aria: '例：lodash 4.17.15 には深刻度「高」の既知の脆弱性がある',
    cols: { pkg: 'パッケージ', version: 'バージョン', severity: '深刻度' },
    rows: [
      { pkg: 'lodash', version: '4.17.15', severity: '高', level: 'high' },
    ],
  },
  'site-watch': {
    aria: '例：直近 24 時間、サイトは動いていたが、夜中の 03:12 に一度だけ止まった',
    range: '直近 24 時間',
    incident: '03:12 に停止',
    ticks: ['12:00', '18:00', '00:00', '06:00', '12:00'],
  },
  'first-user-test': {
    aria: '例：テストユーザーがショップの画面をあちこち押して「購入ボタンはどこ？」と書いている',
    screen: 'ショップ',
    note: '「購入ボタンはどこ？」',
  },
}

/** The "bug-to-fix" walkthrough's chapters, in Japanese (the video's own captions stay English). */
export const WALKTHROUGH_BUG_TO_FIX_JA = {
  summary: 'Mushi Mushi 自身の管理画面で起きた実際のバグです。平易な説明（英語）、エディタ向けの修正プロンプト、そしてそれを直したプルリクエストまで。',
  chapters: [
    { title: 'すべてのバグがひとつの一覧に', detail: 'ユーザーの報告、Sentry のエラー、Mushi Mushi 自身のチェックが、深刻な順に並びます。' },
    { title: 'バグを検索して開く', detail: '「Fix first」の一番上から始めることもできます。' },
    { title: 'バグの説明を読む', detail: 'Mushi Mushi が報告を誰にでもわかる形に書き直し、深刻度を判定します。' },
    { title: '壊れた理由と直し方を見る', detail: '診断が原因、直し方、再現の手順を示します。ここまでに、リポジトリのファイルを 5 つ読んでいます。' },
    { title: '修正を AI エディタに渡す', detail: 'プロンプトを Claude Code、Cursor、Windsurf、Lovable にコピーするか、エディタに MCP で取りに行かせます。' },
    { title: 'またはエージェントにプルリクエストを作らせる', detail: '修正エージェントが変更を書き、CI が走り、マージ前に別の AI が報告と照らし合わせてレビューします。' },
    { title: '診断に至った経緯を確かめる', detail: '報告からマージされた修正まで、各段階で Mushi Mushi がどれだけ確かだったかも含めて追えます。' },
  ],
} as const

/**
 * @internal Exported for tests. The diagnosis card. The report and the model's answer stay in English, as
 * written: diagnoses are English only, and a translation would not be what the
 * model said. Only the words around them are Japanese.
 */
export const LANDING_REAL_DIAGNOSIS_JA: Localized<typeof LANDING_REAL_DIAGNOSIS> = {
  ...LANDING_REAL_DIAGNOSIS,
  heading: '診断は、こんなふうに届きます',
  evidence: '手がかり 1 つ',
  evidenceFrom: 'ユーザーの言葉',
  provenance:
    '公開デモプロジェクトで、2026-09-20 に AI が実際に出力した診断です。省略した箇所は「…」で示しています（回答内の番号や見出しも省略）。報告文は、実際の報告に似せて私たちが書いたサンプルです。診断は AI の読み取りなので、間違うこともあります。取り込む前に確認してください。',
  nextLabel: 'Cursor や Claude Code で診断を受け取る（英語）→',
  labels: {
    report: '届いた報告（英語）',
    diagnosis: 'Mushi Mushi の診断（英語）',
    classification: '分類',
    severity: '深刻度',
    category: '種類',
    evidence: '根拠',
    cause: 'ありそうな原因',
    fix: '直し方の提案',
    editor: 'エディタでは',
  },
  editorLead: 'AI アシスタントが Mushi Mushi から報告を受け取り（',
  editorRest:
    'ツール）、そのまま貼れる修正プロンプトを 1 つ用意します。中身は、この診断、バグの再現手順、直し方の提案、関係するコードです。自分の AI キーは要りません。',
}

/** Every copy constant the hero's client subtree reads, by language. */
export function landingCopy(lang: LandingLang = 'en') {
  const ja = lang === 'ja'
  return {
    LANDING_HERO: ja ? LANDING_HERO_JA : (LANDING_HERO as Localized<typeof LANDING_HERO>),
    LANDING_SAMPLE_LINK: ja ? LANDING_SAMPLE_LINK_JA : (LANDING_SAMPLE_LINK as Localized<typeof LANDING_SAMPLE_LINK>),
    LANDING_CHECK: ja ? LANDING_CHECK_JA : (LANDING_CHECK as Localized<typeof LANDING_CHECK>),
    LANDING_INSTALL_LEAD: ja ? LANDING_INSTALL_LEAD_JA : LANDING_INSTALL_LEAD,
    LANDING_HERO_START: ja ? LANDING_HERO_START_JA : (LANDING_HERO_START as Localized<typeof LANDING_HERO_START>),
    LANDING_SETUP_PROMPT: ja ? LANDING_SETUP_PROMPT_JA : LANDING_SETUP_PROMPT,
    LANDING_FIX_PROMPT: ja ? LANDING_FIX_PROMPT_JA : LANDING_FIX_PROMPT,
    LANDING_INSTALL: ja ? LANDING_INSTALL_JA : (LANDING_INSTALL as Localized<typeof LANDING_INSTALL>),
    LANDING_INSTALL_LOVABLE: ja ? LANDING_INSTALL_LOVABLE_JA : (LANDING_INSTALL_LOVABLE as Localized<typeof LANDING_INSTALL_LOVABLE>),
    LANDING_FAQ: ja ? LANDING_FAQ_JA : LANDING_FAQ,
    LANDING_FAQ_GROUPS: ja ? LANDING_FAQ_GROUPS_JA : (LANDING_FAQ_GROUPS as Localized<typeof LANDING_FAQ_GROUPS>),
    LANDING_HOW_STEPS: ja ? LANDING_HOW_STEPS_JA : (LANDING_HOW_STEPS as Localized<typeof LANDING_HOW_STEPS>),
    LANDING_HOW_IT_WORKS: ja ? LANDING_HOW_IT_WORKS_JA : (LANDING_HOW_IT_WORKS as Localized<typeof LANDING_HOW_IT_WORKS>),
    LANDING_PRICING_STRIP: ja ? LANDING_PRICING_STRIP_JA : (LANDING_PRICING_STRIP as Localized<typeof LANDING_PRICING_STRIP>),
    LANDING_TRUST_HEADLINE: ja ? LANDING_TRUST_HEADLINE_JA : LANDING_TRUST_HEADLINE,
    LANDING_TRUST_LINKS: ja ? LANDING_TRUST_LINKS_JA : (LANDING_TRUST_LINKS as Localized<typeof LANDING_TRUST_LINKS>),
    LANDING_OPERATOR: ja ? LANDING_OPERATOR_JA : (LANDING_OPERATOR as Localized<typeof LANDING_OPERATOR>),
    LANDING_COMMUNITY: ja ? LANDING_COMMUNITY_JA : (LANDING_COMMUNITY as Localized<typeof LANDING_COMMUNITY>),
    LANDING_PROMISE: ja ? LANDING_PROMISE_JA : (LANDING_PROMISE as Localized<typeof LANDING_PROMISE>),
    LANDING_BEFORE_AFTER: ja ? LANDING_BEFORE_AFTER_JA : (LANDING_BEFORE_AFTER as Localized<typeof LANDING_BEFORE_AFTER>),
    LANDING_PLUG_IN: ja ? LANDING_PLUG_IN_JA : (LANDING_PLUG_IN as Localized<typeof LANDING_PLUG_IN>),
    LANDING_FEATURE_MOCKS: ja ? LANDING_FEATURE_MOCKS_JA : (LANDING_FEATURE_MOCKS as Localized<typeof LANDING_FEATURE_MOCKS>),
    LANDING_REAL_DIAGNOSIS: ja ? LANDING_REAL_DIAGNOSIS_JA : (LANDING_REAL_DIAGNOSIS as Localized<typeof LANDING_REAL_DIAGNOSIS>),
    UI: LANDING_UI[lang],
  }
}
