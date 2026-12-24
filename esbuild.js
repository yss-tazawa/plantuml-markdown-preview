/**
 * @module esbuild
 * @description esbuild bundle script.
 *
 * Builds four bundles:
 * 1. dist/extension.js — Extension host (Node/CJS, vscode external)
 * 2. dist/scroll-sync-webview.js — Webview scroll sync script (browser/IIFE)
 * 3. dist/diagram-viewer-webview.js — Find bar of the Diagram Viewer and the PlantUML, Mermaid and D2 previews (browser/IIFE)
 * 4. dist/mermaid.min.js — Mermaid with its plugins, for Webview-side rendering (browser/IIFE)
 *
 * Also copies KaTeX CSS + fonts to dist/ for math rendering.
 * Writes each bundle's metafile to .licenses/ for scripts/licenses/.
 */
'use strict';

const pkg = require('./package.json');
const katexVersion = pkg.dependencies.katex.replace(/^[\^~>=<]*/, '');
const mermaidMajor = pkg.dependencies['@mermaid-js/mermaid-max'].replace(/^[\^~>=<]*/, '').split('.')[0];

Promise.all([
    require('esbuild').build({
        entryPoints: ['./extension.ts'],
        bundle: true,
        outfile: './dist/extension.js',
        external: ['vscode', '@d2lang/d2'],
        format: 'cjs',
        platform: 'node',
        target: 'node18',
        minify: false,
        sourcemap: false,
        metafile: true,
        define: {
            '__KATEX_VERSION__': JSON.stringify(katexVersion),
            '__MERMAID_MAJOR__': JSON.stringify(mermaidMajor),
        },
    }),
    require('esbuild').build({
        entryPoints: ['./src/webview/scroll-sync-webview.ts'],
        bundle: true,
        outfile: './dist/scroll-sync-webview.js',
        format: 'iife',
        platform: 'browser',
        target: 'es2020',
        minify: false,
        sourcemap: false,
        metafile: true,
    }),
    require('esbuild').build({
        entryPoints: ['./src/webview/diagram-viewer-webview.ts'],
        bundle: true,
        outfile: './dist/diagram-viewer-webview.js',
        format: 'iife',
        platform: 'browser',
        target: 'es2020',
        minify: false,
        sourcemap: false,
        metafile: true,
    }),
    require('esbuild').build({
        entryPoints: ['./src/webview/mermaid-library.mts'],
        bundle: true,
        outfile: './dist/mermaid.min.js',
        format: 'iife',
        platform: 'browser',
        // Chromium of the oldest VS Code the extension runs in (1.83).
        target: 'chrome114',
        minify: true,
        legalComments: 'none',
        sourcemap: false,
        metafile: true,
    }),
]).then(([extensionResult, webviewResult, viewerResult, mermaidResult]) => {
    const fs = require('fs');
    const path = require('path');

    // Write the metafiles (the modules inside each bundle) outside dist/ so they stay out of the
    // VSIX; scripts/licenses/ reads them to list the bundled npm packages.
    const metaDir = path.join(__dirname, '.licenses');
    try {
        fs.mkdirSync(metaDir, { recursive: true });
        fs.writeFileSync(path.join(metaDir, 'meta-extension.json'), JSON.stringify(extensionResult.metafile));
        fs.writeFileSync(path.join(metaDir, 'meta-webview.json'), JSON.stringify(webviewResult.metafile));
        fs.writeFileSync(path.join(metaDir, 'meta-viewer.json'), JSON.stringify(viewerResult.metafile));
        fs.writeFileSync(path.join(metaDir, 'meta-mermaid.json'), JSON.stringify(mermaidResult.metafile));
        console.log('Wrote: .licenses/meta-extension.json, .licenses/meta-webview.json, .licenses/meta-viewer.json, .licenses/meta-mermaid.json');
    } catch (writeErr) {
        console.error('Failed to write the metafiles:', writeErr.message);
        process.exit(1);
    }

    // Copy KaTeX CSS and fonts to dist/ for math rendering
    const katexCssSrc = path.join(__dirname, 'node_modules/katex/dist/katex.min.css');
    const katexCssDest = path.join(__dirname, 'dist/katex.min.css');
    try {
        fs.copyFileSync(katexCssSrc, katexCssDest);
        console.log('Copied: dist/katex.min.css');
    } catch (copyErr) {
        console.error('Failed to copy katex.min.css:', copyErr.message);
        process.exit(1);
    }

    const katexFontsSrc = path.join(__dirname, 'node_modules/katex/dist/fonts');
    const katexFontsDest = path.join(__dirname, 'dist/fonts');
    try {
        fs.mkdirSync(katexFontsDest, { recursive: true });
        const fontFiles = fs.readdirSync(katexFontsSrc).filter(f => f.endsWith('.woff2'));
        for (const f of fontFiles) {
            fs.copyFileSync(path.join(katexFontsSrc, f), path.join(katexFontsDest, f));
        }
        console.log(`Copied: dist/fonts/ (${fontFiles.length} woff2 files)`);
    } catch (copyErr) {
        console.error('Failed to copy KaTeX fonts:', copyErr.message);
        process.exit(1);
    }

    // Copy D2 Wasm + worker files to dist/d2/ for runtime import, in the folders of the package:
    // index.js reads the Wasm files from ../wasm.
    // The package's worker.js is copied as d2-worker.js, and worker.js (the script
    // the package starts as its worker) is src/d2-worker.mjs, which prepares the
    // worker's globals and then loads d2-worker.js.
    const d2Dest = path.join(__dirname, 'dist/d2');
    try {
        fs.rmSync(d2Dest, { recursive: true, force: true });
        const d2Src = path.join(__dirname, 'node_modules/@d2lang/d2/dist');
        const d2Files = ['node-esm', 'wasm'].flatMap(folder => fs.readdirSync(path.join(d2Src, folder)).map(f => path.join(folder, f)));
        for (const f of d2Files) {
            const dest = path.join(d2Dest, f === path.join('node-esm', 'worker.js') ? path.join('node-esm', 'd2-worker.js') : f);
            fs.mkdirSync(path.dirname(dest), { recursive: true });
            fs.copyFileSync(path.join(d2Src, f), dest);
        }
        fs.copyFileSync(path.join(__dirname, 'src/d2-worker.mjs'), path.join(d2Dest, 'node-esm/worker.js'));
        // Write a package.json with "type": "module" so Node.js treats
        // the D2 .js files (and Worker script) as ESM.
        fs.writeFileSync(path.join(d2Dest, 'package.json'), '{"type":"module"}\n');
        console.log(`Copied: dist/d2/ (${d2Files.length} files + package.json)`);
    } catch (copyErr) {
        console.error('Failed to copy D2 files:', copyErr.message);
        process.exit(1);
    }

    console.log('Build complete: dist/extension.js, dist/scroll-sync-webview.js, dist/diagram-viewer-webview.js, dist/mermaid.min.js');
}).catch((err) => {
    console.error(err);
    process.exit(1);
});
