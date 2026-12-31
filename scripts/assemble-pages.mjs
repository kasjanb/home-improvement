import { access, cp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const dist = join(root, 'hub/dist');
const output = join(root, 'site-build');

await access(join(dist, 'index.html'));
await rm(output, { recursive: true, force: true });
await cp(dist, output, { recursive: true });
