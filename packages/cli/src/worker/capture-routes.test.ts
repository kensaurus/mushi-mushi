import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ANIMATION_SCALES, clearSystemDialogs, stillDumper, walkLinks, type LinkPage } from './capture-links.js'
import { BLANK_SCREEN_REASON, deepLinkPath, deepLinkUrl, expoRouterRoutes, NOT_CHECKED_FILE, parseLinkSchemes, pickLinkScheme, routeLabel, screenSignature, systemDialogIn, systemDialogReason, withAppRoutes } from './capture-routes.js'
import { expoRouterRoutesIn } from './capture.js'
import { uiautomatorXml } from './capture-protocol.js'

// `adb shell dumpsys package app.yenyen`, the parts that name its intent filters (an Expo app: its scheme, its
// package name, the development launcher's scheme, a sign-in return address and the web).
const DUMPSYS = [
  'Activity Resolver Table:',
  '  Schemes:',
  '      exp+yen-yen:',
  '        5d1e2a0 app.yenyen/.MainActivity filter 3b7c9d1',
  '          Action: "android.intent.action.VIEW"',
  '          Category: "android.intent.category.DEFAULT"',
  '          Category: "android.intent.category.BROWSABLE"',
  '          Scheme: "exp+yen-yen"',
  '      yenyen:',
  '        5d1e2a0 app.yenyen/.MainActivity filter 9a0b1c2',
  '          Action: "android.intent.action.VIEW"',
  '          Scheme: "app.yenyen"',
  '          Scheme: "yenyen"',
  '      com.googleusercontent.apps.123-abc:',
  '          Scheme: "com.googleusercontent.apps.123-abc"',
  '      https:',
  '          Scheme: "https"',
  '',
  'Packages:',
  '  Package [app.yenyen] (4f2c1e0):',
  '    versionCode=10 minSdk=24 targetSdk=35',
  '    versionName=1.0.0',
].join('\r\n')

describe("an app's link scheme (ADR 0113)", () => {
  it("reads the schemes the installed app answers, and picks the app's own short one", () => {
    expect(parseLinkSchemes(DUMPSYS)).toEqual(['exp+yen-yen', 'app.yenyen', 'yenyen', 'com.googleusercontent.apps.123-abc'])
    expect(pickLinkScheme(parseLinkSchemes(DUMPSYS))).toBe('yenyen')
    // Only the package name: it still opens the app's routes.
    expect(pickLinkScheme(['exp+x', 'app.example'])).toBe('app.example')
  })

  it('never picks the development launcher, a sign-in return address or the web', () => {
    expect(pickLinkScheme(['exp+yen-yen', 'com.googleusercontent.apps.1-a', 'fb1234567', 'msauth.app.example'])).toBeNull()
    expect(parseLinkSchemes('Scheme: "https"\nScheme: "http"\nScheme: "market"')).toEqual([])
    expect(pickLinkScheme([])).toBeNull()
  })
})

describe('the link that opens a route', () => {
  it('drops Expo Router groups and opens the rest as the path', () => {
    expect(deepLinkUrl('yenyen', '/(tabs)/transactions')).toBe('yenyen://transactions')
    expect(deepLinkUrl('yenyen', '/settings/home-layout')).toBe('yenyen://settings/home-layout')
    expect(deepLinkUrl('yenyen', '/(tabs)')).toBe('yenyen://')
    expect(deepLinkPath('/(tabs)/(library)/(segments)/albums')).toBe('albums')
  })

  it('opens nothing for a route with a variable part or a special file', () => {
    expect(deepLinkUrl('yenyen', '/transaction/[id]')).toBeNull()
    expect(deepLinkUrl('yenyen', '/[...rest]')).toBeNull()
    expect(deepLinkUrl('yenyen', '/+not-found')).toBeNull()
    expect(deepLinkUrl('yenyen', 'transactions')).toBeNull()
  })

  it("never lets a route or a scheme reach the device's shell as anything but plain characters", () => {
    for (const bad of ["/a;reboot", '/a$(id)', '/a`id`', "/a'b", '/a&b', '/a|b', '/a b', '/a?x=1', '/a%20b', '/a>b', '/(x;y)/a']) {
      expect(deepLinkUrl('yenyen', bad), bad).toBeNull()
    }
    expect(deepLinkUrl('yen;yen', '/a')).toBeNull()
    expect(deepLinkUrl('Yen', '/a')).toBeNull()
  })
})

