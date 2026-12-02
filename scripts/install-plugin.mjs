/**
 * Build and install packages/plugin as a real directory under
 * ~/.gemini/config/plugins/trellis-board.
 *
 * Why copy instead of Windows Junction: Antigravity's plugin scanner skips
 * Windows directory junctions (ReparsePoint). Installing the self-contained
 * bundle as a regular directory ensures reliable cross-platform discovery
 * without touching ~/.gemini/config/config.json.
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

// 3. If target is a legacy junction/symlink from earlier dev setup, unlink it safely
if (existsSync(targetDir)) {
  const lst = lstatSync(targetDir);
  if (lst.isSymbolicLink()) {
    rmSync(targetDir, { force: true });
  } else {
    // Only refresh files inside our own trellis-board plugin folder
    rmSync(targetDir, { recursive: true, force: true });
  }
}

mkdirSync(targetDir, { recursive: true });
cpSync(pluginSrc, targetDir, { recursive: true });

console.log(`[install:plugin] Installed self-contained plugin to ${targetDir}`);
console.log('[install:plugin] Antigravity discovers new plugins automatically without editing config.json.');
