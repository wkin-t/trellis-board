/**
 * Read-only Trellis project scanner:
 *  - .trellis/tasks/* (active tasks + ordered execution plan + ordered child task tree + stale radar + git drift)
 *  - .trellis/tasks/archive/* (lightweight recent archived history)
 *  - .trellis/.runtime/sessions/*.json + legacy .current-task (active session bindings)
 *  - .trellis/spec/** and .trellis/workspace/** (specs & developer journals)
 *  - Read-only git working-tree dirty files (live editing progress)
 */
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { basename, join, relative } from 'node:path';
import {
  findTrellisRoot,
  normalizeWorkspaceInput,
  safeFileWithin,
  safeReadDir,
  safeReadJson,
  safeReadText,
  safeStat,
  toSafeFileUri,
} from './security.mjs';

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

const DOC_PRIORITY = [
  'implement.md',
  'prd.md',
  'design.md',
  'prompts.md',
  'handoff-prompt.md',
  'task.json',
  'implement.jsonl',
  'check.jsonl',
];

const CHECKLIST_FILE_ORDER = ['implement.md', 'prd.md', 'design.md', 'handoff-prompt.md'];
const COMPLETED_STATUSES = new Set(['completed', 'done', 'cancelled', 'canceled', 'archived']);

const gitLogCache = new Map();
const gitStatusCache = new Map();
const relatedDriftCache = new Map();
const archiveScanCache = new Map();
const taskDiskCache = new Map();
const docsTreeCache = new Map();
const GIT_LOG_CACHE_TTL_MS = 30_000;
const GIT_STATUS_CACHE_TTL_MS = 10_000;
const ARCHIVE_CACHE_TTL_MS = 60_000;
const DOCS_CACHE_TTL_MS = 30_000;

export function inferTaskPhase(status) {
  switch (String(status || '').toLowerCase()) {
    case 'planning':
    case 'plan':
    case 'todo':
    case 'draft':
      return 'plan';
    case 'in_progress':
    case 'in-progress':
    case 'active':
    case 'implementing':
      return 'implement';
    case 'review':
    case 'in_review':
    case 'checking':
      return 'review';
    case 'completed':
    case 'done':
      return 'completed';
    case 'cancelled':
    case 'canceled':
    case 'archived':
      return 'archived';
    default:
      return 'unknown';
  }
}

export function parseDateMs(value) {
  if (!value) return null;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const isoDateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (isoDateOnly) {
    const dt = new Date(Number(isoDateOnly[1]), Number(isoDateOnly[2]) - 1, Number(isoDateOnly[3]), 12, 0, 0);
    return Number.isNaN(dt.getTime()) ? null : dt.getTime();
  }
  const parsed = Date.parse(trimmed);
  return Number.isNaN(parsed) ? null : parsed;
}

/**
 * Parse flat Markdown checklist counts (`- [x]` / `- [ ]`) while skipping fenced code blocks.
 */
