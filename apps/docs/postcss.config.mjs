/* PostCSS config for the docs site. Tailwind v4 uses a dedicated PostCSS
 * plugin (`@tailwindcss/postcss`) instead of the v3 `tailwindcss` plugin.
 * Next.js wants plugins as strings and resolves them from this folder. */
export default {
  plugins: {
    '@tailwindcss/postcss': {},
    // After Tailwind: it writes the line this one takes out.
    './postcss-empty-layers.cjs': {},
  },
}