describe("an Expo Router app's own routes", () => {
  it('lists its screens from its files, without layouts, special files, variable routes, web-only files or tests', () => {
    const files = [
      '_layout.tsx',
      '(tabs)/_layout.tsx',
      '(tabs)/index.tsx',
      '(tabs)/accounts.tsx',
      '(tabs)/budgets.tsx',
      'transaction/[id].tsx',
      'transaction/new.tsx',
      'settings/appearance.tsx',
      'settings/appearance.web.tsx',
      'settings/data.android.tsx',
      '+not-found.tsx',
      '+html.tsx',
      'api/hello+api.ts',
      '[...rest].tsx',
      '__tests__/x.test.tsx',
      'goals/index.tsx',
      'README.md',
    ]
    expect(expoRouterRoutes(files)).toEqual(['/(tabs)', '/goals', '/(tabs)/accounts', '/(tabs)/budgets', '/settings/appearance', '/settings/data', '/transaction/new'])
  })

  it('names a screen from its route', () => {
    expect(routeLabel('/(tabs)/settings/home-layout')).toBe('Settings home layout')
    expect(routeLabel('/(tabs)')).toBe('Home')
  })

  it("adds the app's routes after Mushi's plan, once per address, up to 25", () => {
    const plan = [
      { key: '/', path: null, label: 'Launch screen' },
      { key: '/(tabs)/accounts', path: '/(tabs)/accounts', label: '(tabs) accounts' },
    ]
    expect(withAppRoutes(plan, ['/accounts', '/(tabs)', '/goals', '/transaction/[id]'])).toEqual([
      ...plan,
      { key: '/(tabs)', path: '/(tabs)', label: 'Home' },
      { key: '/goals', path: '/goals', label: 'Goals' },
    ])
    const many = Array.from({ length: 40 }, (_, i) => `/s${i}`)
    expect(withAppRoutes(plan, many)).toHaveLength(25)
  })
})

describe('the routes in the lane clone', () => {
  const made: string[] = []
  afterEach(() => {
    for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true })
  })
  const repo = (files: string[]) => {
    const root = mkdtempSync(join(tmpdir(), 'mushi-routes-'))
    made.push(root)
    for (const f of files) {
      mkdirSync(join(root, f, '..'), { recursive: true })
      writeFileSync(join(root, f), '')
    }
    return root
  }

  it("finds a monorepo's apps/<name>/app folder by its _layout, and reads only file names", () => {
    const root = repo(['apps/web/src/main.tsx', 'apps/mobile/app/_layout.tsx', 'apps/mobile/app/(tabs)/plan.tsx', 'apps/mobile/app/goals.tsx', 'apps/mobile/node_modules/x/app/y.tsx'])
    expect(expoRouterRoutesIn(root)).toEqual(['/goals', '/(tabs)/plan'])
  })

  it('finds none in an app with no Expo Router folder, or a folder that cannot be read', () => {
    expect(expoRouterRoutesIn(repo(['src/App.tsx', 'app/readme.md']))).toEqual([])
    expect(expoRouterRoutesIn(join(tmpdir(), 'mushi-no-such-repo-dir'))).toEqual([])
  })
})

const node = (pkg: string, text: string, desc = '') => `<node index="0" text="${text}" resource-id="" class="android.widget.TextView" package="${pkg}" content-desc="${desc}" bounds="[0,0][1,1]" />`
const xml = (...nodes: string[]) => `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?><hierarchy rotation="0">${nodes.join('')}</hierarchy>`

describe("a screen's words", () => {
  it("reads the app's own words in order, never the status bar's clock", () => {
    expect(screenSignature(xml(node('com.android.systemui', '9:41'), node('app.yenyen', 'Budgets'), node('app.yenyen', '', 'Add a budget')), 'app.yenyen')).toBe('Budgets\nAdd a budget')
    expect(screenSignature(xml(node('app.yenyen', 'Tom &amp; Jerry')), 'app.yenyen')).toBe('Tom & Jerry')
    expect(screenSignature(xml(node('com.android.systemui', '9:41')), 'app.yenyen')).toBeNull()
  })
})

