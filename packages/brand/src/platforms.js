/**
 * Platform names as people write them. One list for the console and the public
 * marketplace, so a listing reads the same in the form that publishes it and
 * on the page that shows it.
 *
 * Its own entry (`@mushi-mushi/brand/platforms`): importing it brings no logo
 * files along.
 */

/** The platforms a marketplace listing can name, in the order they are offered. */
export const MARKETPLACE_PLATFORMS = ['web', 'ios', 'android', 'desktop']

const PLATFORM_NAME = new Map([
  ['web', 'Web'],
  ['ios', 'iOS'],
  ['android', 'Android'],
  ['desktop', 'Desktop'],
  ['javascript', 'JavaScript'],
  ['node', 'Node.js'],
  ['macos', 'macOS'],
  ['darwin', 'macOS'],
  ['windows', 'Windows'],
  ['win32', 'Windows'],
  ['linux', 'Linux'],
  ['python', 'Python'],
])

/**
 * "ios" -> "iOS". A platform that is not in the list is shown as it was sent.
 * Do not add the CSS class `capitalize` to it: that turns "iOS" into "IOS".
 */
export function platformLabel(platform) {
  return PLATFORM_NAME.get(platform.toLowerCase()) ?? platform
}
