import { readFileSync } from "node:fs";
import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  define: {
    __LEDGERS__: JSON.stringify(Object.fromEntries(
      ["january", "february", "march", "april"].map(name =>
        [name, readFileSync(new URL(`./tests/fixtures/${name}.csv`, import.meta.url), "base64")]),
    )),
  },
  plugins: [
    cloudflareTest({
      remoteBindings: false,
      wrangler: {
        configPath: "./wrangler.jsonc",
      },
    }),
  ],
});
