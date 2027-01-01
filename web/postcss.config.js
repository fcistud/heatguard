/**
 * Browsers from before 2022 don't know cqw, a share of the board's own width. They get the same share of the
 * window instead: a line before each one that uses it, and for a variable a rule that only they follow.
 */
const olderBrowsers = () => ({
  postcssPlugin: "older-browsers",
  OnceExit(root, { AtRule }) {
    root.walkDecls((decl) => {
      if (!decl.value.includes("cqw")) return;
      const value = decl.value.replaceAll("cqw", "vw");
      if (!decl.prop.startsWith("--")) {
        decl.cloneBefore({ value });
        return;
      }
      const rule = decl.parent.clone({ nodes: [] });
      rule.append(decl.clone({ value }));
      const theirs = new AtRule({ name: "supports", params: "not (width: 1cqw)", source: decl.source });
      theirs.append(rule);
      decl.parent.after(theirs);
    });
  },
});

export default {
  plugins: [(await import("tailwindcss")).default, olderBrowsers(), (await import("autoprefixer")).default],
};
