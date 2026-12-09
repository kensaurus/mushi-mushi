export declare const editorialTokens: {
  readonly paper: '#f8f4ed'
  readonly ink: '#0e0d0b'
  readonly vermillion: '#e03c2c'
  readonly fontDisplay: string
  readonly fontMono: string
}

export declare const MUSHI_BOUNTIES_NAME: {
  /** Full product name — landing pages, press, partner docs, OG tags. */
  readonly full: string
  /** Short form — admin console, nav items, breadcrumbs. */
  readonly short: string
  /** URL slug — route paths, slugs, href attributes. */
  readonly slug: string
  /** 5-word pitch — hero eyebrows, email subjects, social captions. */
  readonly pitch: string
  /** Sub-tagline — section labels, parallels MUSHI_TAGLINE.spine. */
  readonly spine: string
}

/** @deprecated COMPARISON-TABLES-ONLY. Never on a primary surface — use MUSHI_TAGLINE_V2. */
export declare const MUSHI_TAGLINE_LEGACY: {
  readonly full: string
  readonly short: string
  readonly micro: string
  readonly mark: string
  readonly spine: string
}

export declare const MUSHI_TAGLINE_V2: {
  /** The one sentence (ADR 0075 §1). */
  readonly sentence: string
  /** The short form, no period: npm descriptions, titles, server.json. */
  readonly short: string
  /** The product sentence: the one sentence (docs/VISION.md §1.3). */
  readonly productSentence: string
  /** @deprecated Use `productSentence`; "north star" names the experience promise (ADR 0131). */
  readonly northStar: string
  /** Fixed-width fields (GitHub/root package.json description, og): the one sentence. */
  readonly oneLiner: string
  /** What happens when someone taps it, no trailing period. */
  readonly promise: string
  readonly hero: string
  /** The offer line that continues the hero. Never a price. */
  readonly heroOffer: string
  readonly subHero: string
  readonly category: string
  /** Docs JSON-LD, default meta description, llms-full summary: the one sentence. */
  readonly pitch: string
  readonly micro: string
  readonly mark: string
}

/** The one sentence (ADR 0075 §1). Same as MUSHI_TAGLINE_V2.sentence. */
export declare const MUSHI_SENTENCE: string

/** The short form, no period. Same as MUSHI_TAGLINE_V2.short. */
export declare const MUSHI_TAGLINE_SHORT: string

export declare const MUSHI_TAGLINE: {
  readonly productSentence: string
  /** @deprecated Use `productSentence`; "north star" names the experience promise (ADR 0131). */
  readonly northStar: string
  readonly oneLiner: string
  readonly full: string
  readonly short: string
  readonly micro: string
  readonly mark: string
  readonly spine: string
  readonly subHero: string
  readonly legacy: typeof MUSHI_TAGLINE_LEGACY
}

/** Verified production URLs — listings, SDK defaults, docs generators, CI guards. */
export declare const MUSHI_CANONICAL_URLS: {
  readonly home: string
  readonly docs: string
  readonly admin: string
  readonly connect: string
  readonly mcpQuickstart: string
  readonly api: string
  readonly mcp: string
  readonly mcpLean: string
  readonly hostedMcp: string
  readonly schemaBase: string
  readonly repo: string
}

/** Open-source positioning ladder — Langfuse/Supabase-style proof points. */
export declare const MUSHI_OSS: {
  /** Trust strip — one line, README/landing/docs. */
  readonly trustStrip: string
  /** License split, stated plainly. */
  readonly license: string
  /** Self-host promise. */
  readonly selfHost: string
  /** No-lock-in promise. */
  readonly noLockIn: string
  /** Dogfood proof. */
  readonly dogfood: string
}
