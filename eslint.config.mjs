import tseslint from "typescript-eslint";
export default tseslint.config({
  files: ["**/*.{ts,tsx,mts,cts}"],
  languageOptions: { parser: tseslint.parser },
  rules: {
    "no-restricted-syntax": [
      "error",
      {
        selector: "TSAsExpression > TSUnknownKeyword",
        message: "Don't use `as unknown`. Fix the types or narrow with a type guard.",
      },
      {
        selector: "TSTypeAssertion > TSUnknownKeyword",
        message: "Don't use `<unknown>` assertions.",
      },
    ],
  },
});
