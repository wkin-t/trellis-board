/**
 * Build and install packages/plugin as a real directory under
 * ~/.gemini/config/plugins/trellis-board.
 *
 * - Installs as a regular directory (not a Windows Junction), because
 *   Antigravity's plugin scanner skips ReparsePoints.
 * - Updates files in-place without deleting the root folder so re-installs
 *   succeed on Windows even while the sidecar process holds the directory as CWD.
 */
import { cpSync, existsSync, lstatSync, mkdirSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const pluginSrc = join(root, 'packages', 'plugin');
const pluginsRoot = join(homedir(), '.gemini', 'config', 'plugins');
const targetDir = join(pluginsRoot, 'trellis-board');

// 1. Build self-contained dist inside packages/plugin
execFileSync(process.execPath, [join(root, 'scripts', 'build-plugin.mjs')], { stdio: 'inherit' });

// 2. Ensure ~/.gemini/config/plugins exists
mkdirSync(pluginsRoot, { recursive: true });

// 3. Replace legacy symlink/junction if present; otherwise overwrite in-place
if (existsSync(targetDir)) {
  const lst = lstatSync(targetDir);
  if (lst.isSymbolicLink()) {
    rmSync(targetDir, { force: true });
  }
}

mkdirSync(targetDir, { recursive: true });
cpSync(pluginSrc, targetDir, { recursive: true, force: true });

console.log(`[install:plugin] Installed/updated self-contained plugin at ${targetDir}`);
console.log('[install:plugin] If the sidecar was already running, toggle the plugin off/on in Customizations to reload backend JS.');