describe('walking an app by its links', () => {
  const pages: LinkPage[] = [
    { key: '/', path: null, label: 'Launch screen' },
    { key: '/(tabs)/budgets', path: '/(tabs)/budgets', label: 'Budgets' },
    { key: '/settings/data', path: '/settings/data', label: 'Settings data' },
    { key: '/transaction/[id]', path: '/transaction/[id]', label: 'Transaction' },
    { key: '/broken', path: '/broken', label: 'Broken' },
  ]
  const screens: Record<string, string> = {
    launch: xml(node('app.yenyen', 'Welcome'), node('app.yenyen', 'Start')),
    'yenyen://budgets': xml(node('app.yenyen', 'Budgets')),
    // A screen behind the onboarding gate: the link shows the launch screen's words again.
    'yenyen://settings/data': xml(node('app.yenyen', 'Welcome'), node('app.yenyen', 'Start')),
  }
  const fake = () => {
    let current = 'launch'
    const opened: string[] = []
    const files = new Map<string, string>()
    const shots: string[] = []
    const logs: string[] = []
    const deps = {
      appId: 'app.yenyen',
      scheme: 'yenyen',
      pages,
      folderFor: (_p: LinkPage, i: number) => `pages/${i}`,
      openLink: async (url: string) => {
        opened.push(url)
        if (url === 'yenyen://broken') return { code: 0, stdout: 'Error: Activity not started, unable to resolve Intent', stderr: '' }
        current = url
        return { code: 0, stdout: 'Status: ok', stderr: '' }
      },
      settle: async () => undefined,
      shoot: async (folder: string) => void shots.push(folder),
      dump: async () => screens[current] ?? null,
      writeFile: (f: string, body: string) => void files.set(f, body),
      join: (...p: string[]) => p.join('/'),
      log: (l: string) => void logs.push(l),
      stop: () => false,
    }
    return { deps, opened, files, shots, logs }
  }

  it('takes the launch screen, opens each route by its link, and marks a gated screen not checked', async () => {
    const f = fake()
    const res = await walkLinks(f.deps)
    expect(res).toEqual({ taken: 3, notChecked: 1, skipped: 2, blocked: 0, blank: 0, dialog: null })
    expect(f.opened).toEqual(['yenyen://budgets', 'yenyen://settings/data', 'yenyen://broken'])
    expect(f.shots).toEqual(['pages/0', 'pages/1', 'pages/2'])
    expect(JSON.parse(f.files.get('pages/1/facts.json')!)).toEqual({ key: '/(tabs)/budgets', path: '/(tabs)/budgets', label: 'Budgets', link: 'yenyen://budgets' })
    expect(f.files.get(`pages/2/${NOT_CHECKED_FILE}`)).toBe('The app showed Launch screen instead. It may need sign-in or onboarding first.')
    expect(f.files.has(`pages/1/${NOT_CHECKED_FILE}`)).toBe(false)
    expect(f.logs.join('\n')).toContain('/transaction/[id]: no link opens it')
    expect(f.logs.join('\n')).toContain('yenyen://broken: the app did not open this link')
  })

  // 2026-12-05: 6 yen-yen tab screens and /budget/new came out blank (no words, no labels) and were scored 3.
  it('takes a blank screen again after one more wait, and keeps one still blank out of the scores', async () => {
    const f = fake()
    const blankPages: LinkPage[] = [pages[0]!, { key: '/(tabs)/plan', path: '/(tabs)/plan', label: 'Plan' }, { key: '/goals', path: '/goals', label: 'Goals' }]
    // Plan stays blank (only the status bar's clock); Goals draws its words during the second wait.
    let waited = 0
    const blankScreen = xml(node('com.android.systemui', '10:41'), node('app.yenyen', ''))
    const res = await walkLinks({
      ...f.deps,
      pages: blankPages,
      contentWait: async () => void waited++,
      dump: async () => {
        if (f.opened.at(-1) === 'yenyen://plan') return blankScreen
        if (f.opened.at(-1) === 'yenyen://goals') return waited >= 2 ? xml(node('app.yenyen', 'Goals')) : blankScreen
        return xml(node('app.yenyen', 'Welcome'))
      },
    })
    expect(waited).toBe(2)
    expect(res).toEqual({ taken: 3, notChecked: 0, skipped: 0, blocked: 0, blank: 1, dialog: null })
    // Each blank screen is photographed twice: the second picture is the one kept.
    expect(f.shots).toEqual(['pages/0', 'pages/1', 'pages/1', 'pages/2', 'pages/2'])
    expect(f.files.get(`pages/1/${NOT_CHECKED_FILE}`)).toBe(BLANK_SCREEN_REASON)
    // The console (ScreensMap isBlankCapture) reads these first words to say "Not captured: blank screen".
    expect(BLANK_SCREEN_REASON.startsWith('Blank screen')).toBe(true)
    expect(f.files.has(`pages/2/${NOT_CHECKED_FILE}`)).toBe(false)
    expect(f.logs.join(' ')).toContain('Plan: still blank, not captured')
  })

  it('never calls a screen blank when its dump failed', async () => {
    const f = fake()
    let waited = 0
    const res = await walkLinks({ ...f.deps, pages: [pages[0]!], dump: async () => null, contentWait: async () => void waited++ })
    expect(waited).toBe(0)
    expect(res.blank).toBe(0)
    expect(f.files.has(`pages/0/${NOT_CHECKED_FILE}`)).toBe(false)
  })

  // 2026-12-05 hhtp: a looping animation made every dump answer "could not get idle state".
  it('writes noText into a screen whose dump never came because the app never idles', async () => {
    const f = fake()
    const res = await walkLinks({ ...f.deps, pages: [pages[0]!], dump: async () => null, noText: () => 'never_idle' })
    expect(res.taken).toBe(1)
    expect(JSON.parse(f.files.get('pages/0/facts.json')!)).toEqual({ key: '/', path: '/', label: 'Launch screen', noText: 'never_idle' })
  })

  it('stops when the capture must stop', async () => {
    const f = fake()
    let n = 0
    const res = await walkLinks({ ...f.deps, stop: () => ++n > 1 })
    expect(res.taken).toBe(1)
    expect(f.opened).toEqual([])
  })
})