export function parseMarkdownChecklist(markdownText) {
  if (typeof markdownText !== 'string' || !markdownText) {
    return { done: 0, total: 0, pendingTexts: [] };
  }
  let inFence = false;
  let done = 0;
  let total = 0;
  const pendingTexts = [];

  for (const rawLine of markdownText.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (/^(`{3,}|~{3,})/.test(trimmed)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const match = /^\s*[-*+]\s+\[([ xX])\]\s+(.+?)\s*$/.exec(rawLine);
    if (!match) continue;
    total += 1;
    if (match[1].toLowerCase() === 'x') {
      done += 1;
    } else if (pendingTexts.length < 6) {
      pendingTexts.push(match[2].replace(/\s+/g, ' ').slice(0, 140));
    }
  }

  return { done, total, pendingTexts };
}

function summarizeStepText(rawText) {
  const cleaned = String(rawText || '').replace(/\s+/g, ' ').trim();
  // Keep a readable concise headline while preserving full text for hover/expand.
  const firstClause = cleaned.split(/(?<=[。；！？!?])\s+/)[0] || cleaned;
  const short = firstClause.length > 130 ? `${firstClause.slice(0, 129)}…` : firstClause;
  return { short, full: cleaned.slice(0, 600) };
}

/**
 * Parse an ordered execution plan (stages -> optional sub-groups -> ordered checklist items)
 * from a task's `implement.md` (or fallback markdown file).
 */
export function parseExecutionPlan(markdownText, sourceFile = 'implement.md') {
  if (typeof markdownText !== 'string' || !markdownText.trim()) {
    return null;
  }

  let inFence = false;
  let orderNote = null;
  const stages = [];
  let currentStage = null;
  let currentSubgroup = null;
  let currentItem = null;

  function ensureStage(title) {
    currentStage = {
      index: stages.length + 1,
      title,
      done: 0,
      total: 0,
      percent: 0,
      status: 'pending', // 'done' | 'current' | 'in_progress' | 'pending'
      commits: [],
      subgroups: [],
    };
    stages.push(currentStage);
    currentSubgroup = null;
    currentItem = null;
    return currentStage;
  }

  function ensureSubgroup(title = '') {
    if (!currentStage) ensureStage('执行步骤');
    if (!currentSubgroup || (title && currentSubgroup.title !== title)) {
      currentSubgroup = {
        title,
        done: 0,
        total: 0,
        items: [],
      };
      currentStage.subgroups.push(currentSubgroup);
    }
    return currentSubgroup;
  }

  for (const rawLine of markdownText.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (/^(`{3,}|~{3,})/.test(trimmed)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;

    // Capture explicit execution-order note near top of doc, e.g. "**执行顺序**：A → B → C"
    if (!orderNote) {
      const orderMatch = /^(?:\*\*)?(?:执行顺序|实施顺序|推进顺序|Execution Order)(?:\*\*)?\s*[：:]\s*(.+)$/i.exec(trimmed);
      if (orderMatch) {
        orderNote = orderMatch[1].replace(/\*\*/g, '').trim().slice(0, 260);
        continue;
      }
    }

    // Major stage heading: `## ...`
    const h2 = /^##\s+(.+?)\s*$/.exec(trimmed);
    if (h2) {
      ensureStage(h2[1].replace(/\*\*/g, '').trim());
      continue;
    }

    // Sub-stage heading: `### ...` or standalone bold line `**2A ...**` inside a stage
    const h3 = /^###\s+(.+?)\s*$/.exec(trimmed);
    if (h3 && currentStage) {
      currentSubgroup = null;
      ensureSubgroup(h3[1].replace(/\*\*/g, '').trim());
      currentItem = null;
      continue;
    }

    const boldSub = /^\*\*([^*]{2,90})\*\*\s*$/.exec(trimmed);
    if (boldSub && currentStage) {
      currentSubgroup = null;
      ensureSubgroup(boldSub[1].trim());
      currentItem = null;
      continue;
    }

    // Top-level or indented checkbox item
    const checkMatch = /^(\s*)[-*+]\s+\[([ xX])\]\s+(.+?)\s*$/.exec(rawLine);
    if (checkMatch) {
      const indent = checkMatch[1].length;
      const checked = checkMatch[2].toLowerCase() === 'x';
      const { short, full } = summarizeStepText(checkMatch[3]);
      const sg = ensureSubgroup('');
      const item = {
        order: sg.items.length + 1,
        done: checked,
        indent,
        text: short,
        fullText: full,
        notes: [],
      };
      sg.items.push(item);
      sg.total += 1;
      currentStage.total += 1;
      if (checked) {
        sg.done += 1;
        currentStage.done += 1;
      }
      currentItem = item;
      continue;
    }

    // Capture commit references on result lines inside a stage, e.g. `- 已提交 \`b614260c\``
    if (currentStage) {
      const commitMatch = /(?:已提交|提交)\s*`([0-9a-f]{7,12})`/i.exec(trimmed);
      if (commitMatch && !currentStage.commits.includes(commitMatch[1])) {
        currentStage.commits.push(commitMatch[1]);
      }
      // Capture indented sub-bullets belonging to the current checklist item (up to 3 concise lines)
      const subBullet = /^(\s{2,})[-*+]\s+(.+?)\s*$/.exec(rawLine);
      if (subBullet && currentItem && currentItem.notes.length < 3) {
        currentItem.notes.push(summarizeStepText(subBullet[2]).short);
      }
    }
  }

  // Keep only stages that contain checklist items
  const activeStages = stages
    .filter((st) => st.total > 0)
    .map((st, idx) => ({
      ...st,
      index: idx + 1,
      subgroups: st.subgroups.filter((sg) => sg.items.length > 0),
      percent: Math.round((st.done / st.total) * 100),
    }));

  if (activeStages.length === 0) return null;

  let totalDone = 0;
  let totalItems = 0;
  let currentStageIndex = -1;
  let nextStep = null;

  for (let i = 0; i < activeStages.length; i++) {
    const st = activeStages[i];
    totalDone += st.done;
    totalItems += st.total;

    if (st.done === st.total) {
      st.status = 'done';
    } else if (currentStageIndex === -1) {
      currentStageIndex = i;
      st.status = 'current';
      // Locate the first unchecked item in this stage as the exact next step
      for (const sg of st.subgroups) {
        const firstPending = sg.items.find((it) => !it.done);
        if (firstPending) {
          firstPending.isNext = true;
          nextStep = {
            stageIndex: st.index,
            stageTitle: st.title,
            subgroupTitle: sg.title || null,
            itemOrder: firstPending.order,
            text: firstPending.text,
          };
          break;
        }
      }
    } else if (st.done > 0) {
      st.status = 'in_progress';
    } else {
      st.status = 'pending';
    }
  }

  return {
    sourceFile,
    orderNote,
    done: totalDone,
    total: totalItems,
    percent: totalItems > 0 ? Math.round((totalDone / totalItems) * 100) : 0,
    completedStages: activeStages.filter((s) => s.status === 'done').length,
    totalStages: activeStages.length,
    currentStageIndex: currentStageIndex === -1 ? null : currentStageIndex + 1,
    currentStageTitle: currentStageIndex === -1 ? null : activeStages[currentStageIndex].title,
    nextStep,
    stages: activeStages,
  };
}

function collectTaskProgress(taskDir, files) {
  const mdFiles = files.filter((f) => !f.relPath.includes('/') && f.name.toLowerCase().endsWith('.md'));
  mdFiles.sort((a, b) => {
    const ia = CHECKLIST_FILE_ORDER.indexOf(a.name.toLowerCase());
    const ib = CHECKLIST_FILE_ORDER.indexOf(b.name.toLowerCase());
    if (ia !== -1 && ib !== -1) return ia - ib;
    if (ia !== -1) return -1;
    if (ib !== -1) return 1;
    return a.name.localeCompare(b.name);
  });

  let executionPlan = null;
  let total = 0;
  let done = 0;
  const byFile = [];
  const nextItems = [];

  for (const f of mdFiles.slice(0, 8)) {
    const text = safeReadText(join(taskDir, f.relPath), 256 * 1024);
    if (!text) continue;

    // Prefer `implement.md` for the ordered execution plan; fall back to first md with checkboxes.
    if (!executionPlan && (f.name.toLowerCase() === 'implement.md' || f.name.toLowerCase() === 'prd.md')) {
      const plan = parseExecutionPlan(text, f.relPath);
      if (plan) executionPlan = plan;
    }

    const res = parseMarkdownChecklist(text);
    if (res.total === 0) continue;
    total += res.total;
    done += res.done;
    byFile.push({ file: f.relPath, done: res.done, total: res.total });
    for (const itemText of res.pendingTexts) {
      if (nextItems.length < 4) {
        nextItems.push({ file: f.relPath, text: itemText });
      }
    }
  }

  // If executionPlan came from implement.md, make the card headline progress reflect executionPlan
  // instead of mixing PRD acceptance checkboxes into implementation step counts.
  const primaryDone = executionPlan ? executionPlan.done : done;
  const primaryTotal = executionPlan ? executionPlan.total : total;

  return {
    progress: {
      sourceFile: executionPlan ? executionPlan.sourceFile : (byFile[0]?.file || null),
      done: primaryDone,
      total: primaryTotal,
      percent: primaryTotal > 0 ? Math.round((primaryDone / primaryTotal) * 100) : null,
      allDocsDone: done,
      allDocsTotal: total,
      byFile,
      nextItems,
    },
    executionPlan,
  };
}

function runGitReadOnly(cwd, args, timeoutMs = 1500) {
  try {
    return execFileSync('git', args, {
      cwd,
      encoding: 'utf-8',
      timeout: timeoutMs,
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
    });
  } catch {
    return null;
  }
}

function parsePorcelainStatus(raw, repoRoot) {
  const files = [];
  let modified = 0;
  let added = 0;
  let untracked = 0;
  let deleted = 0;

  if (typeof raw !== 'string' || !raw) {
    return { total: 0, modified: 0, added: 0, untracked: 0, deleted: 0, files: [] };
  }

  for (const line of raw.split(/\r?\n/)) {
    if (line.length < 4) continue;
    const code = line.slice(0, 2);
    let filePath = line.slice(3).trim();
    const arrowIdx = filePath.indexOf(' -> ');
    if (arrowIdx !== -1) filePath = filePath.slice(arrowIdx + 4).trim();
    if (filePath.startsWith('"') && filePath.endsWith('"')) {
      filePath = filePath.slice(1, -1);
    }
    const cleanPath = filePath.replace(/\\/g, '/');

    let kind = 'modified';
    if (code === '??') {
      kind = 'untracked';
      untracked += 1;
    } else if (code.includes('D')) {
      kind = 'deleted';
      deleted += 1;
    } else if (code.includes('A')) {
      kind = 'added';
      added += 1;
    } else {
      modified += 1;
    }

    if (files.length < 40) {
      const uri = kind === 'deleted' ? null : toSafeFileUri(repoRoot, cleanPath);
      files.push({
        path: cleanPath,
        code: code.trim() || 'M',
        kind,
        uri,
      });
    }
  }

  const total = modified + added + untracked + deleted;
  return { total, modified, added, untracked, deleted, files };
}

function inspectWorkingTree(repoRoot, nowMs, forceRefresh = false) {
  const cached = gitStatusCache.get(repoRoot);
  if (!forceRefresh && cached && nowMs - cached.at < GIT_STATUS_CACHE_TTL_MS) {
    return cached.workingTree;
  }
  const raw = runGitReadOnly(repoRoot, ['-c', 'core.quotepath=false', 'status', '--porcelain=v1', '-uall'], 1200);
  const workingTree = parsePorcelainStatus(raw, repoRoot);
  gitStatusCache.set(repoRoot, { at: nowMs, workingTree });
  return workingTree;
}

function inspectGitRepo(repoRoot, nowMs, forceRefresh = false) {
  const cached = gitLogCache.get(repoRoot);
  let info;
  if (!forceRefresh && cached && nowMs - cached.at < GIT_LOG_CACHE_TTL_MS) {
    info = cached.info;
  } else {
    const isGit = runGitReadOnly(repoRoot, ['rev-parse', '--is-inside-work-tree'])?.trim() === 'true';
    if (!isGit) {
      info = { isGit: false, branch: null, headShort: null, headDateIso: null, headSubject: null, commits: [], localBranches: new Set() };
    } else {
      const branch = runGitReadOnly(repoRoot, ['rev-parse', '--abbrev-ref', 'HEAD'])?.trim() || null;
      const headLine = runGitReadOnly(repoRoot, ['log', '-1', '--format=%h\t%cI\t%s'])?.trim() || '';
      const [headShort, headDateIso, headSubject] = headLine.split('\t');

      const logRaw = runGitReadOnly(repoRoot, ['log', '-n', '200', '--format=%h\t%ct\t%s'])?.trim() || '';
      const commits = [];
      for (const line of logRaw.split(/\r?\n/)) {
        if (!line) continue;
        const [hash, epochSecStr, ...subjectParts] = line.split('\t');
        const tsMs = Number(epochSecStr) * 1000;
        if (hash && Number.isFinite(tsMs)) {
          commits.push({ hash, tsMs, subject: subjectParts.join('\t') });
        }
      }

      const branchesRaw = runGitReadOnly(repoRoot, ['branch', '--format=%(refname:short)'])?.trim() || '';
      const localBranches = new Set(branchesRaw.split(/\r?\n/).map((s) => s.trim()).filter(Boolean));

      info = {
        isGit: true,
        branch,
        headShort: headShort || null,
        headDateIso: headDateIso || null,
        headSubject: headSubject || null,
        commits,
        localBranches,
      };
    }
    gitLogCache.set(repoRoot, { at: nowMs, info });
  }

  const workingTree = info.isGit
    ? inspectWorkingTree(repoRoot, nowMs, forceRefresh)
    : { total: 0, modified: 0, added: 0, untracked: 0, deleted: 0, files: [] };

  return { ...info, workingTree };
}

function checkRelatedFilesDrift(repoRoot, headShort, relatedFiles, sinceMs) {
  if (!Array.isArray(relatedFiles) || relatedFiles.length === 0 || !sinceMs) return [];
  const sample = relatedFiles
    .filter((f) => typeof f === 'string' && f.trim())
    .map((f) => f.replace(/\\/g, '/').replace(/^\.\//, ''))
    .filter((clean) => clean && !clean.startsWith('..') && !clean.startsWith('/'))
    .slice(0, 12);
  if (sample.length === 0) return [];

  // Keyed by repo + HEAD commit + task mtime + file list: immutable while HEAD and task stay unchanged
  const cacheKey = `${repoRoot}|${headShort || 'nohead'}|${Math.floor(sinceMs / 1000)}|${sample.join(',')}`;
  const hit = relatedDriftCache.get(cacheKey);
  if (hit) return hit;

  const changed = [];
  const sinceIso = new Date(sinceMs).toISOString();
  for (const clean of sample) {
    const out = runGitReadOnly(repoRoot, ['log', '-1', `--since=${sinceIso}`, '--format=%h', '--', clean], 800)?.trim();
    if (out) {
      changed.push({ path: clean, commit: out });
    }
  }

  if (relatedDriftCache.size > 512) {
    relatedDriftCache.delete(relatedDriftCache.keys().next().value);
  }
  relatedDriftCache.set(cacheKey, changed);
  return changed;
}

function readDeveloper(repoRoot) {
  const raw = safeReadText(join(repoRoot, '.trellis', '.developer'), 4096);
  if (!raw) return null;
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.startsWith('name=')) {
      return trimmed.slice(5).trim() || null;
    }
  }
  return null;
}

function normalizeTaskRefToDirName(ref) {
  if (typeof ref !== 'string') return null;
  const cleaned = ref.trim().replace(/\\/g, '/').replace(/\/+$/, '');
  if (!cleaned) return null;
  const match = /(?:^|\/)\.trellis\/tasks\/([^/]+)$/.exec(cleaned);
  if (match) return match[1];
  if (!cleaned.includes('/')) return cleaned;
  return basename(cleaned);
}

function scanActiveSessions(repoRoot) {
  const byDirName = new Map();
  const dangling = [];
  const sessions = [];

  const sessionsDir = join(repoRoot, '.trellis', '.runtime', 'sessions');
  for (const entry of safeReadDir(sessionsDir)) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
    const filePath = join(sessionsDir, entry.name);
    const data = safeReadJson(filePath, 64 * 1024);
    if (!data || typeof data !== 'object') continue;
    const currentRef = typeof data.current_task === 'string' ? data.current_task.trim() : '';
    const dirName = normalizeTaskRefToDirName(currentRef);
    const taskDirPath = dirName ? join(repoRoot, '.trellis', 'tasks', dirName) : null;
    const exists = taskDirPath ? safeStat(taskDirPath).isDirectory : false;

    const item = {
      key: entry.name.replace(/\.json$/, ''),
      platform: typeof data.platform === 'string' ? data.platform : entry.name.split('_')[0] || 'session',
      currentTask: currentRef || null,
      taskDirName: dirName,
      currentRun: data.current_run ?? null,
      lastSeenAt: typeof data.last_seen_at === 'string' ? data.last_seen_at : null,
      lastSeenMs: parseDateMs(data.last_seen_at) || safeStat(filePath).mtimeMs,
      stalePointer: Boolean(currentRef && !exists),
    };
    sessions.push(item);

    if (dirName && exists) {
      if (!byDirName.has(dirName)) byDirName.set(dirName, []);
      byDirName.get(dirName).push(item);
    } else if (item.stalePointer) {
      dangling.push(item);
    }
  }

  const legacyPath = join(repoRoot, '.trellis', '.current-task');
  const legacyRef = safeReadText(legacyPath, 1024)?.trim();
  if (legacyRef) {
    const dirName = normalizeTaskRefToDirName(legacyRef);
    const exists = dirName ? safeStat(join(repoRoot, '.trellis', 'tasks', dirName)).isDirectory : false;
    const item = {
      key: 'legacy-current-task',
      platform: 'legacy',
      currentTask: legacyRef,
      taskDirName: dirName,
      currentRun: null,
      lastSeenAt: null,
      lastSeenMs: safeStat(legacyPath).mtimeMs,
      stalePointer: !exists,
    };
    sessions.push(item);
    if (dirName && exists) {
      if (!byDirName.has(dirName)) byDirName.set(dirName, []);
      byDirName.get(dirName).push(item);
    } else if (item.stalePointer) {
      dangling.push(item);
    }
  }

  return { sessions, byDirName, dangling };
}

