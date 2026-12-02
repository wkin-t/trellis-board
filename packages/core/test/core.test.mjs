import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  buildInteractionGraph,
  deriveProjectKey,
  evaluateTaskFreshness,
  formatProgressDetail,
  getTrellisChannelDetail,
  listTrellisChannels,
  parseExecutionPlan,
  parseMarkdownChecklist,
  reduceChannelMetadata,
  reduceThreads,
  reduceWorkers,
  safeFileWithin,
  scanTrellisWorkspace,
} from '../src/index.mjs';

test('evaluateTaskFreshness classifies stale, aging, fresh, active, and completed_unarchived', () => {
  const now = Date.UTC(2026, 11, 2, 12, 0, 0);
  const day = 24 * 60 * 60 * 1000;

  const stale = evaluateTaskFreshness({
    status: 'in_progress',
    lastActivityMs: now - 15 * day,
    nowMs: now,
    commitsSinceLastActivity: 25,
    staleDays: 7,
    agingDays: 3,
  });
  assert.equal(stale.freshness, 'stale');
  assert.equal(stale.idleDays, 15);
  assert.ok(stale.staleScore >= 60);
  assert.ok(stale.staleReasons.some((r) => r.includes('15 天')));

  const aging = evaluateTaskFreshness({
    status: 'planning',
    lastActivityMs: now - 4 * day,
    nowMs: now,
    staleDays: 7,
    agingDays: 3,
  });
  assert.equal(aging.freshness, 'aging');

  const active = evaluateTaskFreshness({
    status: 'in_progress',
    lastActivityMs: now - 2 * 60 * 60 * 1000,
    nowMs: now,
    activeSessions: [{ key: 'claude_1', platform: 'claude' }],
    staleDays: 7,
    agingDays: 3,
  });
  assert.equal(active.freshness, 'active');

  const completedUnarchived = evaluateTaskFreshness({
    status: 'completed',
    archived: false,
    lastActivityMs: now - 10 * day,
    nowMs: now,
  });
  assert.equal(completedUnarchived.freshness, 'completed_unarchived');
  assert.ok(completedUnarchived.staleReasons.length > 0);
});

