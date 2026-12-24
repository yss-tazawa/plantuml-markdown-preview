/**
 * scripts/licenses/config.mjs — where the license tools read and write
 *
 * collect.mjs reads the shipped files listed here and generate.mjs writes the lists into
 * third-party-licenses/. Paths are relative to the repository root.
 */

import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const OUT_DIR = join(ROOT, "third-party-licenses");
/** Texts taken by `--fetch` (npm tarballs, Go module zips, upstream files); committed */
export const TEXTS_DIR = join(OUT_DIR, "texts");

/** esbuild metafiles written by esbuild.js (one per bundle) */
export const METAFILES = [".licenses/meta-extension.json", ".licenses/meta-webview.json", ".licenses/meta-viewer.json", ".licenses/meta-mermaid.json"];

/** The hand ledger (components a machine cannot read) and the record of `--fetch` */
export const LEDGER = join(ROOT, "scripts/licenses/embedded.json");
export const FETCHED = join(ROOT, "scripts/licenses/fetched.json");

/**
 * Files that esbuild.js copies into dist/ without bundling, and the npm package each comes
 * from. They are listed with the npm packages (the package's own license covers them).
 * generate.mjs warns when a listed file is not in the build or dist/d2/ holds a file not listed.
 */
export const COPIED = [
  { pkg: "katex", files: ["dist/katex.min.css", "dist/fonts/"] },
  {
    pkg: "@d2lang/d2",
    /* node-esm/worker.js is copied as d2-worker.js */
    files: [
      "dist/d2/node-esm/d2-worker.js",
      "dist/d2/node-esm/index.js",
      "dist/d2/wasm/d2.wasm",
      "dist/d2/wasm/wasm_exec.js",
    ],
  },
];

/** Where esbuild.js copies d2, and the files there that are the extension's own */
export const D2_DIR = "dist/d2";
/* worker.js is src/d2-worker.mjs; package.json marks the folder as ES modules */
export const D2_OWN = ["dist/d2/node-esm/worker.js", "dist/d2/package.json"];
