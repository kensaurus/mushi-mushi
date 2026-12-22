/** The platforms a marketplace listing can name, in the order they are offered. */
export declare const MARKETPLACE_PLATFORMS: readonly string[]

/** "ios" -> "iOS". A platform that is not in the list is shown as it was sent. */
export declare function platformLabel(platform: string): string
