export {
  findTrellisRoot,
  isSafeSegment,
  normalizeWorkspaceInput,
  safeFileWithin,
  safeReadDir,
  safeReadJson,
  safeReadText,
  safeStat,
  toSafeFileUri,
} from './security.mjs';

export {
  evaluateTaskFreshness,
  inferTaskPhase,
  parseDateMs,
  scanTrellisWorkspace,
} from './tasks.mjs';

export {
  GLOBAL_PROJECT_KEY,
  buildInteractionGraph,
  deriveProjectKey,
  getChannelRoot,
  getTrellisChannelDetail,
  listTrellisChannels,
  readEventsJsonl,
  reduceChannelMetadata,
  reduceThreads,
  reduceWorkers,
} from './channels.mjs';
