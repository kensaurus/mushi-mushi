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

/** Text swapped out of every page before it is filmed. In order: the address goes before the names it may hold. */
export const PRIVACY = [
  ...(process.env.TEST_USER_EMAIL ? [[process.env.TEST_USER_EMAIL, 'you@example.com']] : []),
  ['solo-boss-cloud', 'my-other-app'],
  ['kensaurus/mushi-mushi', 'my-team/mushi-mushi'],
  ['Kenji', 'Guide'], // the name beside the figure on a page; before the team, which is written small
  ['kenji', 'my-team'], // the team over the menu
  ['overseas-ci', 'my-computer'],
]

/**
 * Answers the public site's "Can we count which pages people visit?" with No, so the prompt stays out of the
 * video and the recording is not counted.
 */
const NO_COUNTING = "try { const get = Storage.prototype.getItem; Storage.prototype.getItem = function (k) { return String(k).startsWith('mushi_events_consent_') ? 'denied' : get.call(this, k) } } catch {}"

/**
 * Runs in every console page before it is filmed: what a word swap cannot do. It hides people's photos and
 * the Supervision line under the Fixes list, and writes "ME" for the initials in the account corner.
 */
const CONSOLE_INIT = `${NO_COUNTING}
;(() => {
  const css = 'img[src*="googleusercontent.com"], img[src*="gravatar.com"], img[src*="avatars.githubusercontent.com"] { visibility: hidden !important } [data-testid="fixes-supervision-line"] { display: none !important }'
  const tidy = () => {
    if (!document.getElementById('wt-privacy')) {
      const style = document.createElement('style')
      style.id = 'wt-privacy'
      style.textContent = css
      document.documentElement.appendChild(style)
    }
    for (const el of document.querySelectorAll('[data-initials]:not([data-initials="ME"])')) el.setAttribute('data-initials', 'ME')
  }
  const start = () => {
    tidy()
    new MutationObserver(tidy).observe(document.body, { subtree: true, childList: true, characterData: true })
  }
  if (document.body) start()
  else document.addEventListener('DOMContentLoaded', start)
})()`

/**
 * Names of the owner's other apps, and the words that go with an open security
 * problem. The recorder fails a run if any of them is visible in a frame, so
 * neither reaches a public video. Matched case-insensitively against the text
 * on screen.
 */
