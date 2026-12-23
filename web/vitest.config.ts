import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

// Test config kept separate from vite.config.ts so the production build is
// untouched. jsdom gives the pure-logic modules a DOM (window.location/history,
// Date, localStorage) without a real browser.
export default defineConfig({
  plugins: [react()],
  test: {
    globals: true,
    environment: "jsdom",
    setupFiles: ["./src/test/setup.ts"],
    include: ["src/**/*.{test,spec}.{ts,tsx}"],
    css: false,
    // Node 25+ has its own localStorage, which hides the one from jsdom.
    execArgv: ["--no-experimental-webstorage"],
  },
});
