/**
 * Standalone local dev/test HTTP server (loopback only, read-only).
 * Allows previewing & automated testing outside Antigravity without modifying any host files.
 */
import { createServer } from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildStatePayload, DEFAULT_UI_DIR, STATIC_FILES } from './server.mjs';

const STANDALONE_PRELOAD = `
(function() {
  const params = new URLSearchParams(window.location.search);
  const ws = params.get('workspace');
  const uris = ws ? [ws] : [];
  window.sidecar = {
    conversationId: null,
    fetch: (url, opts) => fetch(url, opts),
    async getWorkspaceUris() { return uris; },
    onWorkspaceChange(cb) { if (typeof cb === 'function') queueMicrotask(() => cb(uris)); return () => {}; },
    ui: {
      toggleAuxPane(req) {
        console.log('[standalone preview] toggleAuxPane:', req);
      }
    }
  };
})();
`;

export function createStandaloneServer({ uiDir = DEFAULT_UI_DIR, channelRootOverride = null } = {}) {
  return createServer((req, res) => {
    if (req.method !== 'GET') {
      res.writeHead(405, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Read-only server: GET only' }));
      return;
    }

    const url = new URL(req.url || '/', 'http://127.0.0.1');
    if (url.pathname === '/preload.js') {
      res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
      res.end(STANDALONE_PRELOAD);
      return;
    }
    if (url.pathname === '/') {
      const p = join(uiDir, 'index.html');
      if (!existsSync(p)) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(readFileSync(p, 'utf-8'));
      return;
    }
    if (STATIC_FILES[url.pathname]) {
      const [file, contentType] = STATIC_FILES[url.pathname];
      const p = join(uiDir, file);
      if (!existsSync(p)) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      res.writeHead(200, { 'Content-Type': contentType, 'Cache-Control': 'no-store' });
      res.end(readFileSync(p, 'utf-8'));
      return;
    }
    if (url.pathname === '/api/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, readOnly: true, standalone: true }));
      return;
    }
    if (url.pathname === '/api/state') {
      const query = Object.fromEntries(url.searchParams.entries());
      const result = buildStatePayload(query, { channelRootOverride });
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(result));
      return;
    }

    res.writeHead(404);
    res.end('Not found');
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT || 4791);
  const server = createStandaloneServer();
  server.listen(port, '127.0.0.1', () => {
    console.log(`[trellis-board standalone] http://127.0.0.1:${port}`);
  });
}
