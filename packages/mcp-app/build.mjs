import { build } from 'esbuild';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const pkgDir = dirname(fileURLToPath(import.meta.url));
const outDir = join(pkgDir, '..', '..', 'plugin', 'dist', 'mcp-app');
mkdirSync(outDir, { recursive: true });

const jsResult = await build({
  entryPoints: [join(pkgDir, 'src', 'main.tsx')],
  bundle: true,
  write: false,
  platform: 'browser',
  target: ['es2022'],
  format: 'iife',
  minify: true,
});

const cssText = readFileSync(join(pkgDir, 'src', 'styles.css'), 'utf8');
const bundledJs = jsResult.outputFiles[0]?.text ?? '';
// Escape closing script tags inside string literals so inline <script> never breaks
const safeJs = bundledJs.replace(/<\/script/gi, '<\\/script');

const html = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Antigravity 宠物屋</title>
  <style>${cssText}</style>
</head>
<body>
  <div id="root"></div>
  <script>${safeJs}</script>
</body>
</html>
`;

writeFileSync(join(outDir, 'panel.html'), html, 'utf8');
console.log(`Built single-file MCP App HTML (${Math.round(Buffer.byteLength(html) / 1024)} KB) -> plugin/dist/mcp-app/panel.html`);