// 2026-12-05: a cold emulator's "System UI isn't responding" dialog was photographed and scored as 25 yen-yen screens.
const sysNode = (id: string, text: string, bounds = '[0,0][1,1]', pkg = 'android') => `<node index="0" text="${text}" resource-id="${id}" class="android.widget.Button" package="${pkg}" content-desc="" bounds="${bounds}" />`
const anr = (who = 'System UI') =>
  xml(
    node('app.yenyen', 'Budgets'),
    sysNode('android:id/alertTitle', `${who} isn&apos;t responding`),
    sysNode('android:id/aerr_close', 'Close app', '[100,1000][980,1100]'),
    sysNode('android:id/aerr_wait', 'Wait', '[100,1100][980,1200]'),
  )

describe('a system dialog over the app', () => {
  it("finds Android's not-responding and keeps-stopping dialogs and the button that clears them", () => {
    expect(systemDialogIn(anr())).toEqual({ title: "System UI isn't responding", tap: { x: 540, y: 1150 } })
    expect(systemDialogIn(anr('yen-yen'))?.title).toBe("yen-yen isn't responding")
    const crash = xml(sysNode('android:id/alertTitle', 'yen-yen keeps stopping'), sysNode('android:id/aerr_close', 'Close app', '[0,0][200,100]'))
    expect(systemDialogIn(crash)).toEqual({ title: 'yen-yen keeps stopping', tap: { x: 100, y: 50 } })
    // Words alone, no buttons in the dump: Back clears it.
    expect(systemDialogIn(xml(node('com.android.systemui', 'System UI isn’t responding')))).toEqual({ title: 'System UI isn’t responding', tap: null })
  })

  it('finds the dialog in a real dump from the busy emulator (worker k, 2026-12-05, hhtp capture)', () => {
    const raw = readFileSync(join(import.meta.dirname, '__fixtures__', 'anr-pixel-launcher.uiautomator.xml'), 'utf8')
    const dumped = uiautomatorXml(raw)
    expect(dumped).not.toBeNull()
    expect(systemDialogIn(dumped!)).toEqual({ title: "Pixel Launcher isn't responding", tap: { x: 540, y: 1363 } })
  })

  it("never takes the app's own words, or a plain screen, for a dialog", () => {
    expect(systemDialogIn(xml(node('app.yenyen', 'Sync keeps stopping? Try again'), node('com.android.systemui', '9:41')))).toBeNull()
    expect(systemDialogIn(xml(node('app.yenyen', 'Budgets')))).toBeNull()
  })

  it('presses Wait, looks again, and says the screen is clear once it went', async () => {
    const dumps = [anr(), xml(node('app.yenyen', 'Budgets'))]
    const taps: Array<[number, number]> = []
    const left = await clearSystemDialogs({ dump: async () => dumps.shift() ?? null, tap: async (x, y) => void taps.push([x, y]), back: async () => undefined, wait: async () => undefined, log: () => undefined })
    expect(left).toBeNull()
    expect(taps).toEqual([[540, 1150]])
  })

  it('gives the title of a dialog that stays after three presses', async () => {
    let presses = 0
    const left = await clearSystemDialogs({ dump: async () => anr(), tap: async () => void presses++, back: async () => undefined, wait: async () => undefined, log: () => undefined })
    expect(left).toBe("System UI isn't responding")
    expect(presses).toBe(3)
    expect(systemDialogReason(left!)).toContain('so none was photographed')
  })

  it('a link walk never photographs a screen a dialog stayed over, and counts it', async () => {
    const shots: string[] = []
    const logs: string[] = []
    let n = 0
    const res = await walkLinks({
      appId: 'app.yenyen',
      scheme: 'yenyen',
      pages: [
        { key: '/', path: null, label: 'Launch screen' },
        { key: '/budgets', path: '/budgets', label: 'Budgets' },
      ],
      folderFor: (_p, i) => `pages/${i}`,
      openLink: async () => ({ code: 0, stdout: 'Status: ok', stderr: '' }),
      settle: async () => undefined,
      shoot: async (folder) => void shots.push(folder),
      dump: async () => xml(node('app.yenyen', `Screen ${n}`)),
      clearDialogs: async () => (n++ === 0 ? "System UI isn't responding" : null),
      writeFile: () => undefined,
      join: (...p) => p.join('/'),
      log: (l) => void logs.push(l),
      stop: () => false,
    })
    expect(res).toMatchObject({ taken: 1, blocked: 1, dialog: "System UI isn't responding" })
    expect(shots).toEqual(['pages/1'])
    expect(logs).toContain(`  Launch screen: a system dialog ("System UI isn't responding") stayed over the app, not photographed`)
  })
})

