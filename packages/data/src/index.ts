export { backupCopy, migrate, openDb, freshSession, schemaVersion, type Db } from "./migrate.ts";
export { ImportError, importDump, type ImportTable, type ImportReport } from "./repos/import.ts";

export {
  getFsrsSettings,
  getProvider,
  getSetting,
  setProvider,
  setSetting,
  type ProviderConfig,
} from "./repos/setting.ts";
export {
  activePreset,
  LEGACY_ID,
  listProviders,
  providerKey,
  saveProviders,
  setProviderKey,
} from "./repos/providers.ts";
export {
  coverage,
  listFragments,
  markCovered,
  materials,
  nodeFragments,
  recordMaterial,
  type Coverage,
  type FragmentRow,
  type MaterialRow,
} from "./material.ts";

export { appendEvent, FEED_PAGE, FEED_MAX, headSeq, listEvents, tailSeq, type EventRow } from "./events.ts";
export {
  createCheck,
  ensureLesson,
  type LessonKind,
  getCheck,
  getLesson,
  gradedCheckCount,
  gradedPurposeCount,
  hasGradedPurposeOnNode,
  gradeCheck,
  gradeFreeCheck,
  openCheckOf,
  setAim,
  setModel,
  setPhase, renameSession, deleteSession,
  type CheckRow,
  type LessonRow,
  type OpenCheck,
} from "./repos/lesson.ts";
export { addPracticeNode, listPracticeNodes, removePracticeNode, PRACTICE_NODE_MAX } from "./repos/practice.ts";
export { reviewStats, reviewQueueMeta, reviewWindowCount } from "./repos/reviews.ts";

export {
  cardsOfNode,
  createCard,
  dueCardCount,
  dueCards,
  windowHorizon,
  type ReviewWindow,
  getCard,
  recordCardResult,
  type CardRow,
  type DueCard,
} from "./repos/card.ts";

export {
  getNode,
  getNodeByTitle,
  graphWindow,
  linkNodes,
  linkContradiction,
  resolveContradictions,
  contradictionsOf,
  nodeNeighbors,
  nodeObservations,
  reviewNode,
  savePositions,
  searchNodes,
  unpositionedNodeIds,
  upsertNode,
  addChain,
  listChains,
  type ChainRow,
  GRAPH_WINDOW_LIMIT,
  type EdgeRow,
  type NeighborLink,
  type NodeRow,
} from "./repos/graph.ts";

export {
  createRoadmap,
  listRoadmaps,
  renameRoadmap,
  deleteRoadmap,
  pathToGoal,
  type RoadmapRow,
  type RoadmapStep,
} from "./repos/roadmap.ts";

export {
  abandonRunningJobs,
  claimQueuedJob,
  enqueueJob,
  finishJob,
  getJob,
  listJobs,
  type JobRow,
  type JobStatus,
} from "./repos/jobs.ts";

export {
  DEFAULT_DECK_ID,
  createDeck,
  deleteDeck,
  getDeck,
  listDecks,
  type DeckRow,
  type DeckSummary,
} from "./repos/deck.ts";
