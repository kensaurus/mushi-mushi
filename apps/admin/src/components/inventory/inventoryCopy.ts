/**
 * FILE: apps/admin/src/components/inventory/inventoryCopy.ts
 * PURPOSE: The help of /inventory (User stories): where the map comes from, what checks it, what the states
 *          mean. Every first visitor asks "so what is this page actually doing?".
 */

export const INVENTORY_HELP = {
  title: 'How this page works',
  whatIsIt:
    "Your app's map: every page, what a person can do on it, and whether each action still works. Mushi Mushi crawls your live site, or the SDK notes the pages people open; Claude drafts user stories from that and you accept them. After that, each action is checked against your code.",
  useCases: [
    'Map from live app: a crawl reads your live pages. No SDK change needed.',
    'Learn from real visits: with discoverInventory on, the SDK notes each page, its test ids and the APIs it calls. After 3 pages and 10 views, Claude can draft from them. User ids are hashed before they leave the browser.',
    "Accept: read the draft story by story, change it as YAML if you like, then accept. It becomes this app's map.",
    'Checking: code checks look for buttons that do nothing, fake data left in, and API calls that do not match. Crawl the app opens each page, and live probes call the API of each action every 15 minutes once you turn them on.',
    'The states come from the checks, never from the map file. Red: it stopped working, or no code runs yet. Green: a test proves it.',
  ],
  howToUse:
    'Empty? Press Map my live site. Once the map exists, User stories shows each story with its broken actions first, All actions the same page by page, and Code checks every open finding. Map file holds the file itself, the crawler and the live probes.',
}
