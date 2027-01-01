// Fails when a repo guide mentions a file path or npm script that does not exist.
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

const root = resolve(dirname(new URL(import.meta.url).pathname), '..');
const guides = ['.github/copilot-instructions.md', ...readdirSync(join(root, '.github/instructions'))
  .filter((f) => f.endsWith('.md'))
  .map((f) => `.github/instructions/${f}`)];

const tracked = execFileSync('git', ['ls-files'], { cwd: root, encoding: 'utf8' }).split('\n').filter(Boolean);
const pkg = (dir) => JSON.parse(readFileSync(join(root, dir, 'package.json'), 'utf8'));
const workspaces = new Map([['', pkg('.')]]);
for (const f of tracked.filter((p) => /^(hub|shared|modules\/[^/]+)\/package\.json$/.test(p))) {
  const dir = dirname(f);
  workspaces.set(dir, pkg(dir));
}
const byName = new Map([...workspaces].map(([dir, p]) => [p.name, p]).concat([...workspaces].map(([dir, p]) => [basename(dir), p])));

// Generated, git-ignored or placeholder names that legitimately have no tracked file.
const ignored = new Set(['hub/.env.local', 'site-build/']);
const fileLike = /^[\w.@/-]+$/;
const knownExt = /\.(md|mjs|ts|js|json|yml|yaml|sql|html|example|toml)$/;

function pathExists(token, guideDir) {
  const clean = token.replace(/\/$/, '');
  if ([root, join(root, '.github'), guideDir].some((base) => existsSync(join(base, clean)))) return true;
  // Bare or partial names (e.g. schema.test.mjs) match any tracked file ending with them.
  return tracked.some((p) => p === clean || p.endsWith(`/${clean}`) || p.startsWith(`${clean}/`) || p.includes(`/${clean}/`));
}

const errors = [];
for (const guide of guides) {
  const text = readFileSync(join(root, guide), 'utf8');
  const guideDir = join(root, dirname(guide));
  const fail = (what) => errors.push(`${guide}: ${what}`);

  for (const [, cmd] of text.matchAll(/`(npm [^`]+)`/g)) {
    const run = cmd.match(/^npm run ([\w:-]+)(?:\s+(?:-w|--workspace)[= ]([\w@/.-]+))?/);
    const test = cmd.match(/^npm test(?:\s+(?:-w|--workspace)[= ]([\w@/.-]+))?/);
    if (!run && !test) continue;
    const script = run ? run[1] : 'test';
    const ws = run ? run[2] : test[1];
    if (ws && !byName.has(ws)) fail(`workspace "${ws}" in \`${cmd}\``);
    else if (!(ws ? [byName.get(ws)] : /--workspaces\b/.test(cmd) ? [...workspaces.values()] : [workspaces.get('')]).some((p) => p.scripts?.[script])) {
      fail(`npm script "${script}"${ws ? ` in ${ws}` : ''} from \`${cmd}\``);
    }
  }

  const tokens = [...text.matchAll(/`([^`\s]+)`/g)].map((m) => m[1]);
  const links = [...text.matchAll(/\]\(([^)#\s]+)[^)]*\)/g)].map((m) => m[1]).filter((l) => !/^[a-z]+:/.test(l));
  for (const token of [...tokens, ...links]) {
    if (!fileLike.test(token) || token.startsWith('-') || /^\d/.test(token)) continue;
    if (!token.includes('/') && !knownExt.test(token)) continue;
    if (ignored.has(token) || token.startsWith('@') || token.includes('NNN')) continue;
    if (token.includes('@') && !token.startsWith('@')) continue;
    if (!pathExists(token, guideDir) && !links.includes(token)) fail(`missing path \`${token}\``);
    if (links.includes(token) && !existsSync(join(guideDir, token))) fail(`broken link ${token}`);
  }
}

if (errors.length) {
  console.error(`Guide check failed:\n${[...new Set(errors)].join('\n')}`);
  process.exit(1);
}
console.log(`Guide check passed (${guides.length} guides).`);
