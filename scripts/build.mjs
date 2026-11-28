import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = fileURLToPath(new URL('../', import.meta.url));
const [template, css, panel] = await Promise.all([
  readFile(new URL('../ui/panel.html', import.meta.url), 'utf8'),
  readFile(new URL('../ui/panel.css', import.meta.url), 'utf8'),
  build({
    absWorkingDir: root,
    entryPoints: ['ui/panel.mjs'],
    bundle: true,
    format: 'iife',
    target: 'es2022',
    minify: true,
    write: false,
  }),
]);

const html = template
  .replace('/* PANEL_CSS */', () => css)
  .replace('/* PANEL_SCRIPT */', () => panel.outputFiles[0].text.replace(/<\/script/gi, '<\\/script'));

await build({
  absWorkingDir: root,
  entryPoints: ['src/server.mjs'],
  outfile: 'plugins/codex-quota/dist/server.cjs',
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  minify: true,
  define: { PANEL_HTML: JSON.stringify(html) },
});

await build({
  absWorkingDir: root,
  entryPoints: ['ui/embedded-rail.mjs'],
  outfile: 'windows/dist/embedded-rail.js',
  bundle: true,
  format: 'iife',
  globalName: 'CazzToolsEmbeddedRail',
  loader: { '.css': 'text', '.html': 'text' },
  target: 'es2022',
  minify: true,
});