function collectTaskFiles(repoRoot, taskDir, maxDepth = 2) {
  const files = [];
  let latestMtimeMs = safeStat(taskDir).mtimeMs;

  function walk(dir, depth) {
    for (const entry of safeReadDir(dir)) {
      if (entry.name.startsWith('.') || entry.name === '__pycache__' || entry.name === 'node_modules') {
        continue;
      }
      const fullPath = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (depth < maxDepth) walk(fullPath, depth + 1);
      } else if (entry.isFile()) {
        const st = safeStat(fullPath);
        if (st.mtimeMs > latestMtimeMs) latestMtimeMs = st.mtimeMs;
        const relToTask = relative(taskDir, fullPath).replace(/\\/g, '/');
        const uri = toSafeFileUri(repoRoot, fullPath);
        if (uri) {
          files.push({
            name: entry.name,
            relPath: relToTask,
            repoRelPath: relative(repoRoot, fullPath).replace(/\\/g, '/'),
            uri,
            size: st.size,
            mtimeMs: st.mtimeMs,
          });
        }
      }
    }
  }

  walk(taskDir, 0);

  files.sort((a, b) => {
    const pa = DOC_PRIORITY.indexOf(a.relPath);
    const pb = DOC_PRIORITY.indexOf(b.relPath);
    if (pa !== -1 && pb !== -1) return pa - pb;
    if (pa !== -1) return -1;
    if (pb !== -1) return 1;
    return a.relPath.localeCompare(b.relPath);
  });

  return { files, latestMtimeMs };
}

