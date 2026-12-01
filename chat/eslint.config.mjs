import tseslint from "typescript-eslint";

const SHARED_UTILITIES = "src/lib/shared/**/*.ts";

export default tseslint.config(
  { ignores: [".next/**", ".next-integration/**", "node_modules/**", "next-env.d.ts"] },
  {
    files: ["src/**/*.{ts,tsx}", "tests/**/*.ts"],
    languageOptions: { parser: tseslint.parser },
    plugins: { "@typescript-eslint": tseslint.plugin },
    rules: {
      "@typescript-eslint/consistent-type-assertions": ["error", { assertionStyle: "never" }],
    },
  },
  {
    files: [SHARED_UTILITIES],
    rules: { "@typescript-eslint/consistent-type-assertions": "off" },
  },
);
