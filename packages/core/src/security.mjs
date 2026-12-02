/**
 * Security & filesystem helpers for @trellis-board/core.
 * Strictly read-only: never writes, modifies, or deletes user files.
 */
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SAFE_SEGMENT_RE = /^[A-Za-z0-9._-]+$/;

export function isSafeSegment(name) {
  return (
    typeof name === 'string' &&
    name.length > 0 &&
    name !== '.' &&
    name !== '..' &&
    SAFE_SEGMENT_RE.test(name)
  );
}

/**
 * Normalize a file:// URI or filesystem path to a canonical existing directory path.
 */
export function normalizeWorkspaceInput(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes('\0')) return null;

  try {
    let localPath = trimmed;
    if (/^file:\/\//i.test(trimmed)) {
      localPath = fileURLToPath(trimmed);
    }
    const resolved = resolve(localPath);
    if (!existsSync(resolved)) return null;
    if (!statSync(resolved).isDirectory()) return null;
    return realpathSync(resolved);
  } catch {
    return null;
  }
}

/**
 * Walk upward from startDir to find the nearest ancestor containing `.trellis/`.
 */
export function findTrellisRoot(startDir) {
  const normalized = normalizeWorkspaceInput(startDir);
  if (!normalized) return null;
  let cur = normalized;
  for (let depth = 0; depth < 16; depth++) {
    const candidate = join(cur, '.trellis');
    try {
      if (existsSync(candidate) && statSync(candidate).isDirectory()) {
        return cur;
      }
    } catch {
      // ignore permission errors while walking parents
    }
    const parent = resolve(cur, '..');
    if (parent === cur) break;
    cur = parent;
  }
  return null;
}

/**
 * Verify targetPath resolves strictly inside rootDir (after symlink resolution)
 * and refers to a regular file. Returns canonical absolute path or null.
 */
export function safeFileWithin(rootDir, targetPath) {
  if (!rootDir || !targetPath || typeof targetPath !== 'string' || targetPath.includes('\0')) {
    return null;
  }
  try {
    const rootReal = realpathSync(rootDir);
    const candidate = isAbsolute(targetPath) ? targetPath : join(rootReal, targetPath);
    if (!existsSync(candidate)) return null;
    const real = realpathSync(candidate);
    const rel = relative(rootReal, real);
    if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
      return null;
    }
    if (!statSync(real).isFile()) return null;
    return real;
  } catch {
    return null;
  }
}

export function toSafeFileUri(rootDir, targetPath) {
  const real = safeFileWithin(rootDir, targetPath);
  if (!real) return null;
  return pathToFileURL(real).href;
}

export function safeStat(filePath) {
  try {
    const st = statSync(filePath);
    return {
      exists: true,
      isFile: st.isFile(),
      isDirectory: st.isDirectory(),
      mtimeMs: st.mtimeMs,
      size: st.size,
    };
  } catch {
    return { exists: false, isFile: false, isDirectory: false, mtimeMs: 0, size: 0 };
  }
}

export function safeReadDir(dirPath) {
  try {
    return readdirSync(dirPath, { withFileTypes: true });
  } catch {
    return [];
  }
}

export function safeReadJson(filePath, maxBytes = 512 * 1024) {
  try {
    const st = statSync(filePath);
    if (!st.isFile() || st.size > maxBytes) return null;
    return JSON.parse(readFileSync(filePath, 'utf-8'));
  } catch {
    return null;
  }
}

export function safeReadText(filePath, maxBytes = 256 * 1024) {
  try {
    const st = statSync(filePath);
    if (!st.isFile() || st.size > maxBytes) return null;
    return readFileSync(filePath, 'utf-8');
  } catch {
    return null;
  }
}