export function evaluateTaskFreshness({
  status,
  archived = false,
  lastActivityMs,
  nowMs,
  activeSessions = [],
  commitsSinceLastActivity = 0,
  relatedFilesChanged = [],
  branchMismatch = false,
  branchMissing = false,
  worktreeMissing = false,
  staleDays = 7,
  agingDays = 3,
}) {
  const isCompleted = archived || COMPLETED_STATUSES.has(String(status || '').toLowerCase());
  const deltaMs = Math.max(0, nowMs - (lastActivityMs || nowMs));
  const idleHours = Math.floor(deltaMs / HOUR_MS);
  const idleDays = Math.floor(deltaMs / DAY_MS);

  if (isCompleted) {
    const reasons = [];
    if (!archived) {
      reasons.push('状态已完成但尚未归档，建议归档保持任务列表整洁');
    }
    return {
      freshness: archived ? 'archived' : 'completed_unarchived',
      idleDays,
      idleHours,
      staleScore: archived ? 0 : 15,
      staleReasons: reasons,
    };
  }

  const reasons = [];
  let score = 0;

  if (idleDays >= staleDays) {
    reasons.push(`已停滞 ${idleDays} 天（超过 ${staleDays} 天阈值）`);
    score += Math.min(60, 35 + Math.floor((idleDays - staleDays) * 1.5));
  } else if (idleDays >= agingDays) {
    reasons.push(`已 ${idleDays} 天未更新`);
    score += 20 + (idleDays - agingDays) * 4;
  }

  // Only treat repo commits / related-file changes as drift once the task has been idle >= agingDays,
  // so high-velocity repos don't falsely mark 0-2 day active tasks as stale.
  if (idleDays >= agingDays) {
    if (commitsSinceLastActivity >= 20) {
      reasons.push(`自上次更新以来仓库新增 ${commitsSinceLastActivity}+ 次提交`);
      score += 25;
    } else if (commitsSinceLastActivity >= 8) {
      reasons.push(`自上次更新以来仓库新增 ${commitsSinceLastActivity} 次提交`);
      score += 12;
    }

    if (relatedFilesChanged.length > 0) {
      reasons.push(`${relatedFilesChanged.length} 个关联文件已被后续提交改动`);
      score += Math.min(25, 10 + relatedFilesChanged.length * 5);
    }
  }

  if (branchMissing) {
    reasons.push('记录的 Git 分支已不存在');
    score += 15;
  } else if (branchMismatch && idleDays >= agingDays) {
    reasons.push('当前不在该任务记录的分支上');
    score += 6;
  }

  if (worktreeMissing) {
    reasons.push('记录的 worktree 目录已不存在');
    score += 12;
  }

  const hasActiveSession = activeSessions.length > 0;
  let freshness = 'fresh';
  if (
    idleDays >= staleDays ||
    (idleDays >= agingDays && (commitsSinceLastActivity >= 20 || relatedFilesChanged.length > 0)) ||
    score >= 45
  ) {
    freshness = 'stale';
  } else if (idleDays >= agingDays || score >= 20) {
    freshness = 'aging';
  } else if (hasActiveSession) {
    freshness = 'active';
  }

  return {
    freshness,
    idleDays,
    idleHours,
    staleScore: Math.min(100, score),
    staleReasons: reasons,
  };
}

