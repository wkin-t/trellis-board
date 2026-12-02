/**
 * Read-only Trellis Channel scanner & state reducers:
 *  - Discovers channels under `~/.trellis/channels/` (or `TRELLIS_CHANNEL_ROOT`)
 *  - Matches channels to the current workspace project bucket (`projectKey(cwd)`)
 *  - Parses `events.jsonl` and reduces metadata, worker registry, forum threads, and mention/target graph
 */
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { isSafeSegment, safeReadDir, safeStat } from './security.mjs';

export const GLOBAL_PROJECT_KEY = '_global';
const LEGACY_PROJECT_KEY = '_legacy';
const TERMINAL_LIFECYCLES = new Set(['done', 'error', 'killed', 'crashed']);

// Per-file parse cache keyed by path + mtime + size so repeated polls do zero re-parsing.
const eventsCache = new Map();

export function getChannelRoot(overrideRoot) {
  if (typeof overrideRoot === 'string' && overrideRoot.trim()) {
    return resolve(overrideRoot.trim());
  }
  const env = process.env.TRELLIS_CHANNEL_ROOT;
  if (env && env.trim()) return resolve(env.trim());
  return join(homedir(), '.trellis', 'channels');
}

/**
 * Matches `@mindfoldhq/trellis-core/channel` `projectKey(cwd)` convention.
 */
export function deriveProjectKey(cwd) {
  if (!cwd || typeof cwd !== 'string') return null;
  const abs = resolve(cwd);
  return abs.replace(/[\\/_]/g, '-').replace(/[^A-Za-z0-9.-]/g, '-');
}

export function readEventsJsonl(eventsFile) {
  const st = safeStat(eventsFile);
  if (!st.isFile) {
    eventsCache.delete(eventsFile);
    return { events: [], mtimeMs: 0, size: 0 };
  }
  const cacheKey = `${st.mtimeMs}:${st.size}`;
  const hit = eventsCache.get(eventsFile);
  if (hit && hit.key === cacheKey) {
    return { events: hit.events, mtimeMs: st.mtimeMs, size: st.size };
  }

  let raw = '';
  try {
    raw = readFileSync(eventsFile, 'utf-8');
  } catch {
    return { events: [], mtimeMs: 0, size: 0 };
  }

  const events = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === 'object') {
        events.push(parsed);
      }
    } catch {
      // Tolerate partial trailing line during concurrent append
    }
  }

  if (eventsCache.size > 128) {
    eventsCache.delete(eventsCache.keys().next().value);
  }
  eventsCache.set(eventsFile, { key: cacheKey, events });
  return { events, mtimeMs: st.mtimeMs, size: st.size };
}

function normalizeTargets(to) {
  if (Array.isArray(to)) {
    return to.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim());
  }
  if (typeof to === 'string' && to.trim()) {
    return [to.trim()];
  }
  return [];
}

/**
 * Reduce channel-level metadata from durable events.
 */
export function reduceChannelMetadata(events, fallbackName = '') {
  const meta = {
    name: fallbackName,
    title: null,
    type: 'chat',
    cwd: null,
    task: null,
    description: null,
    labels: [],
    ephemeral: false,
    createdAt: null,
    createdBy: null,
    contextCount: 0,
  };

  const contextKeys = new Set();

  for (const ev of events) {
    if (ev.kind === 'create') {
      meta.type = ev.type === 'forum' ? 'forum' : 'chat';
      meta.cwd = typeof ev.cwd === 'string' ? ev.cwd : meta.cwd;
      meta.task = typeof ev.task === 'string' ? ev.task : meta.task;
      meta.description = typeof ev.description === 'string' ? ev.description : meta.description;
      meta.labels = Array.isArray(ev.labels) ? ev.labels.filter((l) => typeof l === 'string') : [];
      meta.ephemeral = Boolean(ev.ephemeral);
      meta.createdAt = typeof ev.ts === 'string' ? ev.ts : meta.createdAt;
      meta.createdBy = typeof ev.by === 'string' ? ev.by : meta.createdBy;
      const initialCtx = Array.isArray(ev.context) ? ev.context : Array.isArray(ev.linkedContext) ? ev.linkedContext : [];
      for (const c of initialCtx) {
        contextKeys.add(JSON.stringify(c));
      }
    } else if (ev.kind === 'channel' && ev.action === 'title') {
      meta.title = typeof ev.title === 'string' && ev.title.trim() ? ev.title.trim() : null;
    } else if (ev.kind === 'context' && ev.target === 'channel' && Array.isArray(ev.context)) {
      for (const c of ev.context) {
        const key = JSON.stringify(c);
        if (ev.action === 'delete') contextKeys.delete(key);
        else contextKeys.add(key);
      }
    }
  }

  meta.contextCount = contextKeys.size;
  return meta;
}

