/**
 * FILE: packages/cli/src/server-address.ts
 * PURPOSE: An app of someone with their own server must send its reports
 *          there. The setup writes the address to the env file, but not every
 *          SDK reads it from there; without it an SDK sends to our hosted
 *          server. `mushi connect` and a second setup run print the missing
 *          line, `mushi doctor` says when it is missing.
 */

import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ANGULAR_SETTINGS_FILE, readAngularSettings } from './angular-settings.js'
import { detectFramework, envFileFor, envVarsToWrite, readPackageJson, type Framework, type FrameworkId } from './detect.js'
import { CLOUD_API_ENDPOINT, isOwnServer, sameOrigin } from './endpoint.js'
import { findInSource, findSdkImport } from './snippet-inject.js'

const ENV_FILES = ['.env.local', '.env', '.env.production.local', '.env.production', '.env.development.local', '.env.development']

/** The Capacitor plugin calls the setting `endpoint`; React Native still takes that older name too. */
const NATIVE: ReadonlySet<FrameworkId> = new Set(['capacitor', 'expo', 'react-native'])

/** The lines the app's code needs for its own server, or null when its SDK reads the env file by itself. */
function addressLines(framework: Framework): string[] | null {
  const plain = new Set(framework.snippet().split('\n'))
  const lines = framework.snippet(true).split('\n').filter((l) => !plain.has(l)).map((l) => l.trim())
  return lines.length > 0 ? lines : null
}

/** What to add to the code, in words; null when the env file is enough. */
export function addressHint(framework: Framework): string | null {
  const lines = addressLines(framework)
  return lines && [
    `The ${framework.label} SDK does not read your server's address from the env file. Without it in your code, reports go to the hosted Mushi Mushi server. The code needs this, next to your API key:`,
    ...lines.map((l) => `    ${l}`),
  ].join('\n')
}

/**
 * Why the app in `cwd` would send to our server although `endpoint` is another
 * one, with the line that fixes it. Null when it would not, when the app does
 * not use the SDK yet, and when `endpoint` is ours. It reads text, not a
 * running app: a value that only the host or CI sets is not seen.
 */
export async function addressProblem(cwd: string, endpoint: string | undefined): Promise<string | null> {
  if (!isOwnServer(endpoint)) return null
  const framework = detectFramework(cwd, readPackageJson(cwd))
  const imported = await findSdkImport(cwd)
  if (!imported && !(framework.id === 'angular' && readAngularSettings(cwd))) return null

  const setsAddress = NATIVE.has(framework.id) ? /\bapiEndpoint\b|\bendpoint\s*[:=]/ : /\bapiEndpoint\b|\bdata-endpoint=/
  let passed = ''
  await findInSource(cwd, (content) => {
    const code = content.replace(/(^|\s)\/\/.*$/gm, '')
    if (!/mushi/i.test(content) || !setsAddress.test(code) || code.includes(CLOUD_API_ENDPOINT)) return false
    passed = code
    return true
  })
  const needsLine = (line: string, file: string) =>
    `Your app would send its reports to the hosted Mushi Mushi server, not to yours. Add this to ${file}: ${line}`

  if (!passed) {
    if (framework.id === 'angular') {
      const file = existsSync(join(cwd, ANGULAR_SETTINGS_FILE)) ? ANGULAR_SETTINGS_FILE : 'your provideMushi() settings'
      return needsLine(`apiEndpoint: ${JSON.stringify(endpoint)},`, file)
    }
    if (imported?.file.endsWith('.html')) return needsLine(`data-endpoint=${JSON.stringify(endpoint)}`, 'the Mushi Mushi script tag')
    const hint = addressHint(framework)
    if (hint) return hint
  } else if (!/MUSHI_API_ENDPOINT|\bmushiApiEndpoint\b/.test(passed)) {
    return null // The address stands in the code itself.
  }
  // From here the address comes from the env file.
  const line = envVarsToWrite('', '', framework, endpoint).split('\n').at(-1)!
  const name = line.slice(0, line.indexOf('='))
  return envAddress(cwd, name) ? null : `${needsLine(line, envFileFor(cwd, framework))}. If only your host or CI sets ${name}, you can ignore this.`
}

/** True when an env file of the app names a server that is not ours. */
function envAddress(cwd: string, name: string): boolean {
  const literal = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return ENV_FILES.some((file) => {
    let text: string
    try {
      text = readFileSync(join(cwd, file), 'utf8')
    } catch {
      return false
    }
    const value = new RegExp(`^\\s*(?:export\\s+)?${literal}\\s*=\\s*["']?([^"'\\s#]+)`, 'm').exec(text)?.[1]
    return Boolean(value) && !sameOrigin(value!, CLOUD_API_ENDPOINT)
  })
}