describe('an app that never goes idle', () => {
  const IDLE = 'ERROR: could not get idle state.'
  const fakeDevice = (answers: string[], settings: Record<string, string>) => {
    const shell: string[][] = []
    const logs: string[] = []
    let waits = 0
    const deps = {
      dumpRaw: async () => answers.shift() ?? IDLE,
      shell: async (args: string[]) => {
        shell.push(args)
        if (args[0] === 'settings' && args[1] === 'get') return `${settings[args[3]!] ?? 'null'}` + String.fromCharCode(10)
        if (args[0] === 'settings' && args[1] === 'put') settings[args[3]!] = args[4]!
        if (args[0] === 'settings' && args[1] === 'delete') delete settings[args[3]!]
        return ''
      },
      wait: async () => void waits++,
      log: (l: string) => void logs.push(l),
    }
    return { deps, shell, logs, settings, waits: () => waits }
  }

  it('stops the animations once, dumps again, and puts the old speeds back at the end', async () => {
    const d = fakeDevice([IDLE, xml(node('app.hhtp', 'What are you doing today?')), IDLE, xml(node('app.hhtp', 'Pair'))], { window_animation_scale: '1.0', transition_animation_scale: '0.5' })
    const s = stillDumper(d.deps)
    expect(await s.dump()).toContain('What are you doing today?')
    expect(s.neverIdle()).toBe(false)
    expect(await s.dump()).toContain('Pair')
    // Stopped once for the whole capture, not per screen.
    expect(d.shell.filter((a) => a[1] === 'put' && a[4] === '0')).toHaveLength(3)
    expect(d.waits()).toBe(2)
    await s.restore()
    expect(d.settings).toEqual({ window_animation_scale: '1.0', transition_animation_scale: '0.5' })
    // A speed that was never set is deleted again, not written.
    expect(d.shell.at(-1)).toEqual(['settings', 'delete', 'global', 'animator_duration_scale'])
    expect(ANIMATION_SCALES).toHaveLength(3)
  })

  it('says the app never idles when the second dump fails too, and never stops animations for another failure', async () => {
    const d = fakeDevice([IDLE, IDLE], {})
    const s = stillDumper(d.deps)
    expect(await s.dump()).toBeNull()
    expect(s.neverIdle()).toBe(true)
    const other = fakeDevice(['ERROR: null root node returned by UiTestAutomationBridge.'], {})
    const t = stillDumper(other.deps)
    expect(await t.dump()).toBeNull()
    expect(t.neverIdle()).toBe(false)
    expect(other.shell).toEqual([])
    await t.restore()
    expect(other.shell).toEqual([])
  })
})
