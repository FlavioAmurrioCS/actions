import { defineConfig } from "vite-plus";

export default defineConfig({
  pack: {
    entry: ["src/index.ts", "src/lib.ts"],
    format: "esm",
    platform: "node",
    target: "node24",
    // Emit `.js` (package is `"type": "module"`), so shims import `../dist/index.js`.
    fixedExtension: false,
    // Types for the npm package's public API only.
    dts: { entry: ["src/index.ts", "src/lib.ts"] },
    clean: true,
    // dist/ is committed: stable chunk names keep diffs readable.
    outputOptions: { chunkFileNames: "[name].js" },
    deps: {
      // Actions run without node_modules: bundle every dependency into dist/.
      alwaysBundle: [/.*/],
      onlyBundle: false,
    },
  },
  test: {
    coverage: {
      provider: "v8",
      include: ["src/**"],
      // text-summary for the log, LCOV for the coverage-report action. Vitest's Cobertura
      // leaves out branches on lines without a statement, so LCOV matches its own totals.
      reporter: ["text-summary", "lcovonly"],
      reportsDirectory: "coverage",
    },
  },
  lint: {
    ignorePatterns: ["dist/**"],
    options: {
      typeAware: true,
      typeCheck: true,
    },
  },
  fmt: {
    // Generated files keep their generator's format; tombi formats TOML (see .pre-commit-config.yaml).
    ignorePatterns: [
      "dist/**",
      ".config/mise/locks/**",
      "**/*.toml",
      ".changes/**",
      ".copier-answers.yml",
      "CHANGELOG.md",
    ],
  },
});
