/**
 * Tailwind names its cascade layers in a line of their own. The layer `components` holds
 * nothing here, so `@layer components;` stays in the built stylesheet. Chromium 99 to 104
 * never come back from such a line when they take the stylesheet from their cache and a
 * later layer holds a media query: the second page a reader loads stops answering.
 * This PostCSS plugin takes out the names of layers that hold nothing. The order of the
 * others stays.
 *
 * CommonJS, because Next.js loads PostCSS plugins by name with require().
 */
module.exports = {
  postcssPlugin: 'empty-layers',
  OnceExit(root) {
    const filled = new Set();
    root.walkAtRules('layer', (at) => {
      if (!at.nodes) return;
      // Rules in `a.b` are rules in `a` too.
      const parts = at.params.trim().split('.');
      parts.forEach((_, i) => filled.add(parts.slice(0, i + 1).join('.')));
    });
    root.walkAtRules('layer', (at) => {
      if (at.nodes) return;
      const names = at.params
        .split(',')
        .map((name) => name.trim())
        .filter((name) => filled.has(name));
      if (names.length > 0) at.params = names.join(', ');
      else at.remove();
    });
  },
};
