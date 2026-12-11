#!/usr/bin/env node
/**
 * Bundle les moteurs TypeScript CarAI (`lib/proxy/engines.ts`) en ESM Node 24
 * autonome (`cloudrun/proxy/engines.bundle.mjs`) avec 0 dépendance npm runtime.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../..");
const ENTRY = path.join(REPO_ROOT, "lib", "proxy", "engines.ts");
const OUTFILE = path.join(__dirname, "engines.bundle.mjs");

const resolveAliasPlugin = {
  name: "carai-at-alias",
  setup(build) {
    build.onResolve({ filter: /^@\// }, (args) => {
      const rel = args.path.slice(2);
      const candidates = [
        path.join(REPO_ROOT, `${rel}.ts`),
        path.join(REPO_ROOT, `${rel}.mts`),
        path.join(REPO_ROOT, `${rel}.mjs`),
        path.join(REPO_ROOT, `${rel}.js`),
        path.join(REPO_ROOT, rel, "index.ts"),
        path.join(REPO_ROOT, rel),
      ];
      for (const c of candidates) {
        if (fs.existsSync(c) && fs.statSync(c).isFile()) {
          return { path: c };
        }
      }
      return undefined;
    });
  },
};

await esbuild.build({
  entryPoints: [ENTRY],
  outfile: OUTFILE,
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node24",
  sourcemap: false,
  minify: false,
  external: ["node:*"],
  plugins: [resolveAliasPlugin],
});

console.log(`[build-engines] built ${OUTFILE}`);
