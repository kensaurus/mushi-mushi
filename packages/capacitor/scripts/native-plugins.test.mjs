/**
 * Capacitor skips an iOS plugin that does not list its methods, and a method
 * missing from the list cannot be called. The pod check only compiles the
 * Swift file, so it stays green either way (BL-422). The Kotlin plugin is read
 * for what both must do.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8')
const names = (text, pattern) => [...text.matchAll(pattern)].map((m) => m[1]).sort()

const swift = read('../ios/Plugin/MushiMushiPlugin.swift')
const listed = names(swift, /CAPPluginMethod\(name: "(\w+)"/g)
const written = names(swift, /@objc func (\w+)\(_ call: CAPPluginCall\)/g)

/** Capacitor adds `addListener` to every plugin itself. */
const FROM_CAPACITOR = ['addListener']
/** Written for the browser only (`src/web.ts`); neither native plugin has them yet. */
const BROWSER_ONLY = ['identifyWithToken', 'listMyComments', 'listMyReports', 'reopenReport', 'replyToReport']

describe('the iOS plugin', () => {
  it('is one that Capacitor loads, under the name the JS side calls', () => {
    expect(swift).toMatch(/class MushiMushiPlugin: CAPPlugin, CAPBridgedPlugin \{/)
    const [jsName] = names(read('../src/index.ts'), /registerPlugin<\w+>\('(\w+)'/g)
    expect(jsName).toBeTruthy()
    expect(swift).toContain(`public let jsName = "${jsName}"`)
  })

  it('lists every method it has, and has every method it lists', () => {
    expect(written.length).toBeGreaterThan(0)
    expect(listed).toEqual(written)
  })

  it('covers every method of the type file', () => {
    const plugin = read('../src/definitions.ts').split('export interface MushiCapacitorPlugin {')[1]
    const promised = names(plugin ?? '', /^ {2}(\w+)\(/gm)
    expect([...listed, ...FROM_CAPACITOR, ...BROWSER_ONLY].sort()).toEqual(promised)
  })

  it('starts the SDK on the main thread and answers after that', () => {
    expect(swift).toMatch(/DispatchQueue\.main\.async \{\s+Mushi\.shared\.configure\(with: config\)[\s\S]+?self\.configured = true\s+call\.resolve\(\)/)
  })

  it('listens for sent reports once, also when the page loads again', () => {
    expect(swift.match(/addObserver\(/g)).toHaveLength(1)
    expect(swift).toMatch(/if !self\.configured \{\s+NotificationCenter\.default\.addObserver\(/)
  })
})

it('the report form never opens by itself, on iOS and Android', () => {
  expect(swift).toContain('proactive: .init(rageTap: false, slowScreen: false)')
  const kotlin = read('../android/src/main/kotlin/dev/mushimushi/capacitor/MushiMushiPlugin.kt')
  expect(kotlin).toContain('proactive = ProactiveConfig(rageTap = false, slowScreen = false)')
})
