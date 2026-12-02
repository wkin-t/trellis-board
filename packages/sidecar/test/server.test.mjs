import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildStatePayload } from '../src/server.mjs';
import { createStandaloneServer } from '../src/standalone.mjs';

test('buildStatePayload returns deterministic ETag and unchanged short-circuit', () => {
  const ws = mkdtempSync(join(tmpdir(), 'tb-srv-'));
  try {
    const taskDir = join(ws, '.trellis', 'tasks', '12-01-demo');
    mkdirSync(taskDir, { recursive: true });
    writeFileSync(
      join(taskDir, 'task.json'),
      JSON.stringify({ id: 'demo', title: 'Demo Task', status: 'planning', priority: 'P1', createdAt: '2026-12-01' }),
      'utf-8'
    );

    const nowMs = Date.UTC(2026, 11, 2, 12, 0, 0);
    const first = buildStatePayload({ workspace: ws, staleDays: '7' }, { nowMs, channelRootOverride: join(ws, 'no-ch') });
    assert.equal(first.readOnly, true);
    assert.equal(first.project.found, true);
    assert.equal(first.project.tasks.length, 1);
    assert.ok(first.etag);

    const second = buildStatePayload(
      { workspace: ws, staleDays: '7', etag: first.etag },
      { nowMs: nowMs + 5000, channelRootOverride: join(ws, 'no-ch') }
    );
    assert.deepEqual(second, { unchanged: true, etag: first.etag });
  } finally {
    rmSync(ws, { recursive: true, force: true });
  }
});

test('standalone server enforces GET-only read-only contract', async () => {
  const server = createStandaloneServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    const health = await fetch(`http://127.0.0.1:${port}/api/health`);
    assert.equal(health.status, 200);
    const body = await health.json();
    assert.equal(body.readOnly, true);

    const postResp = await fetch(`http://127.0.0.1:${port}/api/state`, { method: 'POST' });
    assert.equal(postResp.status, 405);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