function computeTaskDirFingerprint(taskDir) {
  const parts = [];
  const rootSt = safeStat(taskDir);
  parts.push(`d:${rootSt.mtimeMs}`);
  for (const entry of safeReadDir(taskDir)) {
    if (entry.name.startsWith('.') || entry.name === '__pycache__' || entry.name === 'node_modules') continue;
    const st = safeStat(join(taskDir, entry.name));
    parts.push(`${entry.name}:${st.size}:${st.mtimeMs}`);
  }
  return parts.join('|');
}

function loadActiveTaskDiskData(repoRoot, taskDir) {
  const fp = computeTaskDirFingerprint(taskDir);
  const hit = taskDiskCache.get(taskDir);
  if (hit && hit.fp === fp) {
    return hit.data;
  }

  const taskJsonPath = join(taskDir, 'task.json');
  const hasTaskJson = safeStat(taskJsonPath).isFile;
  const raw = hasTaskJson ? (safeReadJson(taskJsonPath) || {}) : {};
  const { files, latestMtimeMs } = collectTaskFiles(repoRoot, taskDir);
  const { progress, executionPlan } = collectTaskProgress(taskDir, files);
  const data = { raw, hasTaskJson, files, latestMtimeMs, progress, executionPlan };

  if (taskDiskCache.size > 512) {
    taskDiskCache.delete(taskDiskCache.keys().next().value);
  }
  taskDiskCache.set(taskDir, { fp, data });
  return data;
}

function buildTaskEntry(repoRoot, taskDir, dirName, { archived = false, archiveMonth = null, activeSessions = [], gitInfo, nowMs, staleDays, agingDays }) {
  let raw;
  let hasTaskJson;
  let files;
  let latestMtimeMs;
  let progress;
  let executionPlan;

  if (archived) {
    const taskJsonPath = join(taskDir, 'task.json');
    const tjStat = safeStat(taskJsonPath);
    hasTaskJson = tjStat.isFile;
    raw = hasTaskJson ? (safeReadJson(taskJsonPath, 32 * 1024) || {}) : {};
    latestMtimeMs = tjStat.mtimeMs || safeStat(taskDir).mtimeMs;
    files = [];
    for (const keyFile of ['prd.md', 'implement.md', 'design.md', 'task.json']) {
      const full = join(taskDir, keyFile);
      const fst = safeStat(full);
      if (!fst.isFile) continue;
      const uri = toSafeFileUri(repoRoot, full);
      if (uri) {
        files.push({
          name: keyFile,
          relPath: keyFile,
          repoRelPath: relative(repoRoot, full).replace(/\\/g, '/'),
          uri,
          size: fst.size,
          mtimeMs: fst.mtimeMs,
        });
      }
    }
    progress = { sourceFile: null, done: 0, total: 0, percent: null, allDocsDone: 0, allDocsTotal: 0, byFile: [], nextItems: [] };
    executionPlan = null;
  } else {
    ({ raw, hasTaskJson, files, latestMtimeMs, progress, executionPlan } = loadActiveTaskDiskData(repoRoot, taskDir));
  }

  const status = typeof raw.status === 'string' && raw.status.trim() ? raw.status.trim() : 'planning';
  const phase = inferTaskPhase(status);
  const isCompleted = archived || COMPLETED_STATUSES.has(status.toLowerCase());

  const createdMs = parseDateMs(raw.createdAt);
  const lastActivityMs = latestMtimeMs || createdMs || nowMs;
  const idleDaysEstimate = Math.floor(Math.max(0, nowMs - lastActivityMs) / DAY_MS);

  let commitsSinceLastActivity = 0;
  let recentRepoCommits = [];
  let relatedFilesChanged = [];
  let dirtyRelatedFiles = [];
  let branchMismatch = false;
  let branchMissing = false;
  let worktreeMissing = false;

  const relDir = archived && archiveMonth
    ? `.trellis/tasks/archive/${archiveMonth}/${dirName}`
    : `.trellis/tasks/${dirName}`;

  if (!isCompleted && gitInfo?.isGit) {
    const newer = gitInfo.commits.filter((c) => c.tsMs > lastActivityMs + 60_000);
    commitsSinceLastActivity = newer.length;
    recentRepoCommits = newer.slice(0, 3);

    // Only check historical related-file git drift once task has been idle >= agingDays
    if (idleDaysEstimate >= agingDays && Array.isArray(raw.relatedFiles) && raw.relatedFiles.length > 0) {
      relatedFilesChanged = checkRelatedFilesDrift(repoRoot, gitInfo.headShort, raw.relatedFiles, lastActivityMs);
    }

    const dirtySet = new Map((gitInfo.workingTree?.files || []).map((f) => [f.path.toLowerCase(), f]));
    const taskPrefix = `${relDir.toLowerCase()}/`;
    const matchedDirty = [];
    for (const [lowerPath, entry] of dirtySet.entries()) {
      if (lowerPath.startsWith(taskPrefix)) {
        matchedDirty.push(entry);
      }
    }
    if (Array.isArray(raw.relatedFiles)) {
      for (const rf of raw.relatedFiles) {
        if (typeof rf !== 'string') continue;
        const clean = rf.replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase();
        const hit = dirtySet.get(clean);
        if (hit && !matchedDirty.some((m) => m.path === hit.path)) {
          matchedDirty.push(hit);
        }
      }
    }
    dirtyRelatedFiles = matchedDirty;

    if (typeof raw.branch === 'string' && raw.branch.trim()) {
      const targetBranch = raw.branch.trim();
      if (gitInfo.branch && targetBranch !== gitInfo.branch) {
        branchMismatch = true;
      }
      if (gitInfo.localBranches.size > 0 && !gitInfo.localBranches.has(targetBranch)) {
        branchMissing = true;
      }
    }
  }

  if (!isCompleted && typeof raw.worktree_path === 'string' && raw.worktree_path.trim()) {
    if (!existsSync(raw.worktree_path.trim())) {
      worktreeMissing = true;
    }
  }

  const evalRes = evaluateTaskFreshness({
    status,
    archived,
    lastActivityMs,
    nowMs,
    activeSessions,
    commitsSinceLastActivity,
    relatedFilesChanged,
    branchMismatch,
    branchMissing,
    worktreeMissing,
    staleDays,
    agingDays,
  });

  const primaryDoc = files.find((f) => f.relPath === 'implement.md') ||
    files.find((f) => f.relPath === 'prd.md') ||
    files.find((f) => f.relPath === 'design.md') ||
    files[0] || null;

  return {
    id: typeof raw.id === 'string' && raw.id ? raw.id : dirName,
    dirName,
    relDir,
    title: typeof raw.title === 'string' && raw.title.trim() ? raw.title.trim() : (typeof raw.name === 'string' && raw.name ? raw.name : dirName),
    name: typeof raw.name === 'string' && raw.name ? raw.name : dirName,
    description: typeof raw.description === 'string' ? raw.description : '',
    notes: typeof raw.notes === 'string' ? raw.notes : '',
    status,
    phase,
    priority: typeof raw.priority === 'string' && raw.priority ? raw.priority : 'P2',
    devType: raw.dev_type ?? null,
    scope: raw.scope ?? null,
    packageName: raw.package ?? null,
    creator: typeof raw.creator === 'string' ? raw.creator : '',
    assignee: typeof raw.assignee === 'string' ? raw.assignee : '',
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : null,
    completedAt: typeof raw.completedAt === 'string' ? raw.completedAt : null,
    branch: typeof raw.branch === 'string' ? raw.branch : null,
    baseBranch: typeof raw.base_branch === 'string' ? raw.base_branch : null,
    worktreePath: typeof raw.worktree_path === 'string' ? raw.worktree_path : null,
    prUrl: typeof raw.pr_url === 'string' ? raw.pr_url : null,
    parent: typeof raw.parent === 'string' && raw.parent.trim() ? normalizeTaskRefToDirName(raw.parent) : null,
    subtasks: Array.isArray(raw.subtasks) ? raw.subtasks : [],
    children: Array.isArray(raw.children) ? raw.children : [],
    relatedFiles: Array.isArray(raw.relatedFiles) ? raw.relatedFiles : [],
    archived,
    archiveMonth,
    hasTaskJson,
    lastActivityMs,
    lastActivityIso: new Date(lastActivityMs).toISOString(),
    activeSessions,
    progress,
    executionPlan,
    subtaskProgress: null,
    orderedChildren: [],
    dirtyRelatedFiles,
    gitDrift: {
      commitsSinceLastActivity,
      recentRepoCommits,
      relatedFilesChanged,
      branchMismatch,
      branchMissing,
      worktreeMissing,
    },
    ...evalRes,
    primaryDoc,
    files,
    commands: {
      start: `python .trellis/scripts/task.py start ${relDir}`,
      archive: `python .trellis/scripts/task.py archive ${dirName}`,
      reviewPrompt: `请帮我复核 Trellis 任务 ${dirName}（${relDir}）：对照当前最新代码与 git 历史，判断它是否已经过时；如果仍需要做请帮我更新方案并继续，如果已过时请建议归档。`,
    },
  };
}

