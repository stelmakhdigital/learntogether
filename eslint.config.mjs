import tseslint from "typescript-eslint";
import globals from "globals";

export default tseslint.config(
  {
    // .pi/** is the agent pipeline's work dir: gitignored, not shipped, and
    // its probe scripts are throwaway — a gate must not lint what it cannot ship.
    ignores: ["**/dist/**", "**/node_modules/**", "**/*.d.ts", "apps/ui/tmp/**", ".pi/**"],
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