test('safeFileWithin blocks directory traversal outside root', () => {
  const root = mkdtempSync(join(tmpdir(), 'tb-sec-'));
  try {
    const sub = join(root, '.trellis');
    mkdirSync(sub, { recursive: true });
    const inside = join(sub, 'workflow.md');
    writeFileSync(inside, '# wf\n', 'utf-8');

    assert.ok(safeFileWithin(root, inside));
    assert.equal(safeFileWithin(root, join(root, '..', 'outside.txt')), null);
    assert.equal(safeFileWithin(root, 'bad\0path'), null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('scanTrellisWorkspace detects stale tasks, active sessions, archive, and specs', () => {
  const root = mkdtempSync(join(tmpdir(), 'tb-ws-'));
  try {
    const taskOld = join(root, '.trellis', 'tasks', '01-05-forgotten-feature');
    const taskFresh = join(root, '.trellis', 'tasks', '12-01-live-work');
    const taskArch = join(root, '.trellis', 'tasks', 'archive', '2026-10', '10-01-old-done');
    const sessionsDir = join(root, '.trellis', '.runtime', 'sessions');
    const specDir = join(root, '.trellis', 'spec', 'frontend');
    mkdirSync(taskOld, { recursive: true });
    mkdirSync(taskFresh, { recursive: true });
    mkdirSync(taskArch, { recursive: true });
    mkdirSync(sessionsDir, { recursive: true });
    mkdirSync(specDir, { recursive: true });

    const nowMs = Date.UTC(2026, 11, 2, 12, 0, 0);
    const oldDate = new Date(nowMs - 20 * 24 * 60 * 60 * 1000);
    const freshDate = new Date(nowMs - 3 * 60 * 60 * 1000);

    writeFileSync(
      join(taskOld, 'task.json'),
      JSON.stringify({ id: 'forgotten', title: 'Forgotten Feature', status: 'in_progress', priority: 'P1', createdAt: '2026-11-12' }),
      'utf-8'
    );
    writeFileSync(join(taskOld, 'prd.md'), '# PRD\n', 'utf-8');
    utimesSync(join(taskOld, 'task.json'), oldDate, oldDate);
    utimesSync(join(taskOld, 'prd.md'), oldDate, oldDate);
    utimesSync(taskOld, oldDate, oldDate);

    writeFileSync(
      join(taskFresh, 'task.json'),
      JSON.stringify({ id: 'live', title: 'Live Work', status: 'in_progress', priority: 'P0', createdAt: '2026-12-01' }),
      'utf-8'
    );
    utimesSync(join(taskFresh, 'task.json'), freshDate, freshDate);
    utimesSync(taskFresh, freshDate, freshDate);

    writeFileSync(
      join(taskArch, 'task.json'),
      JSON.stringify({ id: 'done', title: 'Old Done', status: 'completed', createdAt: '2026-10-01' }),
      'utf-8'
    );

    writeFileSync(
      join(sessionsDir, 'claude_abc.json'),
      JSON.stringify({ platform: 'claude', current_task: '.trellis/tasks/12-01-live-work', last_seen_at: '2026-12-02T11:00:00Z' }),
      'utf-8'
    );
    writeFileSync(
      join(sessionsDir, 'codex_dead.json'),
      JSON.stringify({ platform: 'codex', current_task: '.trellis/tasks/99-removed', last_seen_at: '2026-11-01T11:00:00Z' }),
      'utf-8'
    );
    writeFileSync(join(specDir, 'index.md'), '# Spec Index\n', 'utf-8');

    const res = scanTrellisWorkspace(root, { nowMs, skipGit: true, staleDays: 7 });
    assert.equal(res.found, true);
    assert.equal(res.summary.totalActive, 2);
    assert.equal(res.summary.staleCount, 1);
    assert.equal(res.summary.sessionActiveCount, 1);
    assert.equal(res.summary.danglingSessionCount, 1);
    assert.equal(res.summary.totalArchived, 1);
    assert.equal(res.tasks[0].dirName, '12-01-live-work');
    assert.equal(res.tasks[0].freshness, 'active');
    assert.equal(res.tasks[1].dirName, '01-05-forgotten-feature');
    assert.equal(res.tasks[1].freshness, 'stale');
    assert.equal(res.specs.length, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('channel reducers handle workers, pending messages, forum threads, and graph', () => {
  const events = [
    { seq: 1, ts: '2026-12-02T01:00:00Z', kind: 'create', by: 'lead', type: 'forum', description: 'Sprint review' },
    { seq: 2, ts: '2026-12-02T01:01:00Z', kind: 'channel', action: 'title', by: 'lead', title: 'Frontend Refactor' },
    { seq: 3, ts: '2026-12-02T01:02:00Z', kind: 'spawned', by: 'lead', as: 'worker-a', provider: 'claude', agent: 'implement' },
    { seq: 4, ts: '2026-12-02T01:03:00Z', kind: 'message', by: 'lead', to: ['worker-a'], text: 'Build header' },
    { seq: 5, ts: '2026-12-02T01:04:00Z', kind: 'turn_started', by: 'worker-a', worker: 'worker-a', inputSeq: 4, turnId: 't1' },
    { seq: 6, ts: '2026-12-02T01:05:00Z', kind: 'message', by: 'lead', to: ['worker-a'], text: 'Also add dark mode' },
    { seq: 7, ts: '2026-12-02T01:06:00Z', kind: 'thread', action: 'opened', by: 'lead', thread: 't-nav', title: 'Nav Design', text: 'Use tabs' },
    { seq: 8, ts: '2026-12-02T01:07:00Z', kind: 'thread', action: 'comment', by: 'worker-a', thread: 't-nav', text: 'Looks good' },
  ];

  const meta = reduceChannelMetadata(events, 'sprint');
  assert.equal(meta.title, 'Frontend Refactor');
  assert.equal(meta.type, 'forum');

  const workers = reduceWorkers(events);
  assert.equal(workers.length, 1);
  assert.equal(workers[0].workerId, 'worker-a');
  assert.equal(workers[0].activity, 'mid-turn');
  assert.equal(workers[0].pendingMessageCount, 1);

  const threads = reduceThreads(events);
  assert.equal(threads.length, 1);
  assert.equal(threads[0].commentCount, 1);

  const graph = buildInteractionGraph(events, workers);
  assert.equal(graph.edges.length, 1);
  assert.equal(graph.edges[0].from, 'lead');
  assert.equal(graph.edges[0].to, 'worker-a');
  assert.equal(graph.edges[0].count, 2);
});

test('listTrellisChannels and getTrellisChannelDetail read from custom channel root', () => {
  const chRoot = mkdtempSync(join(tmpdir(), 'tb-ch-'));
  try {
    const fakeWs = join(chRoot, 'my-proj');
    mkdirSync(fakeWs, { recursive: true });
    const bucket = deriveProjectKey(fakeWs);
    const chDir = join(chRoot, bucket, 'review-room');
    mkdirSync(chDir, { recursive: true });
    writeFileSync(
      join(chDir, 'events.jsonl'),
      [
        JSON.stringify({ seq: 1, ts: '2026-12-02T02:00:00Z', kind: 'create', by: 'lead', type: 'chat', cwd: fakeWs }),
        JSON.stringify({ seq: 2, ts: '2026-12-02T02:01:00Z', kind: 'message', by: 'lead', to: ['codex-1'], text: 'Check PR' }),
      ].join('\n') + '\n',
      'utf-8'
    );

    const listed = listTrellisChannels({ workspacePath: fakeWs, channelRootOverride: chRoot });
    assert.equal(listed.channels.length, 1);
    assert.equal(listed.channels[0].matchesWorkspace, true);

    const detail = getTrellisChannelDetail(bucket, 'review-room', { channelRootOverride: chRoot });
    assert.ok(detail);
    assert.equal(detail.events.length, 2);
    assert.equal(getTrellisChannelDetail('../evil', 'review-room', { channelRootOverride: chRoot }), null);
  } finally {
    rmSync(chRoot, { recursive: true, force: true });
  }
});

test('parseMarkdownChecklist counts real checkboxes and skips fenced code blocks', () => {
  const md = [
    '# Plan',
    '- [x] Setup repo',
    '- [ ] Write tests',
    '```markdown',
    '- [ ] Fake checkbox inside code fence',
    '```',
    '* [X] Add docs',
  ].join('\n');

  const res = parseMarkdownChecklist(md);
  assert.equal(res.total, 3);
  assert.equal(res.done, 2);
  assert.deepEqual(res.pendingTexts, ['Write tests']);
});

test('reduceWorkers extracts live Claude/Codex progress steps and merges stream deltas', () => {
  const events = [
    { seq: 1, ts: '2026-12-02T01:00:00Z', kind: 'spawned', by: 'lead', as: 'coder', provider: 'claude' },
    { seq: 2, ts: '2026-12-02T01:01:00Z', kind: 'message', by: 'lead', to: ['coder'], text: 'Fix login redirect bug' },
    { seq: 3, ts: '2026-12-02T01:01:05Z', kind: 'turn_started', by: 'coder', worker: 'coder', inputSeq: 2, turnId: 't1' },
    { seq: 4, ts: '2026-12-02T01:01:10Z', kind: 'progress', by: 'coder', detail: { tool: 'Read', input_summary: 'src/auth.ts' } },
    { seq: 5, ts: '2026-12-02T01:01:15Z', kind: 'progress', by: 'coder', detail: { kind: 'mcp', server: 'github', tool_name: 'get_pr', input_summary: '#42' } },
    { seq: 6, ts: '2026-12-02T01:01:20Z', kind: 'progress', by: 'coder', detail: { kind: 'commentary', stream_id: 's1', text_delta: 'Checking ' } },
    { seq: 7, ts: '2026-12-02T01:01:21Z', kind: 'progress', by: 'coder', detail: { kind: 'commentary', stream_id: 's1', text_delta: 'callback URL' } },
  ];

  const workers = reduceWorkers(events);
  assert.equal(workers.length, 1);
  assert.equal(workers[0].activeInputPreview, 'Fix login redirect bug');
  assert.equal(workers[0].currentActivity, 'Checking callback URL');
  assert.equal(workers[0].recentSteps.length, 3);
  assert.equal(workers[0].recentSteps[0].label, 'Read: src/auth.ts');
  assert.equal(workers[0].recentSteps[1].label, 'MCP github/get_pr: #42');
  assert.equal(workers[0].recentSteps[2].label, 'Checking callback URL');

  const formatted = formatProgressDetail({ tool: 'shell', status: 'failed', input_summary: 'npm test' });
  assert.equal(formatted.failed, true);
  assert.ok(formatted.label.includes('shell: npm test'));
});

test('parseExecutionPlan extracts orderNote, ordered stages, subgroups, commits, and exact nextStep', () => {
  const md = [
    '# 实施步骤',
    '**执行顺序**：阶段 1 → 阶段 2A → 阶段 3',
    '## 阶段 1：底座',
    '- [x] 新增迁移 V89',
    '- 已提交 `b614260c`。',
    '## 阶段 2：核心拦截',
    '**2A 归档与撤回**',
    '- [x] 补充 close-options 接口',
    '- [ ] 新增 V90 迁移',
    '  - 验证空库约束',
    '**2B 服务端检查**',
    '- [ ] 拦截批量提交',
    '## 阶段 3：验证',
    '- [ ] 跑全量集成测试',
  ].join('\n');

  const plan = parseExecutionPlan(md, 'implement.md');
  assert.ok(plan);
  assert.equal(plan.orderNote, '阶段 1 → 阶段 2A → 阶段 3');
  assert.equal(plan.done, 2);
  assert.equal(plan.total, 5);
  assert.equal(plan.totalStages, 3);
  assert.equal(plan.completedStages, 1);
  assert.equal(plan.currentStageIndex, 2);
  assert.equal(plan.stages[0].status, 'done');
  assert.deepEqual(plan.stages[0].commits, ['b614260c']);
  assert.equal(plan.stages[1].status, 'current');
  assert.equal(plan.stages[1].subgroups.length, 2);
  assert.equal(plan.stages[1].subgroups[0].title, '2A 归档与撤回');
  assert.equal(plan.stages[1].subgroups[0].items[1].isNext, true);
  assert.deepEqual(plan.stages[1].subgroups[0].items[1].notes, ['验证空库约束']);
  assert.equal(plan.nextStep.stageIndex, 2);
  assert.equal(plan.nextStep.subgroupTitle, '2A 归档与撤回');
  assert.equal(plan.nextStep.itemOrder, 2);
  assert.equal(plan.stages[2].status, 'pending');
});

test('scanTrellisWorkspace preserves ordered children across active and archived tasks', () => {
  const root = mkdtempSync(join(tmpdir(), 'tb-tree-'));
  try {
    const parentDir = join(root, '.trellis', 'tasks', '12-01-epic');
    const c2Dir = join(root, '.trellis', 'tasks', '12-01-step2');
    const c1Arch = join(root, '.trellis', 'tasks', 'archive', '2026-11', '11-30-step1');
    mkdirSync(parentDir, { recursive: true });
    mkdirSync(c2Dir, { recursive: true });
    mkdirSync(c1Arch, { recursive: true });

    writeFileSync(
      join(parentDir, 'task.json'),
      JSON.stringify({ id: 'epic', title: 'Epic', status: 'in_progress', children: ['11-30-step1', '12-01-step2'] }),
      'utf-8'
    );
    writeFileSync(
      join(c2Dir, 'task.json'),
      JSON.stringify({ id: 'step2', title: 'Second Step', status: 'in_progress', parent: '12-01-epic' }),
      'utf-8'
    );
    writeFileSync(
      join(c1Arch, 'task.json'),
      JSON.stringify({ id: 'step1', title: 'First Step', status: 'completed' }),
      'utf-8'
    );

    const res = scanTrellisWorkspace(root, { skipGit: true });
    const epic = res.tasks.find((t) => t.dirName === '12-01-epic');
    assert.ok(epic);
    assert.equal(epic.orderedChildren.length, 2);
    assert.equal(epic.orderedChildren[0].order, 1);
    assert.equal(epic.orderedChildren[0].dirName, '11-30-step1');
    assert.equal(epic.orderedChildren[0].archived, true);
    assert.equal(epic.orderedChildren[1].order, 2);
    assert.equal(epic.orderedChildren[1].dirName, '12-01-step2');
    assert.equal(epic.subtaskProgress.done, 1);
    assert.equal(epic.subtaskProgress.total, 2);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('evaluateTaskFreshness does not falsely mark 0-2 day active tasks stale in high-commit repos', () => {
  const now = Date.UTC(2026, 11, 2, 12, 0, 0);
  const day = 24 * 60 * 60 * 1000;

  const recentHighVelocity = evaluateTaskFreshness({
    status: 'in_progress',
    lastActivityMs: now - 2 * day,
    nowMs: now,
    commitsSinceLastActivity: 35,
    staleDays: 7,
    agingDays: 3,
  });
  assert.equal(recentHighVelocity.freshness, 'fresh');
  assert.equal(recentHighVelocity.staleReasons.length, 0);
});