/**
 * Link parent tasks to ordered child summaries (preserving exact `children` / `subtasks` order)
 * and annotate child tasks with their parent's title.
 */
function linkParentChildTasks(activeTasks, archivedIndexByDir, { nowMs, staleDays, agingDays }) {
  const activeByDir = new Map(activeTasks.map((t) => [t.dirName, t]));

  for (const t of activeTasks) {
    const orderedRefs = [];
    const seen = new Set();
    for (const rawRef of [...(t.children || []), ...(t.subtasks || [])]) {
      const dir = normalizeTaskRefToDirName(rawRef);
      if (dir && !seen.has(dir)) {
        seen.add(dir);
        orderedRefs.push(dir);
      }
    }
    for (const candidate of activeTasks) {
      if (candidate.parent === t.dirName && !seen.has(candidate.dirName)) {
        seen.add(candidate.dirName);
        orderedRefs.push(candidate.dirName);
      }
    }

    if (orderedRefs.length === 0) continue;

    let done = 0;
    let inProgress = 0;
    let pending = 0;
    let latestChildActivityMs = t.lastActivityMs;
    const orderedChildren = [];

    orderedRefs.forEach((childDir, idx) => {
      const activeChild = activeByDir.get(childDir);
      if (activeChild) {
        activeChild.parentTitle = t.title;
        activeChild.childOrder = idx + 1;
        activeChild.parentChildTotal = orderedRefs.length;
        if (activeChild.lastActivityMs > latestChildActivityMs) {
          latestChildActivityMs = activeChild.lastActivityMs;
        }
        const isDone = COMPLETED_STATUSES.has(String(activeChild.status).toLowerCase());
        if (isDone) done += 1;
        else if (activeChild.phase === 'implement' || activeChild.phase === 'review') inProgress += 1;
        else pending += 1;

        orderedChildren.push({
          order: idx + 1,
          dirName: childDir,
          title: activeChild.title,
          status: activeChild.status,
          phase: activeChild.phase,
          freshness: activeChild.freshness,
          idleDays: activeChild.idleDays,
          archived: false,
          progress: activeChild.progress?.total > 0
            ? { done: activeChild.progress.done, total: activeChild.progress.total, percent: activeChild.progress.percent }
            : null,
          currentStageTitle: activeChild.executionPlan?.currentStageTitle || null,
          primaryDocUri: activeChild.primaryDoc?.uri || null,
          primaryDocName: activeChild.primaryDoc?.relPath || null,
          hasActiveSession: activeChild.activeSessions.length > 0,
        });
        return;
      }

      const archChild = archivedIndexByDir.get(childDir);
      if (archChild) {
        done += 1;
        orderedChildren.push({
          order: idx + 1,
          dirName: childDir,
          title: archChild.title || childDir,
          status: 'archived',
          phase: 'archived',
          freshness: 'archived',
          idleDays: 0,
          archived: true,
          archiveMonth: archChild.archiveMonth,
          progress: null,
          currentStageTitle: null,
          primaryDocUri: archChild.primaryDocUri || null,
          primaryDocName: archChild.primaryDocName || null,
          hasActiveSession: false,
        });
        return;
      }

      pending += 1;
      orderedChildren.push({
        order: idx + 1,
        dirName: childDir,
        title: childDir,
        status: 'missing',
        phase: 'unknown',
        freshness: 'unknown',
        idleDays: 0,
        archived: false,
        progress: null,
        currentStageTitle: null,
        primaryDocUri: null,
        primaryDocName: null,
        hasActiveSession: false,
      });
    });

    t.orderedChildren = orderedChildren;
    t.subtaskProgress = {
      done,
      inProgress,
      pending,
      total: orderedChildren.length,
      percent: Math.round((done / orderedChildren.length) * 100),
    };

    // Roll up child activity into parent so a parent with recently active children is not marked stale
    if (!COMPLETED_STATUSES.has(String(t.status).toLowerCase()) && latestChildActivityMs > t.lastActivityMs) {
      t.lastActivityMs = latestChildActivityMs;
      t.lastActivityIso = new Date(latestChildActivityMs).toISOString();
      const rolled = evaluateTaskFreshness({
        status: t.status,
        archived: false,
        lastActivityMs: latestChildActivityMs,
        nowMs,
        activeSessions: t.activeSessions,
        commitsSinceLastActivity: t.gitDrift.commitsSinceLastActivity,
        relatedFilesChanged: t.gitDrift.relatedFilesChanged,
        branchMismatch: t.gitDrift.branchMismatch,
        branchMissing: t.gitDrift.branchMissing,
        worktreeMissing: t.gitDrift.worktreeMissing,
        staleDays,
        agingDays,
      });
      Object.assign(t, rolled);
    }
  }
}

