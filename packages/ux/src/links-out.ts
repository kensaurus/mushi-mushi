// SPDX-License-Identifier: MIT
import { existsSync, lstatSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { isAbsolute, join, relative, sep } from 'node:path'

/**
 * A captures folder can come from a downloaded repo or a CI artifact, and what is in it is uploaded. A link
 * that leads out of it would upload another file of this computer, so it is refused (issue 1660).
 */
export function refuseLinksOut(dir: string): void {
  const home = realpathSync(dir)
  const look = (file: string): void => {
    if (!lstatSync(file).isSymbolicLink() || !existsSync(file)) return
    const to = relative(home, realpathSync(file))
    if (to.split(sep)[0] === '..' || isAbsolute(to)) throw new Error(`${file} is a link to a place outside ${dir}, so nothing was sent. Put the file itself there.`)
  }
  const root = join(dir, 'pages')
  for (const own of ['pages', 'build.json', 'coverage.json']) if (existsSync(join(dir, own))) look(join(dir, own))
  for (const name of readdirSync(root)) {
    const folder = join(root, name)
    look(folder)
    if (existsSync(folder) && statSync(folder).isDirectory()) for (const file of readdirSync(folder)) look(join(folder, file))
  }
}
