// In the order a newcomer needs them: get the button in, fix the first bug, see it
// confirmed. Then one page per kind of app, then other ways to connect an AI tool.
// Keys are URL slugs other pages link to: reorder and retitle, never rename a key.
export default {
  index: 'Start here',
  'lovable-bolt': 'Lovable or Bolt (no terminal)',
  mobile: 'Your phone app (Expo, React Native, Capacitor)',
  'incident-loop': 'From a report to a fix',
  'live-to-confirmed': 'After the fix: is it live, does it work?',

  '-- Your kind of app': { type: 'separator', title: 'Your kind of app' },
  react: 'Next.js and React',
  web: 'Plain HTML or JavaScript',
  vue: 'Vue 3',
  svelte: 'Svelte',
  angular: 'Angular',
  'react-native': 'React Native and Expo',
  capacitor: 'Capacitor',
  ios: 'iOS (Swift), preview',
  android: 'Android (Kotlin), preview',
  flutter: 'Flutter, preview',
  'http-api': 'Anything else (one curl)',

  '-- Your AI tool': { type: 'separator', title: 'Your AI tool' },
  mcp: 'Cursor, Claude Code and other editors',
  claude: 'Claude (web, Desktop, mobile)',
  'lovable-mcp': 'Read reports inside Lovable',
  'bolt-mcp': 'Read reports inside Bolt',
  replit: 'Replit',

  '-- More': { type: 'separator', title: 'More' },
  'cli-console-loop': 'Setup from the terminal, step by step',
  'team-setup': 'Set up a team',
}