function scanArchiveIndex(repoRoot, archiveRoot, nowMs, { gitInfo, staleDays, agingDays, forceRefresh = false }) {
  const cached = archiveScanCache.get(archiveRoot);
  if (!forceRefresh && cached && nowMs - cached.at < ARCHIVE_CACHE_TTL_MS) {
    return cached.data;
  }
  const indexByDir = new Map();
  const candidates = [];

  for (const monthEntry of safeReadDir(archiveRoot)) {
    if (!monthEntry.isDirectory() || monthEntry.name.startsWith('.')) continue;
    const monthDir = join(archiveRoot, monthEntry.name);
    if (safeStat(join(monthDir, 'task.json')).isFile) {
      candidates.push({ dirName: monthEntry.name, taskDir: monthDir, archiveMonth: 'archive' });
      continue;
    }
    for (const taskEntry of safeReadDir(monthDir)) {
      if (!taskEntry.isDirectory() || taskEntry.name.startsWith('.')) continue;
      candidates.push({ dirName: taskEntry.name, taskDir: join(monthDir, taskEntry.name), archiveMonth: monthEntry.name });
    }
  }

  candidates.sort((a, b) => {
    const m = b.archiveMonth.localeCompare(a.archiveMonth);
    if (m !== 0) return m;
    return b.dirName.localeCompare(a.dirName);
  });

  for (const c of candidates) {
    const tj = safeReadJson(join(c.taskDir, 'task.json'), 32 * 1024);
    const implPath = join(c.taskDir, 'implement.md');
    const prdPath = join(c.taskDir, 'prd.md');
    let primary = null;
    if (safeStat(implPath).isFile) {
      primary = { uri: toSafeFileUri(repoRoot, implPath), name: 'implement.md' };
    } else if (safeStat(prdPath).isFile) {
      primary = { uri: toSafeFileUri(repoRoot, prdPath), name: 'prd.md' };
    }
    indexByDir.set(c.dirName, {
      dirName: c.dirName,
      archiveMonth: c.archiveMonth,
      title: tj?.title || tj?.name || c.dirName,
      primaryDocUri: primary?.uri || null,
      primaryDocName: primary?.name || null,
    });
  }

  const archivedTasks = candidates.slice(0, 60).map((c) =>
    buildTaskEntry(repoRoot, c.taskDir, c.dirName, {
      archived: true,
      archiveMonth: c.archiveMonth,
      gitInfo,
      nowMs,
      staleDays,
      agingDays,
    })
  );

  const result = { totalArchived: candidates.length, archivedTasks, indexByDir };
  archiveScanCache.set(archiveRoot, { at: nowMs, data: result });
  return result;
}

function scanDocsTree(repoRoot, subDir, nowMs, forceRefresh = false, maxDepth = 3) {
  const cacheKey = `${repoRoot}|${subDir}`;
  const cached = docsTreeCache.get(cacheKey);
  if (!forceRefresh && cached && nowMs - cached.at < DOCS_CACHE_TTL_MS) {
    return cached.items;
  }

  const baseDir = join(repoRoot, '.trellis', subDir);
  if (!safeStat(baseDir).isDirectory) {
    docsTreeCache.set(cacheKey, { at: nowMs, items: [] });
    return [];
  }
  const items = [];

  function walk(dir, depth) {
    for (const entry of safeReadDir(dir)) {
      if (entry.name.startsWith('.') || entry.name === '__pycache__') continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (depth < maxDepth) walk(full, depth + 1);
      } else if (entry.isFile() && /\.(md|txt|json|jsonl|ya?ml)$/i.test(entry.name)) {
        const st = safeStat(full);
        const uri = toSafeFileUri(repoRoot, full);
        if (!uri) continue;
        const rel = relative(baseDir, full).replace(/\\/g, '/');
        const category = rel.includes('/') ? rel.split('/')[0] : 'root';
        items.push({
          name: entry.name,
          relPath: rel,
          repoRelPath: relative(repoRoot, full).replace(/\\/g, '/'),
          category,
          uri,
          size: st.size,
          mtimeMs: st.mtimeMs,
        });
      }
    }
  }

  walk(baseDir, 0);
  items.sort((a, b) => b.mtimeMs - a.mtimeMs);
  docsTreeCache.set(cacheKey, { at: nowMs, items });
  return items;
}

const FRESHNESS_ORDER = {
  active: 0,
  fresh: 1,
  stale: 2,
  aging: 3,
  completed_unarchived: 4,
  archived: 5,
};

/**
 * Scan a workspace for `.trellis/` project tasks, ordered execution plans, parent-child trees,
 * stale radar metrics, specs, and journals.
 */