export const DENYLIST = ['glot', 'tsumagoi', 'yen-yen', 'yenyen', 'solo-boss', 'solo:', 'help her', 'help-her', 'wanting-mind', 'wanting mind', 'lets-talk', 'sbc', 'mushimushi.dev', '@kensaur.us', 'security finding', 'supabase advisor', 'security definer', 'security hole']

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
    // list shows whatever is broken in Mushi Mushi's own app that day. Beside a
    // list the bug needs a wide window; at this width it has the page to itself.
    id: 'bug-to-fix',
    title: 'From a bug report to a merged fix',
    summary: 'A real bug from Mushi Mushi’s own console: the plain-English diagnosis, the pull request that fixed it, and the fix prompt for your editor.',
    requiresSignIn: true,
    signInCheckUrl: `${ADMIN}/reports/${REAL_BUG}?project=${APP}`,
    init: CONSOLE_INIT,
    view: { width: 1160, height: 725 },
    colorScheme: 'light',
    posterAt: 13,
    gif: { width: 900, fps: 8, colors: 128, speed: 1.5, from: 4 },
    steps: [
      { do: 'goto', url: `${ADMIN}/reports/${REAL_BUG}?project=${APP}`, ready: (p) => p.getByText('Why it breaks', { exact: true }), settle: 2500 },
      { do: 'start' },
      { do: 'card', title: 'Mushi Mushi tells you why it broke', subtitle: 'A real bug from Mushi Mushi’s own app, from the report to the merged fix.' },
      { do: 'chapter', title: 'Read the bug in plain English', detail: 'One line says what is wrong: the switcher says “All apps”, the page shows only one.' },
      { do: 'point', target: (p) => p.getByRole('heading', { name: /App switcher says "All apps"/ }), hold: 2200 },
      { do: 'chapter', title: 'See why it broke', detail: 'The diagnosis names the cause. It read 5 files of the repo to get there.' },
      { do: 'scroll', target: (p) => p.getByText(/^ProjectSwitcher derives its label/), block: 'center', hold: 900 },
      { do: 'point', target: (p) => p.getByText(/^ProjectSwitcher derives its label/), hold: 3400 },
      { do: 'chapter', title: 'See how to fix it, and how to check', detail: 'A suggested fix, then the steps that show the bug.' },
      { do: 'scroll', target: (p) => p.getByText(/^Introduce a shared 'effective scope'/), block: 'center', hold: 900 },
      { do: 'point', target: (p) => p.getByText(/^Introduce a shared 'effective scope'/), hold: 2600 },
      { do: 'scroll', target: (p) => p.getByText('How to reproduce', { exact: true }), block: 'center', hold: 900 },
      { do: 'point', target: (p) => p.getByText(/^Navigate to \/dashboard/), hold: 1800 },
      { do: 'chapter', title: 'Let an agent open the pull request', detail: 'A fix agent wrote this one: 4 files, 53 lines, merged. The pull request is public.' },
      { do: 'scroll', target: (p) => p.getByRole('link', { name: /^PR #689/ }).first(), block: 'center', hold: 1000 },
      { do: 'point', target: (p) => p.getByRole('link', { name: /^PR #689/ }).first(), hold: 2600 },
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
    summary: 'Pick your editor, add Mushi Mushi, then ask it to fix the latest bug.',
    requiresSignIn: true,
    signInCheckUrl: `${ADMIN}/connect?project=${APP}`,
    init: CONSOLE_INIT,
    posterAt: 6,
    steps: [
      // #connect-studio opens the editor step. This app has an editor already, so the list is behind "Add another editor".
      { do: 'goto', url: `${ADMIN}/connect?project=${APP}#connect-studio`, ready: (p) => p.getByRole('button', { name: 'Add another editor' }), settle: 2000 },
      { do: 'click', target: (p) => p.getByRole('button', { name: 'Add another editor' }), ms: 1, hold: 800 },
      // The page remembers the last editor picked; start from Claude Code, off camera.
      { do: 'click', target: (p) => p.getByRole('radio', { name: 'Claude Code', exact: true }), ms: 1, hold: 800 },
      { do: 'wait', target: (p) => p.getByRole('button', { name: 'Show Claude Code command' }), ms: 300 },
      { do: 'start' },
      { do: 'card', title: 'Connect your AI editor', subtitle: 'Open Settings, then Connect. Step 2 is your editor.' },
      { do: 'chapter', title: 'Pick the editor you use', detail: 'Cursor, VS Code and Claude Code are first. Eight more are under Other editors.' },
      { do: 'point', target: (p) => p.getByRole('radio', { name: 'Claude Code', exact: true }), hold: 1600 },
      { do: 'point', target: (p) => p.getByRole('button', { name: /^Other editors/ }), hold: 1600 },
      { do: 'chapter', title: 'Add Mushi Mushi to it', detail: 'For Claude Code it is one terminal command. Then you sign in from Claude Code. There is no key to copy.' },
      { do: 'point', target: (p) => p.getByRole('button', { name: 'Show Claude Code command' }), hold: 2600 },
      { do: 'chapter', title: 'Then ask your editor for the fix', detail: '“Get the latest Mushi Mushi bug and fix it.” Your editor reads the diagnosis and the fix prompt for you.' },
      { do: 'ring', target: null },
      { do: 'wait', ms: 2800 },
      { do: 'chapter', title: 'Prefer the terminal? Use the CLI', detail: 'Three commands to copy: install it, log in, and connect your editor.' },
      { do: 'click', target: (p) => p.getByRole('button', { name: 'Use the CLI or skills instead' }), hold: 600 },
      { do: 'scroll', target: (p) => p.getByRole('button', { name: 'Hide the CLI and skills' }), block: 'start', hold: 900 },
      { do: 'point', target: (p) => p.getByRole('radio', { name: 'CLI', exact: true }), hold: 2600 },
      { do: 'end' },
    ],
  },
  {
    id: 'fixes-queue',
    // Stays on the Queue tab.
    title: 'Every repair in one list',
    summary: 'The Fixes page shows what needs you, what is live, and the pull request behind each fix.',
    requiresSignIn: true,
    signInCheckUrl: `${ADMIN}/fixes?project=${APP}`,
    init: CONSOLE_INIT,
    posterAt: 15,
    steps: [
      { do: 'goto', url: `${ADMIN}/fixes?project=${APP}`, ready: (p) => p.getByTestId('fixes-queue-row').first(), settle: 2500 },
      { do: 'start' },
      { do: 'card', title: 'Every repair in one list', subtitle: 'Open Fixes: what waits for you, what is being written, and what is done.' },
      { do: 'chapter', title: 'One line says where your bugs are', detail: 'Open, being fixed, live, confirmed. Each number opens its list.' },
      { do: 'point', target: (p) => p.getByTestId('step-line'), hold: 2200 },
      { do: 'chapter', title: 'What needs you is on top', detail: 'A fix that waits for your decision shows here. Today there is none.' },
      { do: 'point', target: (p) => p.getByText('Nothing needs you right now', { exact: true }), hold: 2200 },
      { do: 'chapter', title: 'Below it, the bugs a fix shipped for', detail: 'Each row says what was wrong and how long ago the fix went live.' },
      { do: 'point', target: (p) => p.getByTestId('fixes-queue-row').first(), hold: 2400 },
      { do: 'chapter', title: 'The pull request is beside the list', detail: 'The picture shows how far the bug got. Below it are the pull request and the full report.' },
      { do: 'scroll', target: (p) => p.getByTestId('fix-pane-pr'), block: 'center', hold: 900 },
      { do: 'point', target: (p) => p.getByTestId('fix-pane-pr'), hold: 2000 },
      { do: 'point', target: (p) => p.getByTestId('fix-pane-open-bug'), hold: 1800 },
      { do: 'end' },
    ],
  },
  {
    id: 'connect-tools',
    title: 'Connect the tools you already use',
    summary: 'GitHub for fix pull requests, Slack, Discord or Teams for alerts, Sentry for errors: one Integrations page.',
    requiresSignIn: true,
    signInCheckUrl: `${ADMIN}/integrations/config?project=${APP}`,
    init: CONSOLE_INIT,
    posterAt: 5,
    steps: [
      { do: 'goto', url: `${ADMIN}/integrations/config?project=${APP}`, ready: (p) => p.getByTestId('integration-tile-github'), settle: 2500 },
      { do: 'start' },
      { do: 'card', title: 'Connect the tools you already use', subtitle: 'Open Settings, then Integrations. Mushi Mushi needs GitHub; the rest are optional.' },
      { do: 'chapter', title: 'GitHub is the one Mushi Mushi needs', detail: 'Fixes arrive as pull requests on your repo. The green bars are the last checks: this link works.' },
      { do: 'point', target: (p) => p.getByTestId('integration-tile-github'), hold: 2400 },
      { do: 'chapter', title: 'Get alerts where you already are', detail: 'Slack, Discord or Teams. One channel is enough.' },
      { do: 'point', target: (p) => p.getByTestId('integration-tile-slack'), hold: 1800 },
      { do: 'chapter', title: 'Bring in the errors you already catch', detail: 'Errors from Sentry arrive in the same list as your bugs.' },
      { do: 'scroll', target: (p) => p.getByTestId('integration-tile-sentry'), block: 'center', hold: 900 },
      { do: 'point', target: (p) => p.getByTestId('integration-tile-sentry'), hold: 2400 },
      { do: 'chapter', title: 'Choose which events send an alert', detail: 'A new bug, a fix that opened, a fix that merged. Each event that is on goes to every connected channel.' },
      { do: 'scroll', target: (p) => p.getByText('Alert events', { exact: true }), block: 'start', hold: 1000 },
      { do: 'point', target: (p) => p.getByText('New bug sorted', { exact: true }), hold: 1600 },
      { do: 'point', target: (p) => p.getByText('Fix merged', { exact: true }), hold: 1800 },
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
    init: NO_COUNTING,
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
    summary: 'Run npx mushi-mushi in your app’s folder. A dry run shows every change first; the real run signs you in once and writes your settings.',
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
