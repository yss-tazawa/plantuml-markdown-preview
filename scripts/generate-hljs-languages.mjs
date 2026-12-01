#!/usr/bin/env node
/**
 * scripts/generate-hljs-languages.mjs — write the highlight.js language tables to src/hljs-languages.ts
 *
 * Aliases are defined inside the object each grammar function returns, so the tables are made by requiring
 * `highlight.js/lib/core` and `lib/languages/<name>.js` in node:
 *   - aliases: lower-cased language names and aliases → grammar name. A duplicated alias goes to the
 *     language registered later in highlight.js's `lib/index.js` (`ls` → livescript, `ml` → sml).
 *   - deps: grammar name → the grammar and every grammar reached through `subLanguage` (the grammar first).
 *   - loaders: grammar name → `require('highlight.js/lib/languages/<name>')`. esbuild bundles the
 *     grammar into dist/extension.js. The grammar is evaluated only when the loader is first called.
 * A unit test makes the tables the same way and compares them with the saved file.
 *
 * Run after updating highlight.js: node scripts/generate-hljs-languages.mjs
 */

import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = "src/hljs-languages.ts";

/** Make the tables from the highlight.js in root's node_modules. */
export function buildHljsLanguageTables(root) {
    const require = createRequire(join(root, "package.json"));
    const pkgDir = dirname(require.resolve("highlight.js/package.json"));
    const version = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8")).version;
    const core = require("highlight.js/lib/core");
    const index = readFileSync(join(pkgDir, "lib", "index.js"), "utf8");
    const names = [...index.matchAll(/registerLanguage\('([^']+)', require\('\.\/languages\/([^']+)'\)\)/g)].map((m) => {
        if (m[1] !== m[2]) throw new Error(`highlight.js: ${m[1]} is registered from languages/${m[2]}`);
        return m[1];
    });
    if (names.length === 0) throw new Error("highlight.js: no languages in lib/index.js");

    // Grammar names first, then aliases in registration order (getLanguage looks up names before aliases)
    const aliases = new Map(names.map((name) => [name, name]));
    const direct = new Map();
    for (const name of names) {
        const def = require(`highlight.js/lib/languages/${name}`)(core);
        for (const alias of (def.aliases ?? []).map((a) => a.toLowerCase())) {
            if (!names.includes(alias)) aliases.set(alias, name);
        }
        direct.set(name, subLanguagesOf(def));
    }

    const deps = new Map();
    for (const name of names) {
        // Breadth first. Dependencies form cycles (xml → javascript → xml), so skip grammars already reached
        const out = [name];
        for (let i = 0; i < out.length; i += 1) {
            for (const sub of direct.get(out[i])) {
                const target = aliases.get(sub.toLowerCase());
                if (target === undefined) throw new Error(`highlight.js: ${out[i]} refers to an unknown language ${sub}`);
                if (!out.includes(target)) out.push(target);
            }
        }
        deps.set(name, out);
    }
    return { version, aliases: Object.fromEntries(aliases), deps: Object.fromEntries(deps) };
}

/** Every `subLanguage` (a string or an array) in what a grammar returns, in order, without duplicates. */
function subLanguagesOf(def) {
    const seen = new Set();
    const subs = [];
    const walk = (value) => {
        if (value === null || typeof value !== "object" || seen.has(value)) return;
        seen.add(value);
        if (value.subLanguage !== undefined) {
            for (const sub of [].concat(value.subLanguage)) if (!subs.includes(sub)) subs.push(sub);
        }
        for (const child of Object.values(value)) walk(child);
    };
    walk(def);
    return subs;
}

/** A TypeScript string literal in the style of src/ (single quotes). */
const quote = (s) => `'${s.replaceAll("\\", "\\\\").replaceAll("'", "\\'")}'`;

/** The tables as the TypeScript source of src/hljs-languages.ts. */
export function hljsLanguagesSource({ version, aliases, deps }) {
    return [
        "/**",
        " * @module hljs-languages",
        ` * @description highlight.js ${version} language tables, written by scripts/generate-hljs-languages.mjs.`,
        " * Do not edit by hand: run the script after updating highlight.js.",
        " */",
        "import type { LanguageFn } from 'highlight.js';",
        "",
        "/** Lower-cased language names and aliases → grammar name. */",
        "export const HLJS_ALIASES: Readonly<Record<string, string>> = {",
        ...Object.entries(aliases).map(([k, v]) => `    ${quote(k)}: ${quote(v)},`),
        "};",
        "",
        "/** Grammar name → the grammar and every grammar reached through subLanguage (the grammar first). */",
        "export const HLJS_GRAMMAR_DEPS: Readonly<Record<string, readonly string[]>> = {",
        ...Object.entries(deps).map(([k, v]) => `    ${quote(k)}: [${v.map(quote).join(", ")}],`),
        "};",
        "",
        "/** Grammar name → loads the grammar (bundled by esbuild, evaluated on the first call). */",
        "export const HLJS_GRAMMAR_LOADERS: Readonly<Record<string, () => LanguageFn>> = {",
        ...Object.keys(deps).map((k) => `    ${quote(k)}: () => require(${quote(`highlight.js/lib/languages/${k}`)}),`),
        "};",
        "",
    ].join("\n");
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
    writeFileSync(join(ROOT, OUT), hljsLanguagesSource(buildHljsLanguageTables(ROOT)));
    console.log(`wrote ${OUT}`);
}
