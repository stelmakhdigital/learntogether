import tseslint from "typescript-eslint";
import globals from "globals";

export default tseslint.config(
  {
    // .pi/** is the agent pipeline's work dir and .tmp/** the shot/scratch area:
    // both gitignored, not shipped, and a gate must not lint what it cannot ship
    // (a built dist copy under .tmp broke `pnpm lint` on 30.11).
    ignores: ["**/dist/**", "**/node_modules/**", "**/*.d.ts", "apps/ui/tmp/**", ".pi/**", ".tmp/**"],
  },
  ...tseslint.configs.recommended,
  {
    languageOptions: { globals: { ...globals.node } },
    rules: {
      "no-unused-expressions": "error",
      "@typescript-eslint/consistent-type-imports": ["error", { prefer: "type-imports" }],
      "no-empty": ["error", { allowEmptyCatch: false }],
      eqeqeq: ["error", "always", { null: "ignore" }],
      "prefer-const": "error",
    },
  },
  {
    files: ["apps/ui/**/*.{ts,tsx}"],
    languageOptions: { globals: { ...globals.browser } },
  },
  {
    files: ["**/test/**/*.ts"],
    rules: { "@typescript-eslint/no-non-null-assertion": "off" },
  },
);
