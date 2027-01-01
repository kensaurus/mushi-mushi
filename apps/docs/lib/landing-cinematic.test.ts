/**
 * Smoke: cinematic landing still ships the product sentence from the SSOT.
 * Guards against accidental hero/CTA/nav drift when motion components wrap prose.
 *
 * ADR 0056 (2026-11-11) changed the locked hero pair, the install tab order and
 * the section order: the free check's address box is the one primary action,
 * the install box (Lovable or Bolt first) the one secondary action. The tests
 * below hold that shape; changing it again needs a superseding ADR.
 */
import { PAGE_WAY } from '../components/landing/PageWay'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  LANDING_WHAT_THIS_IS,
  LANDING_HERO,
  LANDING_HERO_START,
  LANDING_INSTALL,
  LANDING_INSTALL_LOVABLE,
  LANDING_CHECK,
  LANDING_HOW_STEPS,
  normalizeCheckUrl,
  LANDING_SAMPLE_LINK,
  LANDING_SETUP_PROMPT,
  LANDING_FIX_PROMPT,
  LANDING_PILLARS,
  LANDING_OPERATOR,
  LANDING_PRICING_STRIP,
  LANDING_WHERE_TO_START,
  LANDING_QUICKSTART_PLATFORMS,
  LANDING_COMPARISON_ROWS,
  LANDING_TRUST_LINKS,
  LANDING_FAQ,
  LANDING_FAQ_GROUPS,
} from './landing-copy'
import { MUSHI_TAGLINE_V2 } from '@mushi-mushi/brand'
import { landingCopy } from './landing-copy-ja'
import { ADMIN_DEMO_BASE } from '../data/admin-screenshots'
import { urlFromSearch } from './production-check'
import { FEATURES, NEED_LABELS } from '../components/FeatureTour'
import { LANDING_FEATURE_IDS } from '../components/landing/LandingFeatures'

const __dirname = dirname(fileURLToPath(import.meta.url))
const DOCS = join(__dirname, '..')
const read = (...rel: string[]) => readFileSync(join(DOCS, ...rel), 'utf8')

