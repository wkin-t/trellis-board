/**
 * Package @trellis-board/{core,sidecar,ui} into a self-contained copy inside
 * packages/plugin/sidecars/trellis_board/dist/ so packages/plugin can be
 * distributed standalone outside this monorepo.
 */
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const distRoot = join(root, 'packages', 'plugin', 'sidecars', 'trellis_board', 'dist');

if (existsSync(distRoot)) {
  rmSync(distRoot, { recursive: true, force: true });
}
mkdirSync(distRoot, { recursive: true });

const copies = [
  ['packages/core/src', 'core/src'],
  ['packages/sidecar/src', 'sidecar/src'],
  ['packages/ui/public', 'ui/public'],
];

for (const [srcRel, dstRel] of copies) {
  const src = join(root, srcRel);
  const dst = join(distRoot, dstRel);
  mkdirSync(dirname(dst), { recursive: true });
  cpSync(src, dst, { recursive: true });
}

writeFileSync(
  join(distRoot, 'build-meta.json'),
  JSON.stringify({ buildId: String(Date.now()), builtAt: new Date().toISOString() }, null, 2) + '\n',
  'utf-8'
);

console.log(`[build:plugin] Built self-contained plugin assets at ${distRoot}`);
