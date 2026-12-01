import { createHash } from 'node:crypto';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const outputDir = fileURLToPath(new URL('../dist/', import.meta.url));
const workerFile = 'service-worker.js';
const workerSource = await readFile(new URL('../src/service-worker.js', import.meta.url), 'utf8');
const regionalTileDirectories = new Set(['land-cover', 'terrain-relief']);
const files = await readdir(outputDir, { recursive: true, withFileTypes: true });
const paths = files
  .filter((file) => file.isFile())
  .map((file) => relative(outputDir, join(file.parentPath, file.name)))
  .filter((path) => path !== workerFile && !regionalTileDirectories.has(path.split(/[\\/]/)[0]))
  .sort();

const assets = paths.map((path) => path.split(/[\\/]/).map(encodeURIComponent).join('/'));
const hash = createHash('sha256').update(workerSource).update(JSON.stringify(assets));
for (const path of paths) {
  hash.update(await readFile(join(outputDir, path)));
}
const version = hash.digest('hex').slice(0, 24);
const config = `const shell = ${JSON.stringify({ version, assets })};\n`;
await writeFile(join(outputDir, workerFile), config + workerSource);
