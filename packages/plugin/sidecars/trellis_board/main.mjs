/**
 * Antigravity Sidecar entry point for Trellis Board.
 *
 * Resolves the real monorepo source first (for live zero-build iteration via
 * junction link), and falls back to self-contained `./dist/` when packaged for
 * standalone distribution.
 */
import { existsSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const selfFile = realpathSync(fileURLToPath(import.meta.url));
const selfDir = dirname(selfFile);

const monorepoServer = join(selfDir, '..', '..', '..', 'sidecar', 'src', 'server.mjs');
const monorepoUiDir = join(selfDir, '..', '..', '..', 'ui', 'public');
const distServer = join(selfDir, 'dist', 'sidecar', 'src', 'server.mjs');
const distUiDir = join(selfDir, 'dist', 'ui', 'public');

const useMonorepo = existsSync(monorepoServer) && existsSync(monorepoUiDir);
const serverPath = useMonorepo ? monorepoServer : distServer;
const uiDir = useMonorepo ? monorepoUiDir : distUiDir;

if (!existsSync(serverPath)) {
  throw new Error(
    `[trellis_board] Cannot locate sidecar server at ${monorepoServer} or ${distServer}. Run "npm run build:plugin" first.`
  );
}

const { startSidecar } = await import(pathToFileURL(serverPath).href);
await startSidecar({ uiDir });
