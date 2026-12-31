import { access, copyFile, cp, mkdir, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const appsDir = join(root, 'apps');
const output = join(root, 'site-build');
const apps = (await readdir(appsDir, { withFileTypes: true }))
  .filter(entry => entry.isDirectory() && !entry.name.startsWith('.'));

for (const app of apps) await access(join(appsDir, app.name, 'dist/index.html'));

await rm(output, { recursive: true, force: true });
await mkdir(output);
await copyFile(join(root, 'pages/index.html'), join(output, 'index.html'));
for (const app of apps) {
  await cp(join(appsDir, app.name, 'dist'), join(output, app.name), { recursive: true });
}
