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
  LANDING_FAQ_MORE,
  type QUESTIONS_PAGE,
  LANDING_FIX_PROMPT,
  LANDING_HERO,
  LANDING_HERO_START,
  LANDING_HERO_SETUP,
  LANDING_HERO_STORY,
  LANDING_HOW_IT_WORKS,
  LANDING_HOW_STEPS,
  LANDING_STORY,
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
  lead: 'アプリにボタンを置くだけ。ユーザーがバグを報告すると、Mushi Mushi がスクリーンショットとコンソール、通信ログを読み、考えられる原因を挙げて、Cursor・Claude Code・Lovable・Bolt でそのまま使える修正プロンプトを書きます。',
  facts: [
    'アプリ 3 本まで無料（診断は月 300 件、カード登録なし）',
    'セットアップは 5 分ほど',
    'Lovable や Bolt ならコードを書かずに使えます',
  ],
}

const LANDING_HERO_STORY_JA: Localized<typeof LANDING_HERO_STORY> = {
  summary:
    'ひとつのバグを描いた絵です。架空の植物店で、合計が $NaN になっています。誰かが「バグを報告」を押します。Kenji が虫めがねでバグを見ます。返ってくるのは、ありそうな原因と修正プロンプトです。',
  caption: '架空のお店の例です。',
  shop: { cart: 'カート', first: 'モンステラ', second: '金鯱サボテン', total: '合計', checkout: '購入する', report: 'バグを報告' },
  received: '受付',
  said: '「合計が $NaN です」',
  backLabel: '返ってくるもの',
  back: 'ありそうな原因（英語）',
  backMore: 'AI に渡せる修正プロンプトつき。',
}

const LANDING_STORY_JA: Localized<typeof LANDING_STORY> = {
  heading: '実際のバグを、失敗も含めて',
  lead: '私がつくっている、タイ語を学ぶアプリ glot.it で起きたことです。',
  quote: LANDING_STORY.quote,
  quoteBy: '届いた報告（英語）：レッスンの続きへ進むボタンが、下のタブバーに隠れて押せない。書いたのは、はじめて使う人のようにアプリを操作する、私のテストです。',
  before: '直す前',
  after: '直した後',
  screensSummary: '同じスマホ画面を描いた 2 枚の絵です。直す前は「Continue to Listening」ボタンがタブバーの後ろに隠れています。直した後は、タブバーの上に出ています。',
  screensCaption: '直す前の画面と、修正で変わるところを、簡単な線で描いたものです。',
  days: [
    { day: '1 日目', name: '先に進めない', text: '報告が届きます。スマホでは、レッスンがそこで止まります。Mushi Mushi の判断は「high（深刻）」です。' },
    { day: '10 日目', name: '2 回直して、2 回とも止まる', text: 'AI が原因を見つけます。ボタンの下の余白を決めるルールが 2 つあり、間違ったほうが勝っていました。直し方を 1 つ、続けてもう 1 つ書きますが、別の AI が読んで両方とも止めます。テストが通っていなかったからです。' },
    { day: '18 日目', name: 'もっと小さな直し方', text: '3 回目は 3 分ほどでした。ルールを 1 つ外し、戻ってこないようにテストを足しただけです。' },
    { day: '19 日目', name: '取り込まれる', text: '別の AI も、今度は「よし」と言いました。' },
  ],
  fixesLabel: '3 つの修正の大きさ',
  fixes: [
    { label: '1 回目', lines: 543, what: '543 行・止められた', went: false },
    { label: '2 回目', lines: 147, what: '147 行・止められた', went: false },
    { label: '3 回目', lines: 24, what: '24 行・取り込まれた', went: true },
  ],
  end: '19 日近くかかりましたが、ほとんどは待ち時間です。「直っていました」のボタンは、まだだれも押していません。',
}

const LANDING_SAMPLE_LINK_JA: Localized<typeof LANDING_SAMPLE_LINK> = {
  id: LANDING_SAMPLE_LINK.id,
  label: '診断のサンプルを見る（英語）',
  href: LANDING_SAMPLE_LINK.href,
}