/**
 * Project durable channel events into worker lifecycle & turn activity states.
 */
export function reduceWorkers(events) {
  const map = new Map();
  const messageEvents = [];

  function ensureWorker(workerId, ev) {
    if (!map.has(workerId)) {
      map.set(workerId, {
        workerId,
        agent: null,
        provider: null,
        lifecycle: 'running',
        terminal: false,
        activity: 'idle',
        activeTurnId: null,
        activeTurnStartedAt: null,
        inboxPolicy: 'explicitOnly',
        spawnedAt: ev?.ts || null,
        updatedAt: ev?.ts || null,
        startedBy: null,
        idleSince: ev?.ts || null,
        lastConsumedSeq: 0,
        pendingMessageCount: 0,
        messageCount: 0,
        turnCount: 0,
        exitCode: null,
        signal: null,
        reason: null,
        error: null,
        lastSeq: Number(ev?.seq) || 0,
      });
    }
    return map.get(workerId);
  }

  for (const ev of events) {
    const seq = Number(ev.seq) || 0;
    const ts = typeof ev.ts === 'string' ? ev.ts : null;

    if (ev.kind === 'spawned' || ev.kind === 'respawned') {
      const id = String(ev.as || ev.by || '').trim();
      if (!id) continue;
      const w = ensureWorker(id, ev);
      w.agent = typeof ev.agent === 'string' ? ev.agent : w.agent;
      w.provider = typeof ev.provider === 'string' ? ev.provider : w.provider;
      w.inboxPolicy = typeof ev.inboxPolicy === 'string' ? ev.inboxPolicy : (w.inboxPolicy || 'explicitOnly');
      w.lifecycle = 'running';
      w.terminal = false;
      w.activity = 'idle';
      w.activeTurnId = null;
      w.activeTurnStartedAt = null;
      w.spawnedAt = ts || w.spawnedAt;
      w.startedBy = typeof ev.by === 'string' ? ev.by : w.startedBy;
      w.idleSince = ts;
      w.error = null;
      w.reason = null;
      w.updatedAt = ts || w.updatedAt;
      w.lastSeq = seq;
    } else if (ev.kind === 'turn_started') {
      const id = String(ev.worker || ev.by || '').trim();
      if (!id) continue;
      const w = ensureWorker(id, ev);
      w.lifecycle = 'running';
      w.terminal = false;
      w.activity = 'mid-turn';
      w.activeTurnId = typeof ev.turnId === 'string' ? ev.turnId : null;
      w.activeTurnStartedAt = ts;
      w.idleSince = null;
      w.turnCount += 1;
      if (Number.isFinite(ev.inputSeq)) {
        w.lastConsumedSeq = Math.max(w.lastConsumedSeq, Number(ev.inputSeq));
      }
      w.updatedAt = ts || w.updatedAt;
      w.lastSeq = seq;
    } else if (ev.kind === 'turn_finished') {
      const id = String(ev.worker || ev.by || '').trim();
      if (!id) continue;
      const w = ensureWorker(id, ev);
      w.activity = 'idle';
      w.activeTurnId = null;
      w.activeTurnStartedAt = null;
      w.idleSince = ts;
      if (Number.isFinite(ev.inputSeq)) {
        w.lastConsumedSeq = Math.max(w.lastConsumedSeq, Number(ev.inputSeq));
      }
      w.updatedAt = ts || w.updatedAt;
      w.lastSeq = seq;
    } else if (ev.kind === 'interrupted') {
      const id = String(ev.worker || ev.by || '').trim();
      if (!id) continue;
      const w = ensureWorker(id, ev);
      if (ev.outcome === 'interrupted') {
        w.activity = 'idle';
        w.activeTurnId = null;
        w.activeTurnStartedAt = null;
        w.idleSince = ts;
      }
      w.updatedAt = ts || w.updatedAt;
      w.lastSeq = seq;
    } else if (ev.kind === 'done') {
      const id = String(ev.by || '').trim();
      if (!id || !map.has(id)) continue;
      const w = map.get(id);
      w.lifecycle = 'done';
      w.terminal = true;
      w.activity = 'idle';
      w.idleSince = null;
      w.exitCode = Number.isFinite(ev.exit_code) ? ev.exit_code : 0;
      w.updatedAt = ts || w.updatedAt;
      w.lastSeq = seq;
    } else if (ev.kind === 'error') {
      const id = String(ev.by || '').trim();
      if (!id) continue;
      const w = ensureWorker(id, ev);
      w.lifecycle = 'error';
      w.terminal = true;
      w.activity = 'idle';
      w.idleSince = null;
      w.error = typeof ev.message === 'string' ? ev.message : 'Unknown error';
      w.exitCode = Number.isFinite(ev.exit_code) ? ev.exit_code : w.exitCode;
      w.signal = typeof ev.exit_signal === 'string' ? ev.exit_signal : w.signal;
      w.updatedAt = ts || w.updatedAt;
      w.lastSeq = seq;
    } else if (ev.kind === 'killed') {
      const id = String(ev.worker || ev.by || '').trim();
      if (!id) continue;
      const w = ensureWorker(id, ev);
      w.lifecycle = ev.reason === 'crash' ? 'crashed' : 'killed';
      w.terminal = true;
      w.activity = 'idle';
      w.idleSince = null;
      w.reason = typeof ev.reason === 'string' ? ev.reason : 'killed';
      w.signal = typeof ev.signal === 'string' ? ev.signal : w.signal;
      w.updatedAt = ts || w.updatedAt;
      w.lastSeq = seq;
    } else if (ev.kind === 'message') {
      messageEvents.push(ev);
      const sender = String(ev.by || '').trim();
      if (sender && map.has(sender)) {
        map.get(sender).messageCount += 1;
        map.get(sender).updatedAt = ts || map.get(sender).updatedAt;
      }
    }
  }

  // Compute pending unread message count per non-terminal worker
  for (const w of map.values()) {
    if (w.terminal || TERMINAL_LIFECYCLES.has(w.lifecycle)) {
      w.pendingMessageCount = 0;
      continue;
    }
    let pending = 0;
    for (const msg of messageEvents) {
      const seq = Number(msg.seq) || 0;
      if (seq <= w.lastConsumedSeq) continue;
      if (msg.by === w.workerId) continue;
      const targets = normalizeTargets(msg.to);
      if (targets.includes(w.workerId) || (w.inboxPolicy === 'all' && targets.length === 0)) {
        pending += 1;
      }
    }
    w.pendingMessageCount = pending;
  }

  const lifecycleRank = (w) => {
    if (!w.terminal && w.activity === 'mid-turn') return 0;
    if (!w.terminal) return 1;
    if (w.lifecycle === 'error' || w.lifecycle === 'crashed') return 2;
    if (w.lifecycle === 'done') return 3;
    return 4;
  };

  return [...map.values()].sort((a, b) => {
    const diff = lifecycleRank(a) - lifecycleRank(b);
    if (diff !== 0) return diff;
    return a.workerId.localeCompare(b.workerId);
  });
}