export function scanTrellisWorkspace(workspaceInput, options = {}) {
  const nowMs = Number.isFinite(options.nowMs) ? options.nowMs : Date.now();
  const staleDays = Math.max(1, Math.min(365, Number(options.staleDays) || 7));
  const agingDays = Math.max(1, Math.min(staleDays, Number(options.agingDays) || Math.max(2, Math.floor(staleDays / 2))));

  const normalized = normalizeWorkspaceInput(workspaceInput);
  if (!normalized) {
    return {
      found: false,
      workspacePath: null,
      repoRoot: null,
      projectName: null,
      reason: 'no_workspace',
    };
  }

  const repoRoot = findTrellisRoot(normalized);
  if (!repoRoot) {
    return {
      found: false,
      workspacePath: normalized,
      repoRoot: null,
      projectName: basename(normalized),
      reason: 'no_trellis_dir',
    };
  }

  const forceRefresh = Boolean(options.forceRefresh);
  const developer = readDeveloper(repoRoot);
  const gitInfo = options.skipGit
    ? { isGit: false, branch: null, commits: [], localBranches: new Set(), workingTree: { total: 0, modified: 0, added: 0, untracked: 0, deleted: 0, files: [] } }
    : inspectGitRepo(repoRoot, nowMs, forceRefresh);
  const sessionState = scanActiveSessions(repoRoot);

  const tasksDir = join(repoRoot, '.trellis', 'tasks');
  const activeTasks = [];

  for (const entry of safeReadDir(tasksDir)) {
    if (!entry.isDirectory()) continue;
    if (entry.name === 'archive' || entry.name.startsWith('.')) continue;
    const taskDir = join(tasksDir, entry.name);
    const activeSessions = sessionState.byDirName.get(entry.name) || [];
    activeTasks.push(
      buildTaskEntry(repoRoot, taskDir, entry.name, {
        archived: false,
        activeSessions,
        gitInfo,
        nowMs,
        staleDays,
        agingDays,
      })
    );
  }

  const archiveRoot = join(tasksDir, 'archive');
  const archiveScan = scanArchiveIndex(repoRoot, archiveRoot, nowMs, { gitInfo, staleDays, agingDays, forceRefresh });
  const archivedTasks = archiveScan.archivedTasks;

  linkParentChildTasks(activeTasks, archiveScan.indexByDir, { nowMs, staleDays, agingDays });

  const priorityRank = (p) => {
    const m = /^P(\d)$/i.exec(String(p || '').trim());
    return m ? Number(m[1]) : 9;
  };

  // Sort: truly in-progress tasks first (active session -> priority -> newest touched),
  // followed by fresh planning, then stale/aging, then completed-unarchived.
  const isActivelyInProgress = (t) =>
    !COMPLETED_STATUSES.has(String(t.status).toLowerCase()) &&
    (t.phase === 'implement' || t.phase === 'review') &&
    t.freshness !== 'stale' &&
    t.freshness !== 'aging';

  const isOngoing = (t) =>
    !COMPLETED_STATUSES.has(String(t.status).toLowerCase()) &&
    (t.freshness === 'active' || t.freshness === 'fresh' || isActivelyInProgress(t));

  activeTasks.sort((a, b) => {
    const ai = isActivelyInProgress(a) ? 0 : 1;
    const bi = isActivelyInProgress(b) ? 0 : 1;
    if (ai !== bi) return ai - bi;
    if (ai === 0) {
      const aSess = a.activeSessions.length > 0 ? 0 : 1;
      const bSess = b.activeSessions.length > 0 ? 0 : 1;
      if (aSess !== bSess) return aSess - bSess;
      const pa = priorityRank(a.priority);
      const pb = priorityRank(b.priority);
      if (pa !== pb) return pa - pb;
      return b.lastActivityMs - a.lastActivityMs;
    }
    const ao = isOngoing(a) ? 0 : 1;
    const bo = isOngoing(b) ? 0 : 1;
    if (ao !== bo) return ao - bo;
    const fa = FRESHNESS_ORDER[a.freshness] ?? 9;
    const fb = FRESHNESS_ORDER[b.freshness] ?? 9;
    if (fa !== fb) return fa - fb;
    if (a.freshness === 'stale' || a.freshness === 'aging') {
      if (b.staleScore !== a.staleScore) return b.staleScore - a.staleScore;
    }
    return b.lastActivityMs - a.lastActivityMs;
  });

  const activeDirSet = new Set(activeTasks.map((t) => t.dirName));

  // Top focus candidates: strictly top-level actively in-progress tasks (no planning, no stale, no duplicate child)
  let focusList = activeTasks.filter(
    (t) => isActivelyInProgress(t) && (!t.parent || !activeDirSet.has(t.parent))
  );
  if (focusList.length === 0) {
    focusList = activeTasks.filter((t) => isOngoing(t) && (!t.parent || !activeDirSet.has(t.parent)));
  }
  const focusCandidates = focusList.slice(0, 12).map((t) => t.dirName);
  const topLevelUnfinished = activeTasks.filter(
    (t) => !COMPLETED_STATUSES.has(String(t.status).toLowerCase()) && (!t.parent || !activeDirSet.has(t.parent))
  );

  const summary = {
    totalActive: activeTasks.length,
    topLevelUnfinishedCount: topLevelUnfinished.length,
    totalArchived: archiveScan.totalArchived,
    staleCount: activeTasks.filter((t) => t.freshness === 'stale').length,
    agingCount: activeTasks.filter((t) => t.freshness === 'aging').length,
    sessionActiveCount: activeTasks.filter((t) => t.activeSessions.length > 0 && !COMPLETED_STATUSES.has(String(t.status).toLowerCase())).length,
    freshCount: activeTasks.filter((t) => t.freshness === 'fresh' || t.freshness === 'active').length,
    completedUnarchivedCount: activeTasks.filter((t) => t.freshness === 'completed_unarchived').length,
    danglingSessionCount: sessionState.dangling.length,
    dirtyFileCount: gitInfo.workingTree?.total || 0,
    oldestIdleDays: activeTasks
      .filter((t) => t.freshness === 'stale' || t.freshness === 'aging')
      .reduce((max, t) => Math.max(max, t.idleDays), 0),
  };

  const specs = scanDocsTree(repoRoot, 'spec', nowMs, forceRefresh, 3);
  const journals = scanDocsTree(repoRoot, 'workspace', nowMs, forceRefresh, 3);
  const workflowFile = safeFileWithin(repoRoot, join(repoRoot, '.trellis', 'workflow.md'));

  return {
    found: true,
    workspacePath: normalized,
    repoRoot,
    projectName: basename(repoRoot),
    developer,
    thresholds: { staleDays, agingDays },
    git: {
      isGit: gitInfo.isGit,
      branch: gitInfo.branch,
      headShort: gitInfo.headShort,
      headDateIso: gitInfo.headDateIso,
      headSubject: gitInfo.headSubject,
      workingTree: gitInfo.workingTree,
    },
    workflowUri: workflowFile ? toSafeFileUri(repoRoot, workflowFile) : null,
    summary,
    focusCandidates,
    sessions: sessionState.sessions,
    danglingSessions: sessionState.dangling,
    tasks: activeTasks,
    archivedTasks,
    specs,
    journals,
  };
}
