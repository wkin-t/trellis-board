/**
 * Read-only HTTP API & Sidecar server for Trellis Board.
 *
 * Uses official Antigravity `sidecar_sdk` when launched inside Antigravity,
 * and exposes `buildStatePayload()` so both standalone dev mode and unit tests
 * run through the exact same logic.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  findTrellisRoot,
  getTrellisChannelDetail,
  isSafeSegment,
  listTrellisChannels,
  normalizeWorkspaceInput,
  scanTrellisWorkspace,
} from '../../core/src/index.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DEFAULT_UI_DIR = join(__dirname, '..', '..', 'ui', 'public');

const STATIC_FILES = {
  '/styles.css': ['styles.css', 'text/css; charset=utf-8'],
  '/app.js': ['app.js', 'application/javascript; charset=utf-8'],
};

function parseWorkspaceList(raw) {
  if (!raw || typeof raw !== 'string') return [];
  const trimmed = raw.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith('[')) {
    try {
      const arr = JSON.parse(trimmed);
      if (Array.isArray(arr)) return arr.filter((x) => typeof x === 'string' && x.trim());
    } catch {
      return [];
    }
  }
  return trimmed.split('|').map((s) => s.trim()).filter(Boolean);
}

/**
 * Resolve active workspace candidates from host workspace URIs and optional explicit override.
 */
export function resolveWorkspaces({ workspace, workspaces }) {
  const seen = new Set();
  const candidates = [];

  function addCandidate(raw, source) {
    const norm = normalizeWorkspaceInput(raw);
    if (!norm) return;
    const key = norm.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    const repoRoot = findTrellisRoot(norm);
    candidates.push({
      path: norm,
      repoRoot,
      hasTrellis: Boolean(repoRoot),
      source,
    });
  }

  for (const item of parseWorkspaceList(workspaces)) {
    addCandidate(item, 'host');
  }
  if (workspace) {
    addCandidate(workspace, 'selected');
  }

  // Pick explicit selection first if valid; otherwise prefer first host workspace with `.trellis/`
  let active = null;
  if (workspace) {
    const explicit = normalizeWorkspaceInput(workspace);
    if (explicit) {
      active = candidates.find((c) => c.path.toLowerCase() === explicit.toLowerCase()) || null;
    }
  }
  if (!active) {
    active = candidates.find((c) => c.hasTrellis) || candidates[0] || null;
  }

  return { active, candidates };
}

/**
 * Build the complete read-only board snapshot for `/api/state`.
 */