/**
 * Reduce structured Forum threads from `thread` events.
 */
export function reduceThreads(events) {
  const threads = new Map();
  const aliases = new Map();

  function resolveKey(rawKey) {
    let cur = String(rawKey || '').trim();
    const seen = new Set();
    while (aliases.has(cur) && !seen.has(cur)) {
      seen.add(cur);
      cur = aliases.get(cur);
    }
    return cur;
  }

  for (const ev of events) {
    if (ev.kind !== 'thread' || typeof ev.thread !== 'string') continue;
    const key = resolveKey(ev.thread);
    if (!key) continue;

    if (ev.action === 'rename' && typeof ev.newThread === 'string' && ev.newThread.trim()) {
      const nextKey = ev.newThread.trim();
      const existing = threads.get(key);
      if (existing) {
        threads.delete(key);
        existing.id = nextKey;
        threads.set(nextKey, existing);
      }
      aliases.set(key, nextKey);
      continue;
    }

    if (!threads.has(key)) {
      threads.set(key, {
        id: key,
        title: ev.title || key,
        status: 'open',
        labels: [],
        assignees: [],
        summary: null,
        openedBy: ev.by || 'unknown',
        openedAt: ev.ts || null,
        updatedAt: ev.ts || null,
        commentCount: 0,
        timeline: [],
      });
    }

    const t = threads.get(key);
    if (typeof ev.title === 'string' && ev.title.trim()) t.title = ev.title.trim();
    if (typeof ev.status === 'string' && ev.status.trim()) t.status = ev.status.trim();
    if (Array.isArray(ev.labels)) t.labels = ev.labels.filter((l) => typeof l === 'string');
    if (Array.isArray(ev.assignees)) t.assignees = ev.assignees.filter((a) => typeof a === 'string');
    if (typeof ev.summary === 'string') t.summary = ev.summary;
    if (ev.action === 'comment') t.commentCount += 1;
    t.updatedAt = ev.ts || t.updatedAt;
    t.timeline.push({
      seq: Number(ev.seq) || 0,
      ts: ev.ts || null,
      by: ev.by || 'unknown',
      action: ev.action || 'comment',
      text: ev.text || ev.description || ev.summary || '',
      status: ev.status || null,
    });
  }

  return [...threads.values()].sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
}

