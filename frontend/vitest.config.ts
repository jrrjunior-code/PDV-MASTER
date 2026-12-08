import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  test: {
    environment: "jsdom",
    globals: true,
    setupFiles: ["./src/test/setup.ts"],
    css: true,
    coverage: {
      provider: "v8",
      reporter: ["text", "json", "html", "lcov"],
      exclude: [
        "node_modules/",
        "dist/",
        "backend/",
        "**/*.config.ts",
        "**/*.config.js",
        "**/*.d.ts",
        "src/test/",
        "**/coverage/"
      ],
      thresholds: {
        global: {
          branches: 70,
          functions: 70,
          lines: 70,
          statements: 70
        }
      }
    },
    include: [
      "{src,components,pages,services,hooks,utils}/**/*.{test,spec}.{js,mjs,cjs,ts,mts,cts,jsx,tsx}",
      // verificações de deploy na raiz do frontend (ex.: deploy.test.ts)
      "*.test.{ts,tsx}"
    ],
    exclude: ["backend/**", "node_modules/**", "dist/**"]
  }
});