describe('landing cinematic copy SSOT', () => {
  it('keeps the eyebrow from repeating the H1 (ADR 0075)', () => {
    expect(LANDING_HERO.eyebrow).toBe('Open source')
    const landing = readFileSync(join(__dirname, '..', 'content', 'index.mdx'), 'utf8')
    expect(landing).toContain('The bug button for apps <em>built with AI.</em>')
  })

  it('says what Mushi Mushi is in one sentence built from the brand ladder', () => {
    const { definition } = LANDING_WHAT_THIS_IS
    expect(definition.startsWith('Mushi Mushi is ')).toBe(true)
    expect(definition.toLowerCase()).toContain('bug button for apps built with ai')
    expect(definition.toLowerCase()).toContain(MUSHI_TAGLINE_V2.promise.toLowerCase())
    expect(definition.split(/[.!?](?:\s|$)/).filter(Boolean)).toHaveLength(1)
    // index.mdx carries it as plain text so the Markdown mirrors keep it.
    const landing = readFileSync(join(__dirname, '..', 'content', 'index.mdx'), 'utf8')
    expect(landing).toContain(`\n${definition}\n`)
  })

  it('keeps the free-plan claim and the setup facts in the hero facts row (ADR 0056)', () => {
    // Free since 2026-11-19: three apps, 300 diagnoses a month (migration 20261119090000).
    expect(LANDING_HERO.facts[0]).toMatch(/free for three apps: 300 diagnoses/i)
    // The time moved to the step it is about (ADR 0150, 2027-01-01).
    expect(LANDING_HOW_STEPS[0]?.you).toContain('About 5 minutes.')
    expect(LANDING_HERO.facts).toContain('No coding needed with Lovable or Bolt')
    const hero = read('components', 'landing', 'CinematicEditorialHero.tsx')
    expect(hero).toContain('LANDING_HERO.facts')
  })

  it('sells the pricing strip by apps watched, with no retired plan names', () => {
    expect(LANDING_PRICING_STRIP.lead).toMatch(/number of apps/)
    expect(read('components', 'landing', 'PricingStrip.tsx')).toContain('apps')
    expect(JSON.stringify(LANDING_FAQ)).not.toMatch(/\bIndie\b|50 diagnoses/)
  })

  it('explains how it works in four steps, each with what you do and what Mushi Mushi does (ADR 0056)', () => {
    expect(LANDING_HOW_STEPS.map((p) => p.name)).toEqual([
      'Add the button',
      'A customer reports a problem',
      'Read what went wrong',
      'Let your AI fix it',
    ])
    expect(LANDING_HOW_STEPS.map((p) => p.glyph)).toEqual(['install', 'report', 'diagnose', 'ship'])
    for (const step of LANDING_HOW_STEPS) {
      expect(step.you.length).toBeGreaterThan(0)
      expect(step.role.length).toBeGreaterThan(0)
    }
    expect(read('components', 'landing', 'DiagnosisScrollStage.tsx')).toContain('LANDING_HOW_STEPS.map')
    // The docs sub-pages' <Pillars> keep the three-card version.
    expect(LANDING_PILLARS.map((p) => p.name)).toEqual(['A user reports it', 'Mushi Mushi explains it', 'Your AI fixes it'])
  })

  it('shows three extra checks, each tagged with what it needs, none promised as free (ADR 0056)', () => {
    expect(LANDING_FEATURE_IDS).toHaveLength(3)
    const shown = LANDING_FEATURE_IDS.map((id) => FEATURES.find((f) => f.id === id))
    expect(shown.every(Boolean)).toBe(true)
    // One of each need: an account to connect, a paid key, a computer of yours.
    expect(new Set(shown.map((f) => f?.kind))).toEqual(new Set(['connect', 'paid-key', 'computer']))
    const cards = read('components', 'landing', 'LandingFeatures.tsx')
    expect(cards).toContain('NEED_LABELS[f.kind]')
    expect(Object.values(NEED_LABELS).join(' ')).not.toMatch(/\bfree\b/i)
    expect(cards.replace(/\/\*[\s\S]*?\*\//g, '')).not.toMatch(/\bfree\b/i)
  })

  it('keeps a clear closing question and a tracked solo CTA to console signup', () => {
    expect(LANDING_OPERATOR.question.length).toBeGreaterThan(0)
    expect(LANDING_OPERATOR.soloCta).toBe('Sign up free →')
    expect(LANDING_OPERATOR.soloHref).toBe(`${ADMIN_DEMO_BASE}/signup?src=landing-closing`)
    expect(LANDING_OPERATOR.soloCtaId).toBe('landing-closing')
  })

  it('keeps enterprise plumbing off the landing: no SSO, audit logs or operator docs (ADR 0052)', () => {
    const closing = read('components', 'landing', 'ClosingCta.tsx')
    const landing = read('content', 'index.mdx')
    for (const text of [JSON.stringify(LANDING_OPERATOR), closing, landing]) {
      expect(text).not.toMatch(/single sign-on|SSO|audit log|docs\/operators/)
    }
    expect(LANDING_PRICING_STRIP.tierIds).toEqual(['free', 'indie', 'pro'])
  })

  it('keeps the funnel ids on the hero links: console signup, Cursor, npx and other editors', () => {
    const { console: signup, cursor, npx, more } = LANDING_HERO_START
    // `landing-hero` stays on signup so the funnel keeps its history.
    expect(signup.id).toBe('landing-hero')
    expect(signup.href).toBe(`${ADMIN_DEMO_BASE}/signup?src=landing-hero`)
    expect(cursor.id).toBe('landing-hero-cursor')
    expect(npx.cmd).toBe('npx mushi-mushi')
    expect(more.href).toBe('/connect')
    expect(new Set([signup.id, cursor.id, npx.id, more.id]).size).toBe(4)
  })

  it('installs from its own box: Lovable or Bolt first, then Claude Code, Cursor or another editor, then three steps (ADR 0056)', () => {
    expect(LANDING_INSTALL.tabs.map((t) => t.id)).toEqual(['lovable', 'claude-code', 'cursor', 'other'])
    // The first tab is the one open on load.
    expect(read('components', 'landing', 'LandingInstallStrip.tsx')).toContain('useState<TabId>(LANDING_INSTALL.tabs[0].id)')
    for (const tab of LANDING_INSTALL.tabs) expect(tab.connect.length).toBeGreaterThan(0)
    // ADR 0027's cycle: connect, a report comes in, a fix you review.
    expect(Object.values(LANDING_INSTALL.steps)).toEqual(['Connect your editor', 'Paste this prompt', 'Fix a real bug'])
    expect(LANDING_INSTALL.fixCheck).toMatch(/You review the change/)
    // The prompt has the AI run the wizard non-interactively (an agent shell
    // cannot answer prompts). That run prints the code and sends a test report itself.
    expect(LANDING_SETUP_PROMPT).toContain('npx mushi-mushi --yes')
    // REGRESSION (docs newcomer test, 2027-01-01): nothing told the AI to add the printed code, and in Next.js
    // the button shows only once app/layout.tsx uses it. `npx mushi-mushi test` would send a
    // second canned report: the setup already sent one.
    for (const prompt of [LANDING_SETUP_PROMPT, landingCopy('ja').LANDING_SETUP_PROMPT, read('content', 'quickstart', 'index.mdx')]) {
      expect(prompt).toContain('app/layout.tsx')
      expect(prompt).toContain('npx mushi-mushi doctor')
      expect(prompt).not.toContain('npx mushi-mushi test')
    }
    expect(LANDING_FIX_PROMPT).toMatch(/latest Mushi Mushi report/)
    // One box, in LandingInstall, once on each page (ADR 0150); the diagnosis page links to its #install.
    expect(read('components', 'landing', 'LandingInstall.tsx').match(/<LandingInstallStrip \/>/g)).toHaveLength(1)
    expect(read('components', 'landing', 'LandingInstall.tsx')).toContain('id="install"')
    for (const page of ['index.mdx', 'ja.mdx']) expect(read('content', page).match(/<LandingInstall[ /]/g), page).toHaveLength(1)
  })

  it('gives Lovable and Bolt a no-terminal path: a script tag pasted through a prompt', () => {
    const tab = LANDING_INSTALL.tabs.find((t) => t.id === 'lovable')
    expect(tab?.label).toBe('Lovable or Bolt')
    // The same loader URL the script-tag quickstart documents.
    const loaderUrl = LANDING_INSTALL_LOVABLE.byHand.line.match(/src="([^"]+)"/)?.[1] ?? ''
    expect(loaderUrl).toMatch(/^https:\/\/cdn\.jsdelivr\.net\/npm\/@mushi-mushi\/web@\d+\/dist\/mushi\.loader\.global\.js$/)
    expect(read('content', 'quickstart', 'web.mdx')).toContain(loaderUrl)
    expect(LANDING_INSTALL_LOVABLE.byHand.line).toContain('data-project="YOUR_PROJECT_ID"')
    // One placeholder name everywhere: the one the console's Script tag tab prints.
    expect(LANDING_INSTALL_LOVABLE.byHand.line).toContain('data-key="YOUR_SDK_KEY"')
    expect(read('..', 'admin', 'src', 'lib', 'sdkSnippets.ts')).toContain("const API_KEY_PLACEHOLDER = 'YOUR_SDK_KEY'")
    const guide = read('content', 'quickstart', 'lovable-bolt.mdx')
    expect(guide).toContain('data-project="YOUR_PROJECT_ID" data-key="YOUR_SDK_KEY"')
    expect(`${guide}${JSON.stringify(LANDING_INSTALL_LOVABLE)}`).not.toContain('YOUR_API_KEY')
    // The step says where to paste it. The line on the page is an example that cannot work: behind a tap,
    // named an example, and never on a Copy button (newcomer test, 2027-01-01).
    expect(LANDING_INSTALL_LOVABLE.steps.setup).toBe('Paste it into the Lovable or Bolt chat')
    expect(LANDING_INSTALL_LOVABLE.byHand.lead).toContain('This is an example')
    const box = read('components', 'landing', 'LandingInstallStrip.tsx')
    expect(box).toMatch(/<summary>\{L\.byHand\.label\}<\/summary>[\s\S]*?\{L\.byHand\.line\}<\/pre>\s*<\/details>/)
    expect(box.match(/byHand\.line/g)).toHaveLength(1)
    expect(LANDING_HERO_START.console.label).toBe('Sign up free to get your line')
    // The message people paste asks for every page: Lovable's new projects are not one index.html.
    for (const [file, ask] of [
      ['content/quickstart/lovable-bolt.mdx', 'to the <head> of every page of this app'],
      ['../admin/src/lib/hostingEnvHint.ts', 'to the <head> of every page of this app'],
      ['content/ja.mdx', 'このアプリのすべてのページの <head> に'],
    ]) expect(read(file!), file).toContain(ask)
    // No terminal step: Lovable and Bolt have none. No code before the tap.
    const { byHand: _, ...shown } = LANDING_INSTALL_LOVABLE
    expect(JSON.stringify(shown)).not.toMatch(/\bnpx\b|\bnpm (?:i|install)\b|terminal|<script|<head>|index\.html/)
    expect(LANDING_INSTALL_LOVABLE.guide.href).toBe('/quickstart/lovable-bolt')
    expect(existsSync(join(DOCS, 'content', 'quickstart', 'lovable-bolt.mdx'))).toBe(true)
    // The connector guide is launch-connector's page (feat/launch-connector).
    expect(LANDING_INSTALL_LOVABLE.connector.href).toBe('/quickstart/lovable-mcp')
    // Its first step is the console signup, which keeps the `landing-hero` funnel id.
    expect(read('components', 'landing', 'LandingInstallStrip.tsx')).toContain('LANDING_HERO_START.console.href')
  })

  it('leads with the shortest line of the brand ladder, and says "likely" (ADR 0075, 0150)', () => {
    expect(MUSHI_TAGLINE_V2.micro).toContain('the cause')
    expect(LANDING_HERO.lead).toBe(MUSHI_TAGLINE_V2.micro.replace('the cause', 'the likely cause'))
    expect(LANDING_HERO.lead).toMatch(/taps it/)
    // One idea on the first screen: nothing only a programmer knows.
    for (const lang of ['en', 'ja'] as const) {
      const { lead, facts } = landingCopy(lang).LANDING_HERO
      expect([lead, ...facts].join(' ')).not.toMatch(/console|network|prompt|コンソール|通信ログ|プロンプト/i)
      expect(facts).toHaveLength(2)
    }
    // What a connected repo adds stands once on the page, in both languages.
    expect(read('content', 'index.mdx')).toContain('**Connect your GitHub repo and it names the file and line.**')
    expect(read('content', 'ja.mdx')).toContain('**GitHub のリポジトリをつなぐと、ファイル名と行番号まで出ます。**')
  })

  it('has one action in the hero, the setup button or the free check box; the install box comes after the diagnosis (ADR 0056, 0150)', () => {
    const hero = read('components', 'landing', 'CinematicEditorialHero.tsx')
    expect(hero.match(/<LandingHeroAction \/>/g)).toHaveLength(1)
    expect(hero).not.toContain('<LandingCheckBox')
    expect(hero).not.toContain('<LandingInstall')
    // No links of the hero's own compete with it.
    expect(hero).not.toMatch(/<Link\s/)
    expect(hero).not.toMatch(/<a\s/)
    expect(hero).not.toContain('LANDING_HERO_START')
    // The check box: "Check your live app free", no sign-up, started on submit
    // with the hero's funnel id, then the report opens on /check.
    const box = read('components', 'landing', 'LandingCheckBox.tsx')
    expect(LANDING_CHECK.heading).toBe('Check your live app free')
    expect(LANDING_CHECK.note).toMatch(/No sign-up, nothing to install/)
    expect(LANDING_CHECK.src).toBe('landing-hero')
    expect(LANDING_CHECK.id).toBe('landing-check')
    expect(box).toContain('startCheck({ url, src: LANDING_CHECK.src })')
    expect(box).toContain('data-mushi-cta={LANDING_CHECK.id}')
    expect(box).toContain('/check?id=')
    // One form, one button; no link out of the box.
    expect(box.match(/<form\s/g)).toHaveLength(1)
    expect(box.match(/<button\s/g)).toHaveLength(1)
    expect(box).not.toMatch(/<Link\s|<a\s/)
    // A text input: type="url" would reject "my-app.com".
    expect(box).toContain('inputMode="url"')
    expect(box).not.toContain('type="url"')
    expect(existsSync(join(DOCS, 'app', 'check', 'page.tsx'))).toBe(true)
    // The sample stays one scroll down, in How it works.
    expect(read('components', 'landing', 'DiagnosisScrollStage.tsx')).toContain('LANDING_SAMPLE_LINK.href')
    expect(LANDING_SAMPLE_LINK.href).toBe('/demo/diagnosis')
    expect(LANDING_SAMPLE_LINK.label).toMatch(/sample/i)
    expect(existsSync(join(DOCS, 'content', 'demo', 'diagnosis.mdx'))).toBe(true)
  })

  it('tells one bug in the hero as a drawing, and films the real button in the steps (2026-12-25)', () => {
    const hero = read('components', 'landing', 'CinematicEditorialHero.tsx')
    const visual = read('components', 'landing', 'LandingHeroVisual.tsx')
    const stage = read('components', 'landing', 'HeroStoryStage.tsx')
    const steps = read('components', 'landing', 'DiagnosisScrollStage.tsx')
    const clip = read('components', 'landing', 'LandingButtonClip.tsx')
    const css = read('app', 'globals.css')
    const look = read('app', 'landing.css')
    expect(hero).toContain('<LandingHeroVisual lang={lang} />')
    // The eyebrow keeps its dot stamp: the navbar mark and the figure are enough.
    expect(hero).toContain('docs-editorial-hero__stamp landing-hanko')
    // The words are there at the first paint, not after the script.
    expect(hero.replace(/\/\*[\s\S]*?\*\//g, '')).not.toMatch(/'use client'|motion\/react|opacity/)
    // The header is drawn before the browser reads the hero, so its rules wait for a mark in <head>, not for the hero.
    expect(hero).toContain('<meta name="mushi-landing" content="" />')
    expect(look + read('app', 'globals.css')).not.toMatch(/(?:body|html):has\(\.landing-/)
    // The drawn button is the widget's own tag, with the words on the filmed button.
    expect(look).toMatch(/\.hero-story__report \{[^}]*background: #fff;[^}]*box-shadow: inset 0 -0\.22em 0 #000;/)
    const journeys = readFileSync(join(DOCS, '..', '..', 'scripts', 'docs-walkthroughs', 'journeys.mjs'), 'utf8')
    for (const lang of ['en', 'ja'] as const) {
      expect(journeys).toContain(`button: '${landingCopy(lang).LANDING_HERO_STORY.shop.report}'`)
    }
    // One picture with one sentence for a screen reader, and no second action in the hero.
    expect(visual).toContain('role="img" aria-label={S.summary}')
    expect(visual + stage).not.toMatch(/<Link\s|<a\s|<button\s|<video/)
    // Kenji looks at the bug through his magnifier.
    expect(visual).toContain("from '../../assets/mascot/mascot-magnify.webp'")
    // The shop is made up, and the page says so in both languages.
    expect(visual).toContain('<figcaption>{S.caption}</figcaption>')
    expect(landingCopy('en').LANDING_HERO_STORY.caption).toMatch(/made-up shop/)
    expect(landingCopy('ja').LANDING_HERO_STORY.caption).toContain('架空')
    // It names no file, line or cause: one we wrote ourselves would pass for a real answer.
    for (const lang of ['en', 'ja'] as const) expect(JSON.stringify(landingCopy(lang).LANDING_HERO_STORY)).not.toMatch(/\.tsx?\b/)
    // Wide screens load his picture early; phones, where it is under the words, do not.
    expect(visual).toMatch(/media="\(min-width: 1200px\)" fetchPriority="high"/)
    expect(visual).toMatch(/<img [^>]*fetchPriority="low"/)
    // It plays once, never under reduced motion, and only transform and opacity move (docs/MOTION.md).
    const animations = [...look.matchAll(/animation: hero-story-[^;]*;/g)].map((m) => m[0])
    expect(animations).toHaveLength(8)
    for (const a of animations) {
      expect(a).not.toMatch(/infinite/)
      const [length, delay] = [...a.matchAll(/(\d+)ms/g)].map((m) => Number(m[1]))
      expect(length! + delay!, a).toBeLessThan(5000)
    }
    expect(look.slice(0, look.indexOf('animation: hero-story-')).lastIndexOf('prefers-reduced-motion: no-preference')).toBeGreaterThan(0)
    for (const [, body] of look.matchAll(/@keyframes hero-story-[\w-]+ \{([\s\S]*?)\n\}/g)) {
      expect(body!.replace(/opacity|transform/g, '')).not.toMatch(/[a-z-]+: /)
    }
    // The film is on the page at every width, and the hero has the drawing: a visitor can always
    // see the real button work.
    expect(steps).toContain('<LandingButtonClip />')
    expect(clip).not.toMatch(/data-place|matchMedia|max-width|min-width/)
    for (const [, selector, body] of (css + look).matchAll(/([^{}]*landing-(?:button-clip|diagnosis-with-film)[^{}]*)\{([^{}]*)\}/g)) {
      expect(body, selector).not.toMatch(/display: none|visibility: hidden/)
    }
    // It costs nothing until it comes near.
    expect(clip).toContain('loading="lazy"')
    expect(clip).toMatch(/\{near \? \(\s*<video/)
    expect(clip.match(/<button\s/g)).toHaveLength(1)
  })

  it('films the clip in each language and says the shop is made up', () => {
    const clips = JSON.parse(read('data', 'walkthroughs.generated.json')) as Record<string, { video: string; poster: string; duration: number }>
    for (const id of ['button-tap-en', 'button-tap-ja']) {
      const c = clips[id]!
      expect(c.duration, id).toBeGreaterThanOrEqual(10)
      expect(c.duration, id).toBeLessThanOrEqual(20)
      for (const file of [c.video, c.poster]) expect(existsSync(join(DOCS, 'public', file.split('?')[0]!)), file).toBe(true)
    }
    expect(landingCopy('en').UI.clipCaption).toMatch(/made-up shop/)
    expect(landingCopy('ja').UI.clipCaption).toContain('架空')
  })

  it('keeps the honest numbers on /proof, linked from the landing (owner, 2026-11-14)', () => {
    const landing = read('content', 'index.mdx')
    const proof = read('app', 'proof', 'ProofClient.tsx')
    const moved = [/Most won't/, /about 98%/, /two started from a person/, /still its main user/]
    for (const line of moved) {
      expect(landing).not.toMatch(line)
    }
    for (const line of [/won&apos;t report it/, /about 98% of the bugs/, /two started from a person&apos;s report/, /still its main user/]) {
      expect(proof).toMatch(line)
    }
    expect(landing).toContain('](/proof)')
    expect(landing).toContain('/check?src=landing-customers')
  })

  it('groups the FAQ, no coding first, and answers "what does it collect" and "how do I remove it"', () => {
    expect(LANDING_FAQ_GROUPS.map((g) => g.label)).toEqual(['No coding', 'Developers'])
    for (const item of LANDING_FAQ) expect(['no-code', 'developers']).toContain(item.group)
    const noCode = LANDING_FAQ.filter((i) => i.group === 'no-code').map((i) => i.q)
    expect(noCode[0]).toBe('Do I need to know how to code?')
    const collect = LANDING_FAQ.find((i) => i.q === 'What does it collect from my users?')
    const remove = LANDING_FAQ.find((i) => i.q === 'How do I remove it?')
    expect(collect?.group).toBe('no-code')
    expect(remove?.group).toBe('no-code')
    // Each links the guide section that has the detail, and that section exists.
    const guide = read('content', 'quickstart', 'lovable-bolt.mdx')
    expect(collect?.more?.href).toBe('/quickstart/lovable-bolt#what-it-collects-from-your-users')
    expect(remove?.more?.href).toBe('/quickstart/lovable-bolt#how-to-remove-it')
    expect(guide).toContain('## What it collects from your users')
    expect(guide).toContain('## How to remove it')
    // True of the code: Free keeps reports 30 days (_shared/plans.ts), and the
    // screenshot blacks out password and card boxes (ALWAYS_PRIVATE in capture/private.ts, which
    // the screenshot code uses as ALWAYS_REDACT_SELECTORS).
    expect(collect?.a).toMatch(/deleted after 30 days/)
    expect(read('..', '..', 'packages', 'server', 'supabase', 'functions', '_shared', 'plans.ts')).toMatch(/max_projects: 3,\s+retention_days: 30,/)
    expect(read('..', '..', 'packages', 'web', 'src', 'capture', 'private.ts')).toContain('ALWAYS_PRIVATE = `input[type="password"],input[autocomplete^="cc-"]')
    expect(read('..', '..', 'packages', 'web', 'src', 'capture', 'screenshot.ts')).toContain("ALWAYS_PRIVATE as ALWAYS_REDACT_SELECTORS } from './private'")
    // The structured data is still one flat list of every question, grouped only on screen.
    const faq = read('components', 'landing', 'LandingFaq.tsx')
    expect(faq).toContain('<JsonLd data={faqJsonLd(shown)} />')
    expect(faq).toContain('LANDING_FAQ_GROUPS.flatMap')
    // A no-code reader is not told it only works in a code editor.
    expect(noCode[0] && LANDING_FAQ[0]?.a).toMatch(/Lovable or Bolt/)
  })

  it('tells who makes it once, and keeps "who it is for" one click away (2026-12-25)', () => {
    for (const [page, heading] of [['index.mdx', 'Who makes it'], ['ja.mdx', '作っている人']] as const) {
      const mdx = read('content', page)
      expect(mdx.match(new RegExp(`^## ${heading}$`, 'gm')), page).toHaveLength(1)
      expect(mdx, page).toContain('](/who-its-for)')
      expect(mdx, page).toContain('](/proof)')
      for (const href of ['/use-cases/no-code-founder', '/use-cases/agency-client-apps', '/use-cases/mobile-app']) expect(mdx, page).toContain(`](${href})`)
    }
  })

  it('turns what a visitor types into an address /check accepts', () => {
    expect(normalizeCheckUrl('my-app.com')).toBe('https://my-app.com')
    expect(normalizeCheckUrl('  https://my-app.lovable.app/  ')).toBe('https://my-app.lovable.app/')
    expect(normalizeCheckUrl('http://my-app.com')).toBe('http://my-app.com')
    expect(normalizeCheckUrl('')).toBeNull()
    expect(normalizeCheckUrl('not a site')).toBeNull()
    expect(normalizeCheckUrl('javascript:alert(1)')).toBeNull()
    expect(normalizeCheckUrl('ftp://my-app.com')).toBeNull()
    // Whatever it returns, the check page's own parser takes it.
    const url = normalizeCheckUrl('my-app.com') ?? ''
    expect(urlFromSearch(`?url=${encodeURIComponent(url)}`)).toBe(url)
  })

  it('shows a diagnosis right after the hero, in both languages, and never inside it (ADR 0150)', () => {
    for (const page of ['index.mdx', 'ja.mdx']) {
      const blocks = [...read('content', page).matchAll(/^<(\w+)/gm)].map((m) => m[1]).filter((b) => /^(Cinematic|SampleDiagnosis|LandingInstall|DiagnosisScroll)/.test(b))
      expect(blocks, page).toEqual(['CinematicEditorialHero', 'SampleDiagnosisCard', 'LandingInstall', 'DiagnosisScrollStage'])
      // A closing action, then only the links to the rest.
      expect(read('content', page).indexOf('<ClosingCta'), page).toBeLessThan(read('content', page).indexOf('className="landing-more"'))
    }
    expect(read('components', 'landing', 'CinematicEditorialHero.tsx')).not.toContain('SampleDiagnosisCard')
  })

  it('orders both landings by a visitor\'s questions (ADR 0164, amending 0056 and 0150)', () => {
    for (const [page, customers, takes, data, who] of [
      ['index.mdx', '## Will my customers actually report bugs?', '## What it takes', "Your customers' data: ", '## Who makes it'],
      ['ja.mdx', '## ユーザーは、本当にバグを報告してくれる？', '## 必要なもの', '報告に入るデータについて：', '## 作っている人'],
    ] as const) {
      const landing = read('content', page)
      const order = [
        '<CinematicEditorialHero', '<SampleDiagnosisCard', '<LandingInstall', '<LandingStory', '<DiagnosisScrollStage', customers, '<Walkthrough id="bug-to-fix"',
        '<LandingBeforeAfter', '<LandingPromise', '<LandingFeatures', takes, '<LandingPlugIn', '<OssTrustStrip', '<PricingStrip', data, who, '<LandingFaq', '<ClosingCta',
      ]
      const at = order.map((s) => landing.indexOf(s))
      expect(order.filter((_, i) => at[i]! < 0), page).toEqual([])
      expect(at, page).toEqual([...at].sort((a, b) => a - b))
    }
  })

  it('draws one line through the page: it falls under the hero, climbs piece by piece, ends level in the seal (ADR 0164)', () => {
    for (const page of ['index.mdx', 'ja.mdx']) {
      expect([...read('content', page).matchAll(/<PageWay part="(\w+)"/g)].map((m) => m[1]), page).toEqual(['fall', 'low', 'up1', 'up2', 'up3'])
    }
    // Each piece enters where the one before it left.
    const ends = Object.values(PAGE_WAY).map(({ way }) => {
      const ys = [...way.matchAll(/[\d.]+/g)].map(Number)
      return [ys[1]!, Number(/ ([\d.]+) H1000$/.exec(way)?.[1] ?? ys[1])]
    })
    for (let i = 1; i < ends.length; i++) expect(ends[i]![0], Object.keys(PAGE_WAY)[i]).toBe(ends[i - 1]![1])
    expect(ends.at(-1)).toEqual([ends[0]![0], ends[0]![0]])
    expect(read('components', 'landing', 'ClosingCta.tsx')).toContain('<PageWay part="home" />')
    // The line is a still drawing; the bug's walk needs both a browser that can and a reader who has not said no.
    const look = read('app', 'landing.css')
    expect(look.match(/animation-timeline: view\(\);/g)).toHaveLength(2)
    expect(look).toMatch(/@supports \(animation-timeline: view\(\)\) \{\s+@media \(prefers-reduced-motion: no-preference\) \{\s+\.page-way__bug/)
    expect(read('components', 'landing', 'PageWay.tsx')).not.toMatch(/'use client'|useEffect|addEventListener/)
  })

  it('keeps the other jobs off the landing but one click away (ADR 0052)', () => {
    const landing = read('content', 'index.mdx')
    for (const gone of ['<LoopPipeline', '<MediatorMap', '<WhereToStartGrid', '<QuickstartGrid', '<ComparisonScrub', '<DocsMediaShowcase', 'Spend less on CI', 'voice']) {
      expect(landing).not.toContain(gone)
    }
    // Each moved block lives on a docs page the "More" line links to.
    const homes: Array<[string, string[], string]> = [
      ['/concepts/closed-loop', ['content', 'concepts', 'closed-loop.mdx'], '<LoopPipeline'],
      ['/plugins', ['content', 'plugins', 'index.mdx'], '<MediatorMap'],
      ['/quickstart', ['content', 'quickstart', 'index.mdx'], '<WhereToStartGrid'],
      ['/quickstart', ['content', 'quickstart', 'index.mdx'], '<QuickstartGrid'],
      ['/admin', ['content', 'admin', 'index.mdx'], '<DocsMediaShowcase'],
    ]
    for (const [href, file, block] of homes) {
      expect(landing).toContain(`](${href})`)
      expect(read(...file)).toContain(block)
    }
    expect(read('content', 'admin', 'ci.mdx')).toContain('## Spend less on CI')
    expect(read('content', 'use-cases', 'sentry-alternative.mdx')).toContain('<ComparisonScrub>')
  })

  it('tags the console card as a tracked CTA with a src param', () => {
    const console = LANDING_WHERE_TO_START.find((c) => c.ctaId === 'landing-console')
    expect(console?.href).toBe(`${ADMIN_DEMO_BASE}/onboarding?src=landing-console`)
  })

  it('keeps both start paths — intent picker plus platform quickstarts', () => {
    expect(LANDING_WHERE_TO_START.length).toBeGreaterThanOrEqual(3)
    expect(LANDING_QUICKSTART_PLATFORMS.length).toBeGreaterThanOrEqual(4)
    expect(LANDING_QUICKSTART_PLATFORMS[0]?.href).toBe('/quickstart/incident-loop')
  })

  it('keeps the full Sentry comparison matrix (not over-trimmed)', () => {
    expect(LANDING_COMPARISON_ROWS.length).toBeGreaterThanOrEqual(6)
  })

  it('links trust chips to real destinations', () => {
    expect(LANDING_TRUST_LINKS.some((t) => {
      try { return new URL(t.href).hostname === 'github.com' } catch { return false }
    })).toBe(true)
    expect(LANDING_TRUST_LINKS.some((t) => t.href === '/self-hosting')).toBe(true)
  })
})

describe('landing motion integrity (no scroll hijack)', () => {
  it('does not ship Lenis / LandingMotionRoot / gsap in docs package.json', async () => {
    const pkg = await import('../package.json')
    const deps = {
      ...pkg.default.dependencies,
      ...pkg.default.devDependencies,
    } as Record<string, string | undefined>
    expect(deps.gsap).toBeUndefined()
    expect(deps.lenis).toBeUndefined()
    expect(deps.motion).toBeDefined()
  })

  it('landing MDX omits LandingMotionRoot', async () => {
    const { readFileSync } = await import('node:fs')
    const { fileURLToPath } = await import('node:url')
    const { dirname, join } = await import('node:path')
    const here = dirname(fileURLToPath(import.meta.url))
    const mdx = readFileSync(join(here, '../content/index.mdx'), 'utf8')
    expect(mdx).not.toMatch(/LandingMotionRoot/)
    expect(mdx).toMatch(/CinematicEditorialHero/)
  })
})
