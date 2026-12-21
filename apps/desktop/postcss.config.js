/**
 * Tailwind's variable defaults are written for `*, ::before, ::after` AND a second selector, `::backdrop`
 * (for `backdrop:` utilities on <dialog>/fullscreen backdrops). Nothing here styles a ::backdrop with a
 * Tailwind variable, yet `::backdrop` has no element to hang on, so the browser tried it against EVERY
 * element on every style recalc (the single biggest rule in a feed-page mount profile). Drop just that
 * selector from the `--tw-*` default rules; everything else in them is untouched.
 */
const dropTwBackdrop = () => ({
  postcssPlugin: 'cl-drop-tw-backdrop',
  Once(root) {
    root.walkRules(rule => {
      if (!rule.selectors.includes('::backdrop')) return;
      if (!rule.nodes.every(n => n.type === 'decl' && n.prop.startsWith('--tw-'))) return;
      const rest = rule.selectors.filter(s => s !== '::backdrop');
      if (rest.length) rule.selectors = rest; else rule.remove();
    });
  },
});
dropTwBackdrop.postcss = true;

module.exports = {
  plugins: [
    require('tailwindcss'),
    dropTwBackdrop(),
    // After Tailwind (covers motion-reduce:/motion-safe:), before autoprefixer.
    // Lets every prefers-reduced-motion block also follow Settings → Accessibility.
    require('./postcss-reduced-motion.cjs')(),
    require('autoprefixer'),
  ],
}
