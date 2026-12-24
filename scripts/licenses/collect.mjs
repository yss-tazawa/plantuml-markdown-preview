#!/usr/bin/env node
/**
 * scripts/licenses/collect.mjs — read which third-party components the VSIX ships
 *
 * Reads, without the network:
 *   - the esbuild metafiles → the npm packages bundled into dist/extension.js, dist/mermaid.min.js
 *     and the other scripts (written by esbuild.js to .licenses/)
 *   - the hand ledger → the Go modules inside dist/d2/wasm/d2.wasm
 *
 * generate.mjs calls these functions (no intermediate file). Run directly, it prints what was
 * read. Exit 1 when the input is not what the tools expect (see CollectError).
 *
 * Run: node scripts/licenses/collect.mjs
 */

import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { LEDGER, METAFILES, ROOT } from "./config.mjs";

/** A stop: the shipped files do not match what the tools can read */
export class CollectError extends Error {}

const readJson = (p) => JSON.parse(readFileSync(p, "utf8"));

/** Compare by UTF-16 code units, the same on every machine (localeCompare depends on the ICU locale) */
export const byCode = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/** sha256 of a file relative to the root */
export function sha256(rel) {
  return createHash("sha256").update(readFileSync(join(ROOT, rel))).digest("hex");
}

/** The package directory of a path: the part up to the package under the last node_modules/ */
function packageDir(path) {
  const i = path.lastIndexOf("node_modules/");
  if (i < 0) return null;
  const rest = path.slice(i + "node_modules/".length).split("/");
  const depth = rest[0].startsWith("@") ? 2 : 1;
  return path.slice(0, i) + "node_modules/" + rest.slice(0, depth).join("/");
}

/**
 * The npm packages bundled by esbuild: name, version and directory, one per name@version.
 * Built from the metafile inputs: the modules esbuild read for a bundle.
 */
export function bundledPackages() {
  const found = new Map();
  for (const rel of METAFILES) {
    const file = join(ROOT, rel);
    if (!existsSync(file)) throw new CollectError(`${rel} is missing (run npm run build first)`);
    for (const input of Object.keys(readJson(file).inputs)) {
      const dir = packageDir(input);
      if (!dir) continue;
      const pkg = readJson(join(ROOT, dir, "package.json"));
      found.set(`${pkg.name}@${pkg.version}`, { name: pkg.name, version: pkg.version, dir });
    }
  }
  return [...found.values()].sort((a, b) => byCode(a.name, b.name) || byCode(a.version, b.version));
}

/**
 * The Go modules inside dist/d2/wasm/d2.wasm, from the hand ledger: TinyGo writes no build info into
 * the binary, so the list cannot be read from it. Stops when the installed d2 is not the version
 * the list was written for.
 */
export function goModules() {
  const { keys, go } = readJson(LEDGER);
  const installed = readJson(join(ROOT, "node_modules", keys.d2.package, "package.json")).version;
  if (installed !== keys.d2.version) {
    throw new CollectError(`the Go modules in embedded.json are those of ${keys.d2.package} ${keys.d2.version}, not ${installed} (list them again from the go.mod of its source)`);
  }
  return Object.entries(go).map(([path, entry]) => ({ path, ...entry }));
}

function main() {
  try {
    const npm = bundledPackages();
    console.log(`npm packages in the esbuild bundles (${npm.length}):`);
    for (const p of npm) console.log(`  ${p.name}@${p.version}`);
    const go = goModules();
    console.log(`Go modules in dist/d2/wasm/d2.wasm (${go.length}):`);
    for (const d of go) console.log(`  ${d.path}@${d.version}`);
  } catch (err) {
    if (!(err instanceof CollectError)) throw err;
    console.error(`[licenses] ${err.message}`);
    process.exit(1);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) main();
