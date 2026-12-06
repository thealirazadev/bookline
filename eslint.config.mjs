import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";

export default defineConfig([
  ...nextVitals,
  {
    rules: {
      // The booking and manage panels fetch in effects and flip their loading
      // flags before the request starts; that is the effect syncing with the
      // network, not derived state.
      "react-hooks/set-state-in-effect": "off",
    },
  },
  globalIgnores([
    ".next/**",
    "node_modules/**",
    "prisma/migrations/**",
    "coverage/**",
  ]),
]);
