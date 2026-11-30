import { readdir, readFile, writeFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.dirname(fileURLToPath(import.meta.url));
const types = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.png': 'image/png',
  '.gif': 'image/gif', '.webp': 'image/webp', '.jpg': 'image/jpeg',
  '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8',
};
const assets = {};
async function collect(directory, relative = '') {
  const entries = await readdir(directory, { withFileTypes: true });
  for (const entry of entries) {
    const key = relative + '/' + entry.name;
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) await collect(file, key);
    if (entry.isFile()) {
      const type = types[path.extname(entry.name)] || 'application/octet-stream';
      const binary = !/^(text\/|application\/json|image\/svg)/.test(type);
      const bytes = await readFile(file);
      assets[key] = [type, binary, bytes.toString(binary ? 'base64' : 'utf8')];
    }
  }
}
await collect(path.join(root, 'public'));
if (!assets['/index.html']) throw new Error('Missing public/index.html');
const worker = await readFile(path.join(root, 'worker.mjs'), 'utf8');
const out = path.join(root, 'dist/server');
await mkdir(out, {recursive:true});
await writeFile(path.join(out, 'index.js'), worker.replace('/* EMBED_PUBLIC */ {}', () => JSON.stringify(assets)));
