/**
 * The docs walkthroughs, step by step. scripts/record-docs-walkthroughs.mjs plays them; each `chapter`
 * step becomes one line of the step list beside the video on the docs page,
 * so write chapter text as the instruction a reader follows.
 *
 * Console journeys use the mushi-mushi app only: its repo and pull requests
 * are public, so nothing private shows. A bug that went all the way through
 * is the example: "App switcher says All apps but the page only shows one
 * app", fixed in kensaurus/mushi-mushi#689.
 */

const ADMIN = 'https://mushi.kensaur.us'
const APP = '67a6453c-375d-41d7-833a-b33471159442' // the mushi-mushi app
const REAL_BUG = 'ee6547f5-3e21-49d8-ab65-1424a52eacd0' // fixed in kensaurus/mushi-mushi#689
const SITE = 'https://kensaur.us/mushi-mushi' // the public home page

/** Text swapped out of every page before it is filmed. */
export const PRIVACY = [
  ['solo-boss-cloud', 'my-other-app'],
  ...(process.env.TEST_USER_EMAIL ? [[process.env.TEST_USER_EMAIL, 'you@example.com']] : []),
]

/**
 * Names of the owner's other apps. The recorder fails a run if any of them is
 * visible in a frame, so a private app never reaches a public video. Matched
 * case-insensitively against the text on screen.
 */
export const DENYLIST = ['glot', 'tsumagoi', 'yen-yen', 'yenyen', 'solo-boss', 'solo:', 'help her', 'help-her', 'wanting-mind', 'wanting mind', 'lets-talk', 'sbc', 'mushimushi.dev', '@kensaur.us']

const widget = (p) => p.locator('#mushi-mushi-widget')

/**
 * The landing's clip: the button's one job on a phone, start to finish, with no words on top. It ends when
 * the report is sent; the page shows a real diagnosis next, so nothing made up is presented as a result.
 */
const buttonClip = ({ id, lang, title, summary, said, button }) => ({
  id,
  title,
  summary,
  colorScheme: 'light',
  view: { width: 390, height: 760 },
  outWidth: 720,
  locale: lang === 'ja' ? 'ja-JP' : 'en-US',
  touch: true,
  posterAt: 0.1,
  steps: [
    { do: 'goto', url: `https://plant-shop.example/?lang=${lang}&button=${encodeURIComponent(button)}`, ready: '#total', settle: 1500 },
    { do: 'wait', target: (p) => widget(p).locator('button.mushi-trigger'), ms: 600 },
    { do: 'start' },
    { do: 'wait', ms: 700 },
    { do: 'click', target: '#plus', hold: 1500 },
    { do: 'click', target: (p) => widget(p).locator('button.mushi-trigger'), hold: 1000 },
    // The last choice: "The numbers or status don't add up".
    { do: 'click', target: (p) => widget(p).locator('button.mushi-chip').last(), ms: 500, hold: 400 },
    { do: 'type', target: (p) => widget(p).locator('textarea'), text: said, delay: 40, ms: 450, hold: 500 },
    { do: 'click', target: (p) => widget(p).locator('button.mushi-submit'), ms: 550, hold: 2400 },
    { do: 'end', ms: 600 },
  ],
})