/**
 * Build directed interaction graph (`by -> to`) from channel messages.
 */
export function buildInteractionGraph(events, workers) {
  const nodes = new Map();
  const edges = new Map();

  for (const w of workers) {
    nodes.set(w.workerId, {
      id: w.workerId,
      role: 'worker',
      lifecycle: w.lifecycle,
      activity: w.activity,
      terminal: w.terminal,
      provider: w.provider,
      posts: w.messageCount,
    });
  }

  function touchNode(name) {
    if (!name) return;
    if (!nodes.has(name)) {
      nodes.set(name, {
        id: name,
        role: name === 'coordinator' || name === 'lead' || name === 'user' ? 'coordinator' : 'participant',
        lifecycle: 'running',
        activity: 'idle',
        terminal: false,
        provider: null,
        posts: 0,
      });
    }
  }

  for (const ev of events) {
    if (ev.kind !== 'message') continue;
    const from = String(ev.by || '').trim();
    if (!from) continue;
    touchNode(from);
    if (!workers.some((w) => w.workerId === from)) {
      nodes.get(from).posts += 1;
    }

    const targets = normalizeTargets(ev.to);
    for (const to of targets) {
      if (to === from) continue;
      touchNode(to);
      const edgeKey = `${from}\u2192${to}`;
      if (!edges.has(edgeKey)) {
        edges.set(edgeKey, { from, to, count: 0, lastSeq: 0 });
      }
      const edge = edges.get(edgeKey);
      edge.count += 1;
      edge.lastSeq = Math.max(edge.lastSeq, Number(ev.seq) || 0);
    }
  }

  return {
    nodes: [...nodes.values()],
    edges: [...edges.values()],
  };
}

/**
 * List all discovered Trellis channels across project buckets, tagging those matching current workspace.
 */