const LANDING_HERO_SETUP_JA: Localized<typeof LANDING_HERO_SETUP> = {
  id: LANDING_HERO_SETUP.id,
  note: 'Lovable、Bolt、Cursor、Claude Code などで使えます。',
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
  offError: '無料チェックは、いま休止中です。先にアプリへ報告ボタンを追加できます。手順はこのページの下にあります。',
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
  'このアプリに Mushi Mushi を追加してください。プロジェクトのフォルダで `npx mushi-mushi --yes` を実行してください。サインイン用のリンクが表示されるので、私に見せて、ブラウザで承認するまで待ってください。コードが表示されたら、指定されたファイルに追加し、アプリがそれを使うようにしてください。Next.js では、app/layout.tsx の {children} を新しい <Providers> で囲んでください。最後に `npx mushi-mushi doctor` を実行し、変更したファイルと doctor の結果を教えてください。'

const LANDING_FIX_PROMPT_JA: Localized<typeof LANDING_FIX_PROMPT> = 'Mushi Mushi に届いた最新の報告を取得して、修正してください。'

const LANDING_INSTALL_JA: Localized<typeof LANDING_INSTALL> = {
  label: '使っているツール',
  tabs: [
    { id: 'lovable', label: 'Lovable・Bolt', connect: '無料で登録して、セットアップ画面の Script tag タブからスクリプトタグをコピーします。' },
    { id: 'claude-code', label: 'Claude Code', connect: 'ターミナルで実行すると、Claude Code に Mushi Mushi が追加されます。手順 2 のあとで claude mcp login mushi を実行してサインインします。' },
    { id: 'cursor', label: 'Cursor', connect: 'クリックして Cursor に Mushi Mushi を追加し、チャットを開きます。サインインはあとでブラウザに表示されます。先に手順 2 を行ってください。' },
    { id: 'other', label: 'ほかのエディタ', connect: 'VS Code、Windsurf、Zed、Claude Desktop などから選べます。サインインはあとでブラウザに表示されます。先に手順 2 を行ってください。' },
  ],
  steps: {
    connect: 'エディタをつなぐ',
    setup: 'このプロンプトを貼る',
    fix: '実際のバグを直す',
  },
  setupCheck: 'アプリを起動し直すと、報告ボタンが表示されます。タップして、本当に困っていることをひとつ報告してみてください。',
  fixLead: 'バグが報告されたら、AI にこう頼みます：',
  fixCheck: '何が起きたか、どのファイルを変えるか、どう確かめるかがわかります。公開する前に、変更を読んでください。',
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
  fixLead: 'Mushi Mushi の管理画面で報告を開くと、壊れた原因の見立てと、Lovable や Bolt に貼るプロンプトがあります（英語）。',
  connector: { label: 'Mushi Mushi コネクタを使えば、Lovable の中で報告を読むこともできます →', href: LANDING_INSTALL_LOVABLE.connector.href },
  guide: { label: 'くわしい手順（英語）→', href: LANDING_INSTALL_LOVABLE.guide.href },
}

const LANDING_FAQ_GROUPS_JA: Localized<typeof LANDING_FAQ_GROUPS> = [
  { id: 'no-code', label: 'コードを書かない方' },
  { id: 'developers', label: '開発者の方' },
]

/** QUESTIONS_PAGE in Japanese: the same five, on the same page. */
export const QUESTIONS_PAGE_JA: typeof QUESTIONS_PAGE = [
  {
    q: 'Mushi Mushi とは、ひとことで言うと何ですか？',
    a: 'アプリに置く、「うまく動かない」と伝えるためのボタンです。誰かが押すと、Mushi Mushi が書かれた文とそのときのアプリの様子を読んで、どこが壊れていそうかを考え、AI が直すための指示を書きます。指示は Lovable や Bolt に貼るか、コードエディタの AI がそのまま読みます。登録なしで、公開中のサイトを 1 回無料でチェックすることもできます。エラーになるページ、切れたリンクや出ない画像、「Lovable App」のままのタイトルなどを探します。名前は「虫（バグ）」からきています。',
  },
  {
    q: 'Lovable や Bolt で作っていて、ターミナルがありません。使えますか？',
    a: 'はい。無料で登録して、セットアップ画面のスクリプトタグをコピーします。それを index.html の <head> に入れるよう Lovable や Bolt に頼み、公開します。これで報告ボタンが付きます。誰かが使うと、何が起きたかの説明と、Lovable や Bolt に貼るプロンプトが届きます（英語）。',
  },
  {
    q: '誰が作っていますか？今すぐ使えますか？',
    a: '私、櫻元賢次が、日本でひとりで作っています。会社は Kensaurus 合同会社です。自分の公開中のアプリやサイトでも使っています。ホスト版は今日から使えます。ライブラリは npm、コードは GitHub にあります。iOS・Android・Flutter のネイティブライブラリは、まだプレビュー版です。',
  },
  {
    q: 'Sentry の代わりになりますか？',
    a: '代わりにも、併用にもなります。Sentry は「コードが投げたエラー」を中心に作られていて、ユーザーフィードバックのウィジェットやリプレイも備えています。Mushi Mushi は「ユーザーが報告したこと」から始まり、Sentry のエラーも取り込んで、1 件ずつ平易な英語で説明し、エージェントが着手できる修正プロンプトを渡します。Sentry があってもなくても、ひとつのキューで扱えます。',
  },
  {
    q: 'Sentry は必要ですか？',
    a: 'いいえ。すでに Sentry（コードがクラッシュしたときのエラーを記録する定番サービス）を使っているなら、そのままで大丈夫です。アラートを Mushi Mushi に向けると、エラーがユーザーの報告と同じ一覧に入ります。同じバグは 1 行にまとまります。修正がマージされると、Sentry でも解決済みになります。',
  },
]

const LANDING_FAQ_MORE_JA: Localized<typeof LANDING_FAQ_MORE> = {
  label: 'ほかの質問：ひとことで言うと何か、ターミナルなしで使えるか、作っている人、Sentry のこと →',
  href: '/questions#ja',
}

export const LANDING_FAQ_HEADING = { en: 'Frequently asked questions', ja: 'よくある質問' } as const

/** Same questions, same order and groups as LANDING_FAQ (a test holds them equal in count). */
const LANDING_FAQ_JA: readonly LandingFaqItem[] = [
  {
    group: 'no-code',
    q: 'コードが書けなくても使えますか？',
    a: 'はい。Lovable や Bolt なら、プロンプトを 1 つ貼るだけです。ターミナルは開きません。バグの報告が来たら、何が起きたかの短い説明（英語）を読んで、直し方の指示を Lovable や Bolt に貼ります。公開する前に、変わったところを見ておいてください。',
  },
  {
    group: 'no-code',
    q: 'セットアップにはどのくらいかかりますか？',
    a: '5 分ほどです。Lovable や Bolt なら、登録して 1 行をコピーし、追加を頼みます。Cursor や Claude Code なら、コマンド 1 つです。最初の報告を送ると、たいてい 10 秒ほどで答えが返ってきます。そのときは、本当に困っていることを書いてみてください。作り話のテストだと、Mushi Mushi にもあまり言えることがありません。',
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
    a: 'いいえ。原因を調べるのは Mushi Mushi の AI です。直すのは、いつも使っている AI（Cursor、Claude Code、Lovable など）です。自分のキーを入れると、無料プランの月の上限がなくなります。',
  },
  {
    group: 'developers',
    q: 'Sentry は必要ですか？代わりになりますか？',
    a: 'Sentry がなくても使えます。使っているなら、やめる必要もありません。Sentry は「コードが投げたエラー」を中心に作られていて、ユーザーフィードバックのウィジェットやリプレイも備えています。Mushi Mushi は「ユーザーが報告したこと」から始まります。Sentry のアラートを Mushi Mushi に向けると、エラーがユーザーの報告と同じ一覧に入り、同じバグは 1 行にまとまります。修正がマージされると、Sentry でも解決済みになります。',
  },
  {
    group: 'developers',
    q: 'npx mushi-mushi は何をしますか？',
    a: '自分のパソコンでセットアップウィザードが動きます。アプリのフレームワーク（React、Next.js、Vue、Nuxt、Svelte、Angular、React Native、Expo、Capacitor、Node）を見分けて、合うライブラリを入れます。設定は env ファイルに保存し、そのファイルが .gitignore に入っていなければ知らせます。コードに何かを足す前には、必ず聞きます。コミットもプッシュもしません。先に中身を読みたい方のために、コードは GitHub にあります。',
  },
  {
    group: 'developers',
    q: 'Cursor や Claude Code が書いたアプリは、どうデバッグしますか？',
    a: 'このページの上のほうにあるインストール欄から、エディタを Mushi Mushi につなぎます。Claude Code はコマンド 1 つ、Cursor はクリック 1 回です。つないだあとは、AI がバグの報告を自分で読めます。原因の見立てと直し方も入っているので、エディタを離れずに済みます。つなぐ仕組みは MCP（AI エディタが外部のツールとつながるための標準）です。',
  },
  {
    group: 'developers',
    q: 'オープンソースですか？セルフホストできますか？',
    a: 'はい。アプリに入れるライブラリ（SDK）は MIT ライセンス、サーバーは AGPLv3 です。コマンド 1 つで、全部を自分のサーバーで動かせます。',
  },
  {
    group: 'developers',
    q: 'AI エージェントに修正を書かせられますか？',
    a: 'はい、そうしたければ。GitHub のリポジトリをつないで自動修正をオンにすると、診断の済んだバグについてエージェントがプルリクエストを作ります。内蔵のエージェントなら、自分のキーは要りません。Cursor のエージェントを使うなら、Cursor のキーを追加するか、mushi work で自分のパソコンで動かします。自分の Anthropic キーを入れると、別の AI がプルリクエストを元の報告と並べて読み、「マージしてよい」「先に直す」「マージしない」のどれかを答えます。症状を隠しただけの修正に気づくためです。自分でマージするか、自動マージをオンにしない限り、何もマージされません。',
  },
  {
    group: 'developers',
    q: '対応しているフレームワークは？',
    a: 'Web は React、Vue、Svelte、Angular です。それ以外のサイトでも、ブラウザ用のウィジェットが使えます。スマホアプリは React Native と Capacitor、サーバーは Node です。どれも同じウィザードで入ります。iOS・Android・Flutter のネイティブ SDK はプレビュー版で、GitHub のリポジトリから入れます。',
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
    role: 'どこが壊れていそうか、どのくらい深刻か、何を手がかりにそう考えたかを書きます。10 人が同じバグを報告しても、表示は 1 件です。',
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
  stayInCharge: '「これでいい」と言うまで、アプリは何も変わりません。',
  sampleLead: 'ひとつのバグを、最初から最後まで。ユーザーが書いたこと、一緒に届いたもの、原因、直し方です。',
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
  lead: 'AI がほとんど書いたアプリに、ユーザーからバグの連絡が来ていますか？今どうしているのか、聞かせてもらえるとうれしいです。',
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
    clipPlay: 'Play the clip',
    clipPause: 'Pause the clip',
    clipCaption: 'A made-up shop with the real button.',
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
    clipPlay: '動画を再生',
    clipPause: '動画を一時停止',
    clipCaption: '架空のお店ですが、ボタンは本物です。',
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
      pain: '「動かない」と言われた。でも、そのコードは自分の手で書いたものではない。',
    },
    'youre-a-developer-and-you-own-your-code': {
      who: 'コードを自分で管理している開発者',
      pain: 'バグの仕分けで午前中が終わる。エージェントの PR も、ひとつずつ丁寧に読まないといけない。',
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

/** "It can look for bugs too": the three FeatureTour cards on the landing, in Japanese. */
export const LANDING_FEATURES_JA = {
  heading: 'バグを自分で探すこともできます',
  lead: 'バグに気づいた人が、みんな教えてくれるわけではありません。ここにあるチェックは、報告を待たずにバグを探します。動かすのに必要なものは、それぞれに書いてあります。',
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
  why: 'だから診断は、ユーザーが何をしようとしていたかから始めます。「直りました」と伝えるのは、修正が本当にアプリに入ってからです。',
  partsLabel: '約束の 7 つの項目（N1〜N7）',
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
  summary: 'Mushi Mushi 自身の管理画面で起きた実際のバグです。平易な説明（英語）、それを直したプルリクエスト、そしてエディタ向けの修正プロンプトまで。',
  chapters: [
    { title: 'バグの説明を読む', detail: '何がおかしいかを一文で示します。切り替えは「All apps」なのに、ページには 1 つのアプリしか出ていません。' },
    { title: '壊れた理由を見る', detail: '診断が原因を示します。ここまでに、リポジトリのファイルを 5 つ読んでいます。' },
    { title: '直し方と確かめ方を見る', detail: '修正案と、バグを再現する手順です。' },
    { title: 'エージェントにプルリクエストを作らせる', detail: 'これは修正エージェントが書きました。4 ファイル、53 行、マージ済みです。プルリクエストは公開されています。' },
    { title: 'または自分の AI エディタに渡す', detail: '未解決のバグには、コピーできる修正プロンプトがあります。画面は公開サンプルなので、アカウントなしで試せます。' },
  ],
} as const

/**
 * @internal Exported for tests. The diagnosis card. The report and the model's answer stay in English, as
 * written: diagnoses are English only, and a translation would not be what the
 * model said. Only the words around them are Japanese.
 */
export const LANDING_REAL_DIAGNOSIS_JA: Localized<typeof LANDING_REAL_DIAGNOSIS> = {
  ...LANDING_REAL_DIAGNOSIS,
  heading: '診断は、こう届きます',
  evidence: '手がかり 1 つ',
  evidenceFrom: 'ユーザーの言葉',
  provenance:
    '報告文は、本物に似せて私たちが書いたサンプルです。診断は、それに対して Mushi Mushi の AI が 2026-09-20 に返した答えで、「…」のところは省略しています（番号や見出しも）。間違うこともあります。取り込む前に確かめてください。',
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
    'ツール）、プロンプトを 1 つ用意します。この診断、同じバグを起こす手順、直し方の提案、関係するコードが入っています。自分の AI キーは要りません。',
}

/** Every copy constant the hero's client subtree reads, by language. */
export function landingCopy(lang: LandingLang = 'en') {
  const ja = lang === 'ja'
  return {
    LANDING_HERO: ja ? LANDING_HERO_JA : (LANDING_HERO as Localized<typeof LANDING_HERO>),
    LANDING_HERO_STORY: ja ? LANDING_HERO_STORY_JA : (LANDING_HERO_STORY as Localized<typeof LANDING_HERO_STORY>),
    LANDING_SAMPLE_LINK: ja ? LANDING_SAMPLE_LINK_JA : (LANDING_SAMPLE_LINK as Localized<typeof LANDING_SAMPLE_LINK>),
    LANDING_HERO_SETUP: ja ? LANDING_HERO_SETUP_JA : (LANDING_HERO_SETUP as Localized<typeof LANDING_HERO_SETUP>),
    LANDING_CHECK: ja ? LANDING_CHECK_JA : (LANDING_CHECK as Localized<typeof LANDING_CHECK>),
    LANDING_INSTALL_LEAD: ja ? LANDING_INSTALL_LEAD_JA : LANDING_INSTALL_LEAD,
    LANDING_HERO_START: ja ? LANDING_HERO_START_JA : (LANDING_HERO_START as Localized<typeof LANDING_HERO_START>),
    LANDING_SETUP_PROMPT: ja ? LANDING_SETUP_PROMPT_JA : LANDING_SETUP_PROMPT,
    LANDING_FIX_PROMPT: ja ? LANDING_FIX_PROMPT_JA : LANDING_FIX_PROMPT,
    LANDING_INSTALL: ja ? LANDING_INSTALL_JA : (LANDING_INSTALL as Localized<typeof LANDING_INSTALL>),
    LANDING_INSTALL_LOVABLE: ja ? LANDING_INSTALL_LOVABLE_JA : (LANDING_INSTALL_LOVABLE as Localized<typeof LANDING_INSTALL_LOVABLE>),
    LANDING_FAQ: ja ? LANDING_FAQ_JA : LANDING_FAQ,
    LANDING_FAQ_MORE: ja ? LANDING_FAQ_MORE_JA : (LANDING_FAQ_MORE as Localized<typeof LANDING_FAQ_MORE>),
    LANDING_FAQ_GROUPS: ja ? LANDING_FAQ_GROUPS_JA : (LANDING_FAQ_GROUPS as Localized<typeof LANDING_FAQ_GROUPS>),
    LANDING_STORY: ja ? LANDING_STORY_JA : (LANDING_STORY as Localized<typeof LANDING_STORY>),
    LANDING_HOW_STEPS: ja ? LANDING_HOW_STEPS_JA : (LANDING_HOW_STEPS as Localized<typeof LANDING_HOW_STEPS>),
    LANDING_HOW_IT_WORKS: ja ? LANDING_HOW_IT_WORKS_JA : (LANDING_HOW_IT_WORKS as Localized<typeof LANDING_HOW_IT_WORKS>),
    LANDING_PRICING_STRIP: ja ? LANDING_PRICING_STRIP_JA : (LANDING_PRICING_STRIP as Localized<typeof LANDING_PRICING_STRIP>),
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