export const JOURNEYS = [
  buttonClip({
    id: 'button-tap-en',
    lang: 'en',
    title: 'A user reports a bug from a phone',
    summary: 'A made-up shop. The total breaks, the user taps the button, says what happened in one line and sends it.',
    said: 'The total says $NaN',
    button: 'Report a bug',
  }),
  buttonClip({
    id: 'button-tap-ja',
    lang: 'ja',
    title: 'スマホからバグを報告するところ',
    summary: '架空のお店です。合計がおかしくなり、ユーザーがボタンを押して、ひとことを書いて送ります。',
    said: '合計が $NaN になりました',
    button: 'バグを報告',
  }),
  {
    id: 'report-a-bug',
    title: 'Your user reports a bug',
    summary: 'What the person using your app sees: one button, one sentence, and the screen goes with it.',
    colorScheme: 'light',
    captionAt: 'top',
    posterAt: 9,
    gif: { width: 900, fps: 10, colors: 128, speed: 1.5, from: 4 },
    steps: [
      { do: 'goto', url: 'https://plant-shop.example/', ready: '#total', settle: 1500 },
      { do: 'wait', target: (p) => widget(p).locator('button.mushi-trigger'), ms: 600 },
      { do: 'start' },
      { do: 'card', title: 'A user finds a bug in your app', subtitle: 'This is a made-up shop with the Mushi Mushi widget installed. Here is all your user has to do.' },
      { do: 'chapter', title: 'Your user taps + in the cart', detail: 'The total turns into $NaN. Most people would close the tab and never tell you.' },
      { do: 'click', target: '#plus', ring: true },
      { do: 'point', target: '#total', hold: 1800 },
      { do: 'chapter', title: 'They tap the bug button in the corner', detail: 'That is the Mushi Mushi widget: one script tag or one npm package in your app.' },
      { do: 'click', target: (p) => widget(p).locator('button.mushi-trigger'), ring: true, hold: 1400 },
      { do: 'chapter', title: 'They say what went wrong, in their own words', detail: 'Pick a kind and type one sentence. No account, no form to learn.' },
      { do: 'click', target: (p) => widget(p).locator('button.mushi-chip', { hasText: /^\s*Bug\s*$/ }), hold: 500 },
      { do: 'type', target: (p) => widget(p).locator('textarea'), text: 'The total says $NaN after I pressed + on the Monstera', delay: 38 },
      { do: 'chapter', title: 'They tap Screenshot to attach the screen', detail: 'The page and what they tapped go with every report. Only you, the developer, see them.' },
      { do: 'click', target: (p) => widget(p).getByRole('button', { name: 'Screenshot' }), ring: true, hold: 2600 },
      { do: 'chapter', title: 'They press Send. That is the whole job for them', detail: 'The report lands in your Mushi Mushi console, where it is explained in plain English.' },
      { do: 'click', target: (p) => widget(p).locator('button.mushi-submit'), ring: true, hold: 2600 },
      { do: 'end' },
    ],
  },
  {
    // The home page's video. It opens the bug itself, not the Bugs list: the
    // list shows whatever is broken in Mushi Mushi's own app that day.
    id: 'bug-to-fix',
    title: 'From a bug report to a merged fix',
    summary: 'A real bug from Mushi Mushi’s own console: the plain-English diagnosis, the pull request that fixed it, and the fix prompt for your editor.',
    requiresSignIn: true,
    signInCheckUrl: `${ADMIN}/reports/${REAL_BUG}?project=${APP}`,
    colorScheme: 'light',
    posterAt: 13,
    gif: { width: 900, fps: 10, colors: 128, speed: 1.5, from: 4 },
    steps: [
      { do: 'goto', url: `${ADMIN}/reports/${REAL_BUG}?project=${APP}`, ready: (p) => p.getByText('Why it broke', { exact: true }), settle: 2500 },
      { do: 'start' },
      { do: 'card', title: 'Mushi Mushi tells you why it broke', subtitle: 'A real bug from Mushi Mushi’s own app, from the report to the merged fix.' },
      { do: 'chapter', title: 'Read the bug in plain English', detail: 'One line says what is wrong: the switcher says “All apps”, the page shows only one.' },
      { do: 'point', target: (p) => p.getByRole('heading', { name: /App switcher says "All apps"/ }), hold: 2200 },
      { do: 'chapter', title: 'See why it broke', detail: 'The diagnosis names the cause. It read 5 files of the repo to get there.' },
      { do: 'scroll', target: (p) => p.getByText('Diagnosis', { exact: true }), block: 'start', hold: 900 },
      { do: 'point', target: (p) => p.getByText(/^ProjectSwitcher derives its label/), hold: 3400 },
      { do: 'chapter', title: 'See how to fix it, and how to check', detail: 'A suggested fix, then the steps that show the bug.' },
      { do: 'point', target: (p) => p.getByText(/^Introduce a shared 'effective scope'/), hold: 2600 },
      { do: 'point', target: (p) => p.getByText(/^Navigate to \/dashboard/), hold: 1800 },
      { do: 'chapter', title: 'Let an agent open the pull request', detail: 'A fix agent wrote this one: 4 files, 53 lines, merged. The pull request is public.' },
      { do: 'scroll', target: (p) => p.getByText('Proposed fix', { exact: true }), block: 'center', hold: 1000 },
      { do: 'point', target: (p) => p.getByRole('link', { name: /View PR #689/ }).first(), hold: 2600 },
      { do: 'goto', url: `${SITE}/docs/demo/diagnosis`, ready: (p) => p.getByRole('button', { name: 'Copy fix prompt' }), settle: 300 },
      { do: 'chapter', title: 'Or hand the fix to your own AI editor', detail: 'Every open bug has a fix prompt to copy. This is the public sample: try it without an account.' },
      { do: 'scroll', target: (p) => p.getByRole('button', { name: 'Copy fix prompt' }), block: 'center', hold: 1000 },
      { do: 'point', target: (p) => p.getByRole('button', { name: 'Copy fix prompt' }), hold: 1700 },
      { do: 'point', target: (p) => p.getByRole('link', { name: 'Open in Cursor' }).or(p.getByRole('button', { name: 'Open in Cursor' })), hold: 1700 },
      { do: 'end' },
    ],
  },
  {
    id: 'connect-editor',
    title: 'Connect your AI editor',
    summary: 'Pick your editor, add Mushi Mushi in one click or one command, then ask it to fix the latest bug.',
    requiresSignIn: true,
    signInCheckUrl: `${ADMIN}/connect?project=${APP}`,
    posterAt: 6,
    steps: [
      // #connect-studio opens the editor step (ADR 0069: Connect is one step at a time).
      { do: 'goto', url: `${ADMIN}/connect?project=${APP}#connect-studio`, ready: (p) => p.getByRole('radio', { name: 'Cursor', exact: true }), settle: 2000 },
      // The page remembers the last editor picked; start from Cursor, off camera.
      { do: 'click', target: (p) => p.getByRole('radio', { name: 'Cursor', exact: true }), ms: 1, hold: 800 },
      { do: 'wait', target: (p) => p.getByRole('button', { name: 'Add to Cursor' }), ms: 300 },
      { do: 'start' },
      { do: 'card', title: 'Connect your AI editor', subtitle: 'Open Connect in the console. One click for Cursor and VS Code, one command for Claude Code.' },
      { do: 'chapter', title: 'Pick the editor you use', detail: 'Cursor, Claude Code and VS Code first; Other editors has Windsurf, Cline, Zed and any MCP client.' },
      { do: 'point', target: (p) => p.getByText('Your editor', { exact: false }).locator('xpath=..'), hold: 1800 },
      { do: 'click', target: (p) => p.getByRole('radio', { name: 'Claude Code', exact: true }), hold: 1600 },
      { do: 'chapter', title: 'Add Mushi Mushi in one step', detail: 'Claude Code gets one command to paste. Cursor and VS Code get a button that opens the install dialog.' },
      { do: 'point', target: (p) => p.getByRole('button', { name: 'Show Claude Code command' }), hold: 2200 },
      { do: 'click', target: (p) => p.getByRole('radio', { name: 'Cursor', exact: true }), hold: 900 },
      { do: 'point', target: (p) => p.getByRole('button', { name: 'Add to Cursor' }), hold: 2000 },
      { do: 'chapter', title: 'Then ask your editor for the fix', detail: '“Get the latest Mushi Mushi bug and fix it.” Your editor reads the diagnosis and the fix prompt for you.' },
      { do: 'ring', target: null },
      { do: 'wait', ms: 2800 },
      { do: 'chapter', title: 'Prefer the terminal? Use the CLI', detail: 'mushi reports, mushi fix, and the same data as the console.' },
      { do: 'click', target: (p) => p.getByRole('button', { name: 'Use the CLI or skills instead' }), hold: 600 },
      { do: 'click', target: (p) => p.getByRole('radio', { name: 'CLI', exact: true }), ring: true, hold: 2400 },
      { do: 'end' },
    ],
  },
  {
    id: 'ship-fixes',
    title: 'Watch every fix ship',
    summary: 'The Pipeline page follows every bug from the report to the deploy, and shows the ones that need you.',
    requiresSignIn: true,
    signInCheckUrl: `${ADMIN}/pipeline?project=${APP}`,
    posterAt: 7,
    steps: [
      { do: 'goto', url: `${ADMIN}/pipeline?project=${APP}`, ready: (p) => p.getByText('RELEASE TR', { exact: false }), settle: 2000 },
      { do: 'scroll', target: (p) => p.getByText(/items stuck/), block: 'start', hold: 300 },
      { do: 'start' },
      { do: 'card', title: 'Watch every fix ship', subtitle: 'Open Pipeline: every bug, from the report to the deploy, on one page.' },
      { do: 'chapter', title: 'Follow each bug through eight stages', detail: 'Reported, triaged, fix PR, reviewed, CI, release train, merged, deployed.' },
      { do: 'zoom', target: (p) => p.getByText('5 CI', { exact: true }), scale: 1.25, hold: 600 },
      { do: 'point', target: (p) => p.getByText('1 REPORTED', { exact: false }).locator('xpath=..'), hold: 1200 },
      { do: 'point', target: (p) => p.getByText('3 FIX PR', { exact: false }).locator('xpath=..'), hold: 1200 },
      { do: 'point', target: (p) => p.getByText('6 RELEASE TR', { exact: false }).locator('xpath=..'), hold: 1400 },
      { do: 'point', target: (p) => p.getByText('7 MERGED', { exact: false }).locator('xpath=..'), hold: 1400 },
      { do: 'unzoom' },
      { do: 'chapter', title: 'Approved fixes ship together in a release train', detail: 'One branch, one CI run, one merge and one deploy, instead of one per fix.' },
      { do: 'point', target: (p) => p.getByText('6 RELEASE TR', { exact: false }).locator('xpath=..'), hold: 2000 },
      { do: 'chapter', title: 'Anything stuck says why, with the button to move it', detail: 'Close it, send it back to an agent, or re-run CI, right from the list.' },
      { do: 'scroll', target: (p) => p.getByText(/^Stuck: \d+/), block: 'start', hold: 1000 },
      { do: 'point', target: (p) => p.getByRole('button', { name: /It is fixed: close/ }).first(), hold: 2200 },
      { do: 'end' },
    ],
  },
  {
    id: 'home-today',
    title: 'Your app on one page',
    summary: 'Home shows what needs you, what is shipping, which pages have bugs and who can reach the app.',
    requiresSignIn: true,
    signInCheckUrl: `${ADMIN}/dashboard?project=${APP}`,
    posterAt: 5,
    steps: [
      { do: 'goto', url: `${ADMIN}/dashboard?project=${APP}`, ready: (p) => p.getByRole('heading', { name: 'Needs you', exact: true }), settle: 2500 },
      { do: 'scroll', target: (p) => p.getByRole('heading', { name: 'Needs you', exact: true }), block: 'start', hold: 600 },
      { do: 'start' },
      { do: 'card', title: 'Your app on one page', subtitle: 'Open Home in the Mushi Mushi console: what needs you, what is shipping and where the bugs are.' },
      { do: 'chapter', title: 'Needs you lists what is waiting on you', detail: 'Each line says how many and why, and its button opens that list.' },
      { do: 'point', target: (p) => p.getByRole('heading', { name: 'Needs you', exact: true }).locator('xpath=ancestor::*[contains(@class,"rounded")][1]'), hold: 1800 },
      { do: 'point', target: (p) => p.getByRole('link', { name: 'Decide', exact: true }).first(), hold: 1600 },
      { do: 'chapter', title: 'Release shows what is shipping', detail: 'Fix ready, CI, the release train, merged and deployed, and the last train that went out.' },
      { do: 'point', target: (p) => p.getByRole('heading', { name: 'Release', exact: true }).locator('xpath=ancestor::*[contains(@class,"rounded")][1]'), hold: 2200 },
      { do: 'chapter', title: 'Pages shows where the bugs are', detail: 'Each page of your app with its visits and bug reports, so the busiest broken page comes first.' },
      { do: 'scroll', target: (p) => p.getByRole('heading', { name: 'Pages', exact: true }), block: 'start', hold: 1000 },
      { do: 'point', target: (p) => p.getByRole('heading', { name: 'Pages', exact: true }).locator('xpath=ancestor::*[contains(@class,"rounded")][1]'), hold: 2000 },
      { do: 'chapter', title: 'Check who and what can reach the app', detail: 'The repo, the people on the app, the SDK version, and every key with when it was last used.' },
      { do: 'point', target: (p) => p.getByRole('heading', { name: 'Access and details', exact: true }).locator('xpath=ancestor::*[contains(@class,"rounded")][1]'), hold: 2200 },
      { do: 'chapter', title: 'Compare this week with last week', detail: 'Bug reports, critical bugs, fixes merged and visits, side by side.' },
      { do: 'scroll', target: (p) => p.getByRole('heading', { name: 'This week vs last week', exact: true }), block: 'start', hold: 1000 },
      { do: 'point', target: (p) => p.getByRole('heading', { name: 'This week vs last week', exact: true }).locator('xpath=ancestor::*[contains(@class,"rounded")][1]'), hold: 2200 },
      { do: 'end' },
    ],
  },
  {
    id: 'fixes-queue',
    // Re-record after ADR 0075 batch 2: Fixes opens on the Queue now (Needs you, Working on it, Done).
    title: 'Every fix, from the first try to the merge',
    summary: 'The Fixes page shows what is ready to merge, why fixes stopped, and what waits in the merge queue.',
    requiresSignIn: true,
    signInCheckUrl: `${ADMIN}/fixes?project=${APP}`,
    posterAt: 6,
    steps: [
      { do: 'goto', url: `${ADMIN}/fixes?project=${APP}`, ready: (p) => p.getByRole('heading', { name: 'Ready to merge', exact: true }), settle: 2500 },
      { do: 'start' },
      { do: 'card', title: 'Every fix, from the first try to the merge', subtitle: 'Open Fixes: the pull requests Mushi Mushi’s agents opened, and the ones that stopped.' },
      { do: 'chapter', title: 'The top line says where things stand', detail: 'Ready to merge, stopped, and fixed in the last 30 days. Each number opens its list.' },
      { do: 'point', target: (p) => p.getByText(/^Auto-fix stopped on|^\d+ ready to merge|fixes? (are )?ready/).first().locator('xpath=ancestor::*[contains(@class,"rounded")][1]'), hold: 2200 },
      { do: 'chapter', title: 'See why fixes stopped', detail: 'Stopped reports are grouped by reason. Retry the ones a retry can fix; the others say why not.' },
      { do: 'scroll', target: (p) => p.getByRole('heading', { name: /^Stopped: \d+ reports?$/ }), block: 'start', hold: 1000 },
      { do: 'point', target: (p) => p.getByRole('button', { name: /^Retry \d+$/ }).first(), hold: 1800 },
      { do: 'point', target: (p) => p.getByRole('button', { name: 'Agent found nothing to change', exact: true }), hold: 1800 },
      { do: 'chapter', title: 'Approved fixes wait in the merge queue', detail: 'A second AI reviews every pull request. Approved ones ride the next release train; held ones say what they need.' },
      { do: 'scroll', target: (p) => p.getByRole('heading', { name: /^merge queue$/i }), block: 'start', hold: 1000 },
      { do: 'point', target: (p) => p.getByText(/next train leaves/).first(), hold: 1800 },
      { do: 'point', target: (p) => p.getByText('Held', { exact: true }).first().locator('xpath=..'), hold: 2200 },
      { do: 'chapter', title: 'Filter the list and open any fix', detail: 'Each row has the pull request, its CI and what the AI review said.' },
      { do: 'scroll', target: (p) => p.getByRole('radio', { name: /^Opus: merge/ }), block: 'center', hold: 900 },
      { do: 'click', target: (p) => p.getByRole('radio', { name: /^Opus: merge/ }), ring: true, hold: 1800 },
      { do: 'point', target: (p) => p.getByRole('link', { name: /^PR #\d+$/ }).first(), hold: 2000 },
      { do: 'end' },
    ],
  },
  {
    id: 'connect-tools',
    title: 'Connect the tools you already use',
    summary: 'GitHub for fix pull requests, Slack or Discord for alerts, Sentry for errors: one Integrations page.',
    requiresSignIn: true,
    signInCheckUrl: `${ADMIN}/integrations/config?project=${APP}`,
    posterAt: 5,
    steps: [
      { do: 'goto', url: `${ADMIN}/integrations/config?project=${APP}`, ready: (p) => p.locator('button', { hasText: 'Langfuse' }).filter({ hasText: /Working|Not connected|Needs you/ }), settle: 2500 },
      { do: 'start' },
      { do: 'card', title: 'Connect the tools you already use', subtitle: 'GitHub for fixes, Slack for alerts, Sentry for errors. Nothing to rip out.' },
      { do: 'chapter', title: 'See every connection at a glance', detail: 'Green is working, orange needs you, grey is not set up yet.' },
      { do: 'point', target: (p) => p.locator('button', { hasText: 'Langfuse' }).filter({ hasText: /Working|Not connected|Needs you/ }).locator('xpath=..'), hold: 2400 },
      { do: 'chapter', title: 'GitHub is the one Mushi Mushi needs', detail: 'Fixes arrive as draft pull requests on the repository you pick.' },
      { do: 'point', target: (p) => p.getByText(/^Connected: /).first(), hold: 2200 },
      { do: 'chapter', title: 'Get bug alerts in Slack', detail: 'Add Mushi Mushi to Slack, then pick which events post: new bugs, fixes opened, fixes merged.' },
      { do: 'scroll', target: (p) => p.getByRole('heading', { name: 'Slack', exact: true }), block: 'start', hold: 1000 },
      { do: 'point', target: (p) => p.getByRole('button', { name: 'Add to Slack', exact: true }), hold: 1800 },
      { do: 'scroll', target: (p) => p.getByRole('switch', { name: 'Fix merged', exact: true }), block: 'center', hold: 900 },
      { do: 'point', target: (p) => p.getByRole('switch', { name: 'Fix merged', exact: true }), hold: 1800 },
      { do: 'chapter', title: 'Bring Sentry errors into the same list', detail: 'New Sentry issues are imported on their own, and closed in Sentry when the fix ships.' },
      { do: 'scroll', target: (p) => p.getByRole('heading', { name: 'Sentry', exact: true }), block: 'start', hold: 1000 },
      { do: 'point', target: (p) => p.getByRole('button', { name: 'Copy webhook URL', exact: true }), hold: 1800 },
      { do: 'point', target: (p) => p.getByRole('button', { name: /^Import newest/ }), hold: 2000 },
      { do: 'end' },
    ],
  },
  {
    id: 'settings-limits',
    title: 'Set it up once in Settings',
    summary: 'Where bug alerts go, how bugs are sorted, and how much Mushi Mushi may spend.',
    requiresSignIn: true,
    signInCheckUrl: `${ADMIN}/settings?project=${APP}`,
    posterAt: 5,
    steps: [
      { do: 'goto', url: `${ADMIN}/settings?project=${APP}`, ready: (p) => p.getByRole('radio', { name: 'General', exact: true }), settle: 2000 },
      // The page remembers the last tab; start on General, off camera.
      { do: 'click', target: (p) => p.getByRole('radio', { name: 'General', exact: true }), ms: 1, hold: 1500 },
      { do: 'wait', target: (p) => p.getByRole('heading', { name: 'Bug alerts', exact: true }), ms: 300 },
      { do: 'start' },
      { do: 'card', title: 'Set it up once in Settings', subtitle: 'Where alerts go, how bugs are sorted, and how much Mushi Mushi may spend.' },
      { do: 'chapter', title: 'Send a test bug any time', detail: 'It checks the whole path, from the widget to the diagnosis.' },
      { do: 'point', target: (p) => p.getByRole('button', { name: 'Send a test bug', exact: true }), hold: 1800 },
      { do: 'chapter', title: 'Choose where bug alerts go', detail: 'A Slack channel with Triage and Fix buttons, or a simple webhook.' },
      { do: 'point', target: (p) => p.getByRole('heading', { name: 'Bug alerts', exact: true }).locator('xpath=ancestor::*[contains(@class,"rounded")][1]'), hold: 2200 },
      { do: 'chapter', title: 'Tune how bugs are sorted', detail: 'Which AI models run, and how alike two reports must be to become one row.' },
      { do: 'scroll', target: (p) => p.getByRole('heading', { name: 'Bug sorting', exact: true }), block: 'start', hold: 1000 },
      { do: 'point', target: (p) => p.getByRole('heading', { name: 'Grouping similar bugs', exact: true }).locator('xpath=..'), hold: 2200 },
      { do: 'chapter', title: 'Cap what Mushi Mushi can spend', detail: 'A monthly AI budget, an auto-fix limit, fixes per day, and a price above which it asks you first.' },
      { do: 'scroll', target: (p) => p.getByRole('heading', { name: 'Spend limits', exact: true }), block: 'start', hold: 1000 },
      { do: 'point', target: (p) => p.getByRole('heading', { name: 'Monthly AI budget ($)', exact: true }).locator('xpath=..'), hold: 1800 },
      { do: 'point', target: (p) => p.getByRole('heading', { name: /^Ask me before fixes/ }).locator('xpath=..'), hold: 2000 },
      { do: 'end' },
    ],
  },
  {
    // The free Production Check, run from the public home page in a fresh
    // browser. Its one write is the check's start request. The site checked is
    // glot.it, the maker's own public app (named in the README already); an
    // address checked in the last 24 hours shows that report again, and the
    // page says so.
    id: 'free-check',
    title: 'Check your live app free',
    summary: 'Type your live address on the home page and press one button. No sign-up, nothing to install.',
    colorScheme: 'light',
    captionAt: 'top',
    posterAt: 12,
    allowNames: ['glot'],
    allowWrites: [/\/v1\/public\/production-check$/],
    // Answer the site's "Can we count which pages people visit?" with No, so
    // the prompt stays out of the video and the recording is not counted.
    init: "try { const get = Storage.prototype.getItem; Storage.prototype.getItem = function (k) { return String(k).startsWith('mushi_events_consent_') ? 'denied' : get.call(this, k) } } catch {}",
    gif: { width: 800, fps: 6, colors: 64 },
    steps: [
      { do: 'goto', url: `${SITE}/`, ready: '#landing-check-url', settle: 1800 },
      { do: 'start' },
      { do: 'chapter', title: 'Type the address of your live app', detail: 'On the Mushi Mushi home page. No sign-up, and nothing to add to your app.' },
      { do: 'point', target: '.landing-check-box', hold: 900 },
      { do: 'type', target: '#landing-check-url', text: 'kensaur.us/glot-it', delay: 75, hold: 700 },
      { do: 'chapter', title: 'Press Check my app', detail: 'It opens your public pages the way a first visitor does: dead links, missing images, code anyone can read.' },
      { do: 'click', target: '.landing-check-box__button', ring: true, hold: 200 },
      { do: 'wait', target: (p) => p.getByText('Production Check', { exact: true }), fast: 6, ms: 1400 },
      { do: 'chapter', title: 'See what is wrong, most urgent first', detail: 'Each problem says why it matters, in plain words.' },
      { do: 'point', target: (p) => p.locator('h2').filter({ hasText: /\(\d+\)\s*$/ }).first(), hold: 1600 },
      { do: 'point', target: (p) => p.locator('li h3').first(), hold: 1600 },
      { do: 'chapter', title: 'Paste the fix into Lovable, Bolt or your editor', detail: 'Every problem comes with a short prompt. Your AI builder makes the fix.' },
      { do: 'scroll', target: (p) => p.getByText('Paste this into Lovable, Bolt or your AI editor', { exact: true }).first(), block: 'center', hold: 1200 },
      { do: 'point', target: (p) => p.getByText('Paste this into Lovable, Bolt or your AI editor', { exact: true }).first().locator('xpath=following-sibling::p[1]'), hold: 2200 },
      { do: 'point', target: (p) => p.getByRole('button', { name: /^Copy$/ }).first(), hold: 1600 },
      { do: 'end' },
    ],
  },
  {
    // The install wizard. The terminal shows the real output of the published
    // package's dry run (no sign-in, no files written), captured in a
    // throwaway React app with an empty config home just before filming. The
    // real run needs a browser sign-in, so the video narrates that step and
    // ends on the report button in the made-up shop.
    id: 'install-wizard',
    title: 'Add the report button with one command',
    summary: 'Run npx mushi-mushi in your app’s folder. A dry run shows every change first; the real run signs you in once and adds the button.',
    colorScheme: 'dark',
    captionAt: 'top',
    posterAt: 9,
    gif: { width: 800, fps: 6, colors: 64 },
    terminal: {
      files: {
        'package.json': `${JSON.stringify({ name: 'my-app', private: true, type: 'module', scripts: { dev: 'vite', build: 'vite build' }, dependencies: { react: '^19.2.0', 'react-dom': '^19.2.0' }, devDependencies: { '@vitejs/plugin-react': '^5.0.0', vite: '^7.0.0' } }, null, 2)}\n`,
        'index.html': '<!doctype html>\n<div id="root"></div>\n<script type="module" src="/src/main.tsx"></script>\n',
        'src/main.tsx': "import { createRoot } from 'react-dom/client'\nimport App from './App'\n\ncreateRoot(document.getElementById('root')!).render(<App />)\n",
        'src/App.tsx': 'export default function App() {\n  return <h1>My app</h1>\n}\n',
      },
      commands: { dryrun: ['mushi-mushi@latest', '--dry-run'] },
    },
    steps: [
      { do: 'goto', url: 'https://terminal.example/', ready: '#term', settle: 800 },
      { do: 'start' },
      { do: 'chapter', title: 'In your app’s folder, run npx mushi-mushi', detail: 'Add --dry-run the first time to see every change it would make. Nothing is written.' },
      { do: 'act', fn: (p) => p.evaluate(() => window.__term.type('npx mushi-mushi --dry-run')), hold: 500 },
      { do: 'act', fn: (p) => p.evaluate(() => window.__term.run('dryrun')), hold: 600 },
      { do: 'chapter', title: 'Read the plan', detail: 'It found React. It installs one package, writes two settings to .env.local and sends one test report.' },
      { do: 'point', target: '#out-dryrun', hold: 4200 },
      { do: 'chapter', title: 'Run it for real and approve the sign-in once', detail: 'Your browser opens, you approve, and it makes your free project and keys. There is nothing to copy or paste.' },
      { do: 'ring', target: null },
      { do: 'act', fn: (p) => p.evaluate(() => window.__term.type('npx mushi-mushi')), hold: 2600 },
      { do: 'goto', url: 'https://plant-shop.example/', ready: '#total', settle: 300 },
      { do: 'chapter', title: 'The report button is in your app', detail: 'Here in a made-up shop. Your users tap it, write one sentence, and the screen goes with it.' },
      { do: 'wait', target: (p) => widget(p).locator('button.mushi-trigger'), ms: 400 },
      { do: 'point', target: (p) => widget(p).locator('button.mushi-trigger'), hold: 1400 },
      { do: 'click', target: (p) => widget(p).locator('button.mushi-trigger'), ring: true, hold: 2600 },
      { do: 'end' },
    ],
  },
]
