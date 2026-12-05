// @ts-check
import js from "@eslint/js";
import tseslint from "typescript-eslint";
import globals from "globals";

/**
 * SAFETY RULE 1 (see CLAUDE.md, docs/ARCHITECTURE.md): only apps/agent may write to Tally.
 * Everything else (apps/cloud, packages/core, packages/protocol, scripts, …) may never import the
 * posting package or the raw write-capable transport. test/architecture.test.ts enforces the same
 * thing independently of lint.
 */
const MCP_SERVER_FORBIDDEN_IMPORTS = [
  {
    group: ["@tally-bridge/poster", "@tally-bridge/poster/*", "**/packages/poster/**"],
    message: "SAFETY RULE 1: only apps/agent may import the poster package (it writes to Tally).",
  },
  {
    group: ["@tally-bridge/tally-client/transport", "**/tally-client/src/transport*"],
    message:
      "SAFETY RULE 1: only apps/agent and packages/poster may use the raw transport (it can send imports). Use TallyReadClient.",
  },
];

export default tseslint.config(
  {
    ignores: [
      "**/node_modules/**",
      "**/dist/**",
      "**/out/**",
      "coverage/**",
      "apps/mock-tally/fixtures/**",
      "data/**",
      "agent-data/**",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: {
      globals: { ...globals.node },
    },
    rules: {
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
      "@typescript-eslint/consistent-type-imports": "error",
      "no-console": "off",
      eqeqeq: ["error", "always"],
    },
  },
  {
    files: ["apps/desktop/src/**/*.{ts,tsx}"],
    languageOptions: { globals: { ...globals.browser } },
  },
  {
    files: ["**/*.ts", "**/*.tsx"],
    ignores: ["apps/agent/**", "packages/poster/**", "packages/tally-client/**"],
    rules: {
      "no-restricted-imports": ["error", { patterns: MCP_SERVER_FORBIDDEN_IMPORTS }],
    },
  },
);
