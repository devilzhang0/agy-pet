import { build } from 'esbuild';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const pkgDir = dirname(fileURLToPath(import.meta.url));
const outFile = join(pkgDir, '..', '..', 'plugin', 'dist', 'daemon', 'index.js');

await build({
  entryPoints: [join(pkgDir, 'src', 'index.ts')],
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'cjs',
  outfile: outFile,
  sourcemap: false,
  logLevel: 'info',
});
