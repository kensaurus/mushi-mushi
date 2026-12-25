/**
 * FILE: packages/cli/src/angular-settings.ts
 * PURPOSE: Where an Angular app keeps its Mushi Mushi settings. The Angular
 *          CLI reads no .env file and has no `import.meta.env`, so the setup
 *          writes a small TypeScript file that the snippet imports. The file
 *          belongs to the setup: a later run replaces it as a whole.
 */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { isOwnServer } from './endpoint.js'

export const ANGULAR_SETTINGS_FILE = 'src/environments/mushi.ts'

/** The file's text. The key can only send reports, so it may be committed and ship with the app. */
export function angularSettings(apiKey: string, projectId: string, endpoint?: string): string {
  return [
    '// Written by the Mushi Mushi setup. This key can only send reports, so it may ship with your app.',
    'export const mushi = {',
    `  projectId: ${JSON.stringify(projectId)},`,
    `  apiKey: ${JSON.stringify(apiKey)},`,
    ...(isOwnServer(endpoint) ? [`  apiEndpoint: ${JSON.stringify(endpoint)},`] : []),
    '}',
    '',
  ].join('\n')
}

/** The settings file as it is now, or '' when there is none. */
export function readAngularSettings(cwd: string): string {
  try {
    return readFileSync(join(cwd, ANGULAR_SETTINGS_FILE), 'utf8')
  } catch {
    return ''
  }
}

/** True when the text holds a project ID and a key. */
export function hasAngularSettings(text: string): boolean {
  return /\bprojectId:\s*["'][^"']+["']/.test(text) && /\bapiKey:\s*["'][^"']+["']/.test(text)
}
