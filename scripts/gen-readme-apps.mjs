#!/usr/bin/env node
/**
 * Writes the "More apps from the same maker" table into READMEs from https://kensaur.us/apps.json, the list
 * kensaur.us publishes (source: src/data/family.json in kensaurus/kensaur.us). Fix a name, icon or line there,
 * then run this again; never edit the table by hand.
 *
 *   node scripts/gen-readme-apps.mjs README.md:en packages/launcher/README.md:en
 *
 * Each README holds the markers below. The app this repo ships (SELF) and apps that are not live are left out.
 */
import { readFileSync, writeFileSync } from 'node:fs'

const SELF = 'mushi-mushi'
const START = '<!-- apps:start (generated from kensaur.us/apps.json: node scripts/gen-readme-apps.mjs) -->'
const END = '<!-- apps:end -->'
const PER_ROW = 2

const res = await fetch('https://kensaur.us/apps.json')
if (!res.ok) throw new Error(`apps.json: HTTP ${res.status}`)
const family = await res.json()
const utm = family.brand.utm.replace('{app}', SELF)

function table(lang) {
  const apps = family.apps.filter((a) => a.id !== SELF && a.status === 'live')
  const cell = (a) => {
    const url = `${a.url}${a.url.includes('?') ? '&' : '?'}${utm}`
    const name = a.name[lang] ?? a.name.en
    return `<img src="${a.icon}" width="20" height="20" alt="${name} icon"> **[${name}](${url})**: ${a.tagline[lang] ?? a.tagline.en}`
  }
  const rows = []
  for (let i = 0; i < apps.length; i += PER_ROW) rows.push(`| ${apps.slice(i, i + PER_ROW).map(cell).concat(Array(PER_ROW).fill('')).slice(0, PER_ROW).join(' | ')} |`)
  return [START, `|${' |'.repeat(PER_ROW)}`, `|${' --- |'.repeat(PER_ROW)}`, ...rows, END].join('\n')
}

for (const arg of process.argv.slice(2)) {
  const [file, lang = 'en'] = arg.split(':')
  const text = readFileSync(file, 'utf8')
  const a = text.indexOf(START)
  const b = text.indexOf(END)
  if (a < 0 || b < a) throw new Error(`${file}: the apps markers are missing`)
  writeFileSync(file, text.slice(0, a) + table(lang) + text.slice(b + END.length))
  console.log(`${file}: apps table written (${lang})`)
}
