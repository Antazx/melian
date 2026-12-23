import { defineConfig } from "eslint/config";
import tseslint from "typescript-eslint";

export default defineConfig([
  { ignores: [".agents/**", "tools/loop/**", "dist/**", "coverage/**"] },
  {
    files: ["**/*.{ts,tsx,cts,mts}"],
    extends: [tseslint.configs.recommendedTypeChecked],
    languageOptions: { parserOptions: { project: "./tsconfig.json" } },
  },
]);
