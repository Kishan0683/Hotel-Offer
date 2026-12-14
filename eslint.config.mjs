import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default [
  { ignores: ["dist/**", "coverage/**", ".local-tools/**", ".npm-cache/**"] },
  js.configs.recommended,
  {
    files: ["jest.config.cjs"],
    languageOptions: { globals: { module: "readonly" } },
  },
  ...tseslint.configs.recommended,
];
