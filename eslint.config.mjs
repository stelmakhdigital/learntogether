import tseslint from "typescript-eslint";
import globals from "globals";

export default tseslint.config(
  { ignores: ["**/node_modules/**", "**/dist/**", "**/release/**",
    "examples/**", "concepts/**", ".tmp/**", "apps/*/vite.config.ts",
    "mockups/**",
    // QA artifacts: run scripts and vendored axe, not product code to lint.
    ] },
  ...tseslint.configs.recommendedTypeChecked,
  {
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
      globals: { ...globals.node },
    },
    rules: {
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_" }],
    },
  },
  // The UI source is browser code: window/localStorage are not node globals here.
  {
    files: ["apps/*/src/**/*.{ts,tsx}"],
    languageOptions: { globals: { ...globals.browser } },
  },
  // Config and scripts are plain JS: lint them for mistakes, not through the typed program.
  {
    files: ["**/*.mjs"],
    ...tseslint.configs.disableTypeChecked,
  },
  // node:test returns a promise the runner resolves itself.
  {
    files: ["**/test/**/*.ts"],
    rules: { "@typescript-eslint/no-floating-promises": "off" },
  },
);