export function listTrellisChannels({ workspacePath = null, channelRootOverride = null } = {}) {
  const root = getChannelRoot(channelRootOverride);
  const currentBucket = workspacePath ? deriveProjectKey(workspacePath) : null;
  if (!safeStat(root).isDirectory) {
    return { root, currentBucket, channels: [] };
  }

  const buckets = [];
  for (const entry of safeReadDir(root)) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    buckets.push(entry.name);
  }

  const channels = [];
  for (const bucket of buckets) {
    const bucketDir = join(root, bucket);
    for (const chEntry of safeReadDir(bucketDir)) {
      if (!chEntry.isDirectory() || !isSafeSegment(chEntry.name)) continue;
      const evPath = join(bucketDir, chEntry.name, 'events.jsonl');
      if (!safeStat(evPath).isFile) continue;

      const { events, mtimeMs } = readEventsJsonl(evPath);
      const meta = reduceChannelMetadata(events, chEntry.name);
      const workers = reduceWorkers(events);
      const activeWorkers = workers.filter((w) => !w.terminal).length;
      const midTurnWorkers = workers.filter((w) => !w.terminal && w.activity === 'mid-turn').length;
      const messageCount = events.filter((e) => e.kind === 'message').length;
      const lastEvent = events[events.length - 1] || null;

      let scope = 'other';
      if (currentBucket && bucket === currentBucket) scope = 'project';
      else if (bucket === GLOBAL_PROJECT_KEY) scope = 'global';
      else if (bucket === LEGACY_PROJECT_KEY) scope = 'legacy';

      channels.push({
        id: `${bucket}/${chEntry.name}`,
        bucket,
        name: chEntry.name,
        title: meta.title || chEntry.name,
        type: meta.type,
        scope,
        matchesWorkspace: scope === 'project',
        cwd: meta.cwd,
        task: meta.task,
        description: meta.description,
        labels: meta.labels,
        ephemeral: meta.ephemeral,
        eventCount: events.length,
        messageCount,
        workerCount: workers.length,
        activeWorkers,
        midTurnWorkers,
        lastSeq: Number(lastEvent?.seq) || 0,
        lastEventAt: lastEvent?.ts || (mtimeMs ? new Date(mtimeMs).toISOString() : null),
        mtimeMs,
      });
    }
  }

  const scopeRank = { project: 0, global: 1, other: 2, legacy: 3 };
  channels.sort((a, b) => {
    const sr = (scopeRank[a.scope] ?? 9) - (scopeRank[b.scope] ?? 9);
    if (sr !== 0) return sr;
    if (b.activeWorkers !== a.activeWorkers) return b.activeWorkers - a.activeWorkers;
    return b.mtimeMs - a.mtimeMs;
  });

  return { root, currentBucket, channels };
}

/**
 * Load full read-only snapshot for one specific Trellis channel.
 */
export function getTrellisChannelDetail(bucket, name, { channelRootOverride = null, limit = 300 } = {}) {
  if (!isSafeSegment(bucket) || !isSafeSegment(name)) {
    return null;
  }
  const root = getChannelRoot(channelRootOverride);
  const evPath = join(root, bucket, name, 'events.jsonl');
  if (!safeStat(evPath).isFile) {
    return null;
  }

  const { events, mtimeMs } = readEventsJsonl(evPath);
  const meta = reduceChannelMetadata(events, name);
  const workers = reduceWorkers(events);
  const threads = meta.type === 'forum' ? reduceThreads(events) : [];
  const graph = buildInteractionGraph(events, workers);

  const maxItems = Math.max(20, Math.min(1000, Number(limit) || 300));
  const truncatedCount = Math.max(0, events.length - maxItems);
  const tailEvents = truncatedCount > 0 ? events.slice(-maxItems) : events;

  const formattedEvents = tailEvents.map((ev) => ({
    seq: Number(ev.seq) || 0,
    ts: typeof ev.ts === 'string' ? ev.ts : null,
    kind: String(ev.kind || 'unknown'),
    by: String(ev.by || 'system'),
    to: normalizeTargets(ev.to),
    text: typeof ev.text === 'string'
      ? ev.text
      : typeof ev.message === 'string'
        ? ev.message
        : typeof ev.description === 'string'
          ? ev.description
          : typeof ev.summary === 'string'
            ? ev.summary
            : '',
    worker: typeof ev.worker === 'string' ? ev.worker : typeof ev.as === 'string' ? ev.as : null,
    action: typeof ev.action === 'string' ? ev.action : null,
    thread: typeof ev.thread === 'string' ? ev.thread : null,
    outcome: typeof ev.outcome === 'string' ? ev.outcome : null,
    reason: typeof ev.reason === 'string' ? ev.reason : null,
    provider: typeof ev.provider === 'string' ? ev.provider : null,
    agent: typeof ev.agent === 'string' ? ev.agent : null,
    detail: ev.detail && typeof ev.detail === 'object' ? ev.detail : null,
  }));

  return {
    id: `${bucket}/${name}`,
    bucket,
    name,
    meta,
    workers,
    threads,
    graph,
    totalEvents: events.length,
    truncatedCount,
    events: formattedEvents,
    mtimeMs,
  };
}