export function buildStatePayload(query = {}, options = {}) {
  const staleDays = Math.max(1, Math.min(365, Number(query.staleDays) || 7));
  const { active, candidates } = resolveWorkspaces({
    workspace: query.workspace,
    workspaces: query.workspaces,
  });

  const forceRefresh = query.refresh === '1' || query.refresh === 'true';
  const project = active
    ? scanTrellisWorkspace(active.path, { staleDays, nowMs: options.nowMs, forceRefresh })
    : {
        found: false,
        workspacePath: null,
        repoRoot: null,
        projectName: null,
        reason: 'no_workspace',
      };

  const channelScopeWs = project.repoRoot || active?.path || null;
  const channelList = listTrellisChannels({
    workspacePath: channelScopeWs,
    channelRootOverride: options.channelRootOverride,
  });

  let selectedChannelId = typeof query.channel === 'string' && query.channel.trim() ? query.channel.trim() : null;
  let selectedSummary = selectedChannelId
    ? channelList.channels.find((c) => c.id === selectedChannelId) || null
    : null;
  if (!selectedSummary && channelList.channels.length > 0) {
    selectedSummary = channelList.channels[0];
    selectedChannelId = selectedSummary.id;
  }

  let selectedChannel = null;
  if (selectedSummary && isSafeSegment(selectedSummary.bucket) && isSafeSegment(selectedSummary.name)) {
    selectedChannel = getTrellisChannelDetail(selectedSummary.bucket, selectedSummary.name, {
      channelRootOverride: options.channelRootOverride,
      limit: Number(query.limit) || 300,
    });
  }

  const payload = {
    version: 1,
    readOnly: true,
    generatedAt: new Date(options.nowMs || Date.now()).toISOString(),
    workspaces: {
      activePath: active?.path || null,
      candidates: candidates.map((c) => ({
        path: c.path,
        repoRoot: c.repoRoot,
        hasTrellis: c.hasTrellis,
        source: c.source,
      })),
    },
    project,
    channels: {
      root: channelList.root,
      currentBucket: channelList.currentBucket,
      total: channelList.channels.length,
      activeWorkerTotal: channelList.channels.reduce((sum, c) => sum + c.activeWorkers, 0),
      midTurnWorkerTotal: channelList.channels.reduce((sum, c) => sum + c.midTurnWorkers, 0),
      runningWorkers: channelList.runningWorkers || [],
      selectedId: selectedChannel?.id || null,
      list: channelList.channels,
      detail: selectedChannel,
    },
  };

  // Compute deterministic ETag excluding generatedAt so unchanged polls return tiny `{unchanged: true}`.
  const fingerprint = JSON.stringify({
    workspaces: payload.workspaces,
    project: payload.project,
    channels: payload.channels,
  });
  const etag = createHash('sha256').update(fingerprint).digest('hex').slice(0, 32);

  if (query.etag && query.etag === etag) {
    return { unchanged: true, etag };
  }
  return { ...payload, etag };
}

function readUiAsset(uiDir, filename) {
  const full = join(uiDir, filename);
  if (!existsSync(full)) return null;
  return readFileSync(full, 'utf-8');
}

function readBuildId(metaPath) {
  try {
    if (!existsSync(metaPath)) return null;
    const data = JSON.parse(readFileSync(metaPath, 'utf-8'));
    return typeof data?.buildId === 'string' ? data.buildId : null;
  } catch {
    return null;
  }
}

/**
 * Start the Antigravity SidecarApp (official sidecar_sdk runtime).
 */
export async function startSidecar({ uiDir = DEFAULT_UI_DIR } = {}) {
  const { SidecarApp, Response } = await import('sidecar_sdk');
  const app = new SidecarApp();
  const buildMetaPath = join(__dirname, '..', '..', 'build-meta.json');
  const initialBuildId = readBuildId(buildMetaPath);

  app.page('/', () => {
    const html = readUiAsset(uiDir, 'index.html');
    if (!html) return new Response('Trellis Board UI missing', { status: 500 });
    return new Response(html, {
      contentType: 'text/html; charset=utf-8',
      headers: { 'Cache-Control': 'no-store' },
    });
  });

  for (const [route, [file, contentType]] of Object.entries(STATIC_FILES)) {
    app.api(
      route,
      () => {
        const text = readUiAsset(uiDir, file);
        if (text === null) return new Response('Not found', { status: 404 });
        return new Response(text, { contentType, headers: { 'Cache-Control': 'no-store' } });
      },
      'GET'
    );
  }

  app.api('/api/health', () => ({ ok: true, readOnly: true, buildId: initialBuildId }), 'GET');
  app.api('/api/state', (data) => buildStatePayload(data), 'GET');

  const server = await app.run();

  // Self-reload gracefully when the plugin bundle on disk is updated (no file lock, relies on official restart_policy: always)
  if (initialBuildId) {
    const timer = setInterval(async () => {
      const nextId = readBuildId(buildMetaPath);
      if (nextId && nextId !== initialBuildId) {
        clearInterval(timer);
        console.log(`[trellis_board] Detected updated plugin build (${initialBuildId} -> ${nextId}); exiting gracefully for host restart.`);
        try {
          await app.close();
        } catch {
          // ignore close errors during shutdown
        }
        process.exit(0);
      }
    }, 5000);
    timer.unref();
  }

  return server;
}

export { DEFAULT_UI_DIR, STATIC_FILES };
