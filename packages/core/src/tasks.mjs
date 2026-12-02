/**
 * Read-only Trellis project scanner:
 *  - .trellis/tasks/* (active tasks + stale/forgotten radar + git drift)
 *  - .trellis/tasks/archive/* (archived task history)
 *  - .trellis/.runtime/sessions/*.json + legacy .current-task (active session bindings)
 *  - .trellis/spec/** and .trellis/workspace/** (specs & developer journals)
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
  'prd.md',
  'design.md',
  'implement.md',
  'prompts.md',
  'handoff-prompt.md',
  'task.json',
  'implement.jsonl',
  'check.jsonl',
];

const COMPLETED_STATUSES = new Set(['completed', 'done', 'cancelled', 'canceled', 'archived']);

// Short TTL cache for read-only git inspection so 2s UI polls stay instant.
const gitCache = new Map();
const GIT_CACHE_TTL_MS = 15_000;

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
  // Date-only strings like "2026-07-22" parse as UTC midnight; anchor to local noon for day diffs.
  const isoDateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (isoDateOnly) {
    const dt = new Date(Number(isoDateOnly[1]), Number(isoDateOnly[2]) - 1, Number(isoDateOnly[3]), 12, 0, 0);
    return Number.isNaN(dt.getTime()) ? null : dt.getTime();
  }
  const parsed = Date.parse(trimmed);
  return Number.isNaN(parsed) ? null : parsed;
}

function runGitReadOnly(cwd, args, timeoutMs = 1500) {
  try {
    return execFileSync('git', args, {
      cwd,
      encoding: 'utf-8',
      timeout: timeoutMs,
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
    }).trim();
  } catch {
    return null;
  }
}

function inspectGitRepo(repoRoot, nowMs) {
  const cached = gitCache.get(repoRoot);
  if (cached && nowMs - cached.at < GIT_CACHE_TTL_MS) {
    return cached.info;
  }

  const isGit = runGitReadOnly(repoRoot, ['rev-parse', '--is-inside-work-tree']) === 'true';
  if (!isGit) {
    const info = { isGit: false, branch: null, headShort: null, headDateIso: null, commits: [], localBranches: new Set() };
    gitCache.set(repoRoot, { at: nowMs, info });
    return info;
  }

  const branch = runGitReadOnly(repoRoot, ['rev-parse', '--abbrev-ref', 'HEAD']) || null;
  const headLine = runGitReadOnly(repoRoot, ['log', '-1', '--format=%h\t%cI\t%s']) || '';
  const [headShort, headDateIso, headSubject] = headLine.split('\t');

  // Read up to 200 recent commit timestamps + subjects in one fast call so we never spawn git per task.
  const logRaw = runGitReadOnly(repoRoot, ['log', '-n', '200', '--format=%h\t%ct\t%s']) || '';
  const commits = [];
  for (const line of logRaw.split(/\r?\n/)) {
    if (!line) continue;
    const [hash, epochSecStr, ...subjectParts] = line.split('\t');
    const tsMs = Number(epochSecStr) * 1000;
    if (hash && Number.isFinite(tsMs)) {
      commits.push({ hash, tsMs, subject: subjectParts.join('\t') });
    }
  }

  const branchesRaw = runGitReadOnly(repoRoot, ['branch', '--format=%(refname:short)']) || '';
  const localBranches = new Set(branchesRaw.split(/\r?\n/).map((s) => s.trim()).filter(Boolean));

  const info = {
    isGit: true,
    branch,
    headShort: headShort || null,
    headDateIso: headDateIso || null,
    headSubject: headSubject || null,
    commits,
    localBranches,
  };
  gitCache.set(repoRoot, { at: nowMs, info });
  return info;
}

function checkRelatedFilesDrift(repoRoot, relatedFiles, sinceMs) {
  if (!Array.isArray(relatedFiles) || relatedFiles.length === 0 || !sinceMs) return [];
  const changed = [];
  const sinceIso = new Date(sinceMs).toISOString();
  // Cap per-task checks to avoid slowness on huge relatedFiles arrays.
  const sample = relatedFiles.filter((f) => typeof f === 'string' && f.trim()).slice(0, 12);
  for (const rel of sample) {
    const clean = rel.replace(/\\/g, '/').replace(/^\.\//, '');
    if (!clean || clean.startsWith('..') || clean.startsWith('/')) continue;
    const out = runGitReadOnly(repoRoot, ['log', '-1', `--since=${sinceIso}`, '--format=%h', '--', clean], 800);
    if (out) {
      changed.push({ path: clean, commit: out });
    }
  }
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
      lastSeenAt: typeof data.last_seen_at === 'string' ? data.last_seen_at : null,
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

  // Legacy `.trellis/.current-task` fallback
  const legacyRef = safeReadText(join(repoRoot, '.trellis', '.current-task'), 1024)?.trim();
  if (legacyRef) {
    const dirName = normalizeTaskRefToDirName(legacyRef);
    const exists = dirName ? safeStat(join(repoRoot, '.trellis', 'tasks', dirName)).isDirectory : false;
    const item = {
      key: 'legacy-current-task',
      platform: 'legacy',
      currentTask: legacyRef,
      taskDirName: dirName,
      lastSeenAt: null,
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

/**
 * Compute freshness tier & human-readable staleness reasons.
 * Pure function exported for unit testing.
 */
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

  if (branchMissing) {
    reasons.push('记录的 Git 分支已不存在');
    score += 15;
  } else if (branchMismatch) {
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
    commitsSinceLastActivity >= 20 ||
    (relatedFilesChanged.length > 0 && idleDays >= agingDays) ||
    score >= 45
  ) {
    freshness = 'stale';
  } else if (idleDays >= agingDays || commitsSinceLastActivity >= 8 || score >= 20) {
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

function buildTaskEntry(repoRoot, taskDir, dirName, { archived = false, archiveMonth = null, activeSessions = [], gitInfo, nowMs, staleDays, agingDays }) {
  const taskJsonPath = join(taskDir, 'task.json');
  const raw = safeReadJson(taskJsonPath) || {};
  const { files, latestMtimeMs } = collectTaskFiles(repoRoot, taskDir);

  const createdMs = parseDateMs(raw.createdAt);
  const lastActivityMs = latestMtimeMs || createdMs || nowMs;
  const status = typeof raw.status === 'string' && raw.status.trim() ? raw.status.trim() : 'planning';
  const phase = inferTaskPhase(status);

  let commitsSinceLastActivity = 0;
  let recentRepoCommits = [];
  let relatedFilesChanged = [];
  let branchMismatch = false;
  let branchMissing = false;
  let worktreeMissing = false;

  const isCompleted = archived || COMPLETED_STATUSES.has(status.toLowerCase());
  if (!isCompleted && gitInfo?.isGit) {
    const newer = gitInfo.commits.filter((c) => c.tsMs > lastActivityMs + 60_000);
    commitsSinceLastActivity = newer.length;
    recentRepoCommits = newer.slice(0, 3);

    if (Array.isArray(raw.relatedFiles) && raw.relatedFiles.length > 0) {
      relatedFilesChanged = checkRelatedFilesDrift(repoRoot, raw.relatedFiles, lastActivityMs);
    }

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
    const wtPath = raw.worktree_path.trim();
    if (!existsSync(wtPath)) {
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

  const relDir = archived && archiveMonth
    ? `.trellis/tasks/archive/${archiveMonth}/${dirName}`
    : `.trellis/tasks/${dirName}`;

  const primaryDoc = files.find((f) => f.relPath === 'prd.md') ||
    files.find((f) => f.relPath === 'design.md') ||
    files.find((f) => f.relPath === 'implement.md') ||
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
    parent: typeof raw.parent === 'string' ? raw.parent : null,
    subtasks: Array.isArray(raw.subtasks) ? raw.subtasks : [],
    children: Array.isArray(raw.children) ? raw.children : [],
    relatedFiles: Array.isArray(raw.relatedFiles) ? raw.relatedFiles : [],
    archived,
    archiveMonth,
    hasTaskJson: safeStat(taskJsonPath).isFile,
    lastActivityMs,
    lastActivityIso: new Date(lastActivityMs).toISOString(),
    activeSessions,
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

function scanDocsTree(repoRoot, subDir, maxDepth = 3) {
  const baseDir = join(repoRoot, '.trellis', subDir);
  if (!safeStat(baseDir).isDirectory) return [];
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
  return items;
}

const FRESHNESS_ORDER = {
  stale: 0,
  aging: 1,
  active: 2,
  fresh: 3,
  completed_unarchived: 4,
  archived: 5,
};

/**
 * Scan a workspace for `.trellis/` project tasks, stale radar metrics, specs, and journals.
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

  const developer = readDeveloper(repoRoot);
  const gitInfo = options.skipGit ? { isGit: false, branch: null, commits: [], localBranches: new Set() } : inspectGitRepo(repoRoot, nowMs);
  const sessionState = scanActiveSessions(repoRoot);

  const tasksDir = join(repoRoot, '.trellis', 'tasks');
  const activeTasks = [];
  const archivedTasks = [];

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

  // Scan archived tasks (.trellis/tasks/archive/<YYYY-MM>/<task-dir>)
  const archiveRoot = join(tasksDir, 'archive');
  for (const monthEntry of safeReadDir(archiveRoot)) {
    if (!monthEntry.isDirectory() || monthEntry.name.startsWith('.')) continue;
    const monthDir = join(archiveRoot, monthEntry.name);
    // Support both archive/<month>/<task> and direct archive/<task>
    if (safeStat(join(monthDir, 'task.json')).isFile) {
      archivedTasks.push(
        buildTaskEntry(repoRoot, monthDir, monthEntry.name, {
          archived: true,
          archiveMonth: 'archive',
          gitInfo,
          nowMs,
          staleDays,
          agingDays,
        })
      );
      continue;
    }
    for (const taskEntry of safeReadDir(monthDir)) {
      if (!taskEntry.isDirectory() || taskEntry.name.startsWith('.')) continue;
      archivedTasks.push(
        buildTaskEntry(repoRoot, join(monthDir, taskEntry.name), taskEntry.name, {
          archived: true,
          archiveMonth: monthEntry.name,
          gitInfo,
          nowMs,
          staleDays,
          agingDays,
        })
      );
    }
  }

  activeTasks.sort((a, b) => {
    const fa = FRESHNESS_ORDER[a.freshness] ?? 9;
    const fb = FRESHNESS_ORDER[b.freshness] ?? 9;
    if (fa !== fb) return fa - fb;
    if (b.staleScore !== a.staleScore) return b.staleScore - a.staleScore;
    return b.lastActivityMs - a.lastActivityMs;
  });

  archivedTasks.sort((a, b) => b.lastActivityMs - a.lastActivityMs);

  const summary = {
    totalActive: activeTasks.length,
    totalArchived: archivedTasks.length,
    staleCount: activeTasks.filter((t) => t.freshness === 'stale').length,
    agingCount: activeTasks.filter((t) => t.freshness === 'aging').length,
    sessionActiveCount: activeTasks.filter((t) => t.activeSessions.length > 0).length,
    freshCount: activeTasks.filter((t) => t.freshness === 'fresh' || t.freshness === 'active').length,
    completedUnarchivedCount: activeTasks.filter((t) => t.freshness === 'completed_unarchived').length,
    danglingSessionCount: sessionState.dangling.length,
    oldestIdleDays: activeTasks
      .filter((t) => t.freshness === 'stale' || t.freshness === 'aging')
      .reduce((max, t) => Math.max(max, t.idleDays), 0),
  };

  const specs = scanDocsTree(repoRoot, 'spec', 3);
  const journals = scanDocsTree(repoRoot, 'workspace', 3);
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
    },
    workflowUri: workflowFile ? toSafeFileUri(repoRoot, workflowFile) : null,
    summary,
    sessions: sessionState.sessions,
    danglingSessions: sessionState.dangling,
    tasks: activeTasks,
    archivedTasks: archivedTasks.slice(0, 60),
    specs,
    journals,
  };
}
