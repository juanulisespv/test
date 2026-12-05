import { copyFile, mkdir } from 'node:fs/promises';

const output = new URL('./vercel-static/', import.meta.url);
await mkdir(output, { recursive: true });
await Promise.all(['app.js', 'style.css'].map(asset =>
  copyFile(new URL('./public/' + asset, import.meta.url), new URL(asset, output))));
