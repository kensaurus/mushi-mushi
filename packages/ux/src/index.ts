// SPDX-License-Identifier: MIT
/**
 * @mushi-mushi/ux — library entry. The `mushi-ux` bin (cli.ts) is the main
 * way in; these exports let other tools drive the same steps: map an app,
 * run the loop, judge a run, serve its dashboard, try a goal as a first-time visitor,
 * score every page on the UX rubric (ADR 0067).
 */

export { AGENTS, getAgent, quoteArg, type AgentAdapter, type AgentName, type AgentRunOptions } from './agents.js'
export { cursorCloudAdapter, cursorModel, httpsRepoUrl, type CursorCloudDeps } from './cursor-cloud.js'
export { openSession, captureSurface, settle, type BrowserSession, type Capture } from './capture.js'
export {
  CLIP_LIMITS,
  DEFAULT_CLIP_VIEWPORT,
  capFlows,
  clampCaps,
  clipSlug,
  clipUploadBody,
  hasTimeForScreen,
  parseFlow,
  recordClips,
  uploadClips,
  effectiveClipCaps,
  fetchClipCaps,
  type ServerClipCaps,
  type ClipFlow,
  type ClipResult,
  type ClipSkip,
  type ClipUploadOutcome,
  type RecordClipsOptions,
} from './clips.js'
export { startDashboard, safeShotPath, type Dashboard } from './dashboard.js'
export { discover, normalizeLink, surfaceKey, type DiscoverOptions } from './discover.js'
export {
  runFreshEyes,
  type Candidate,
  type FreshAction,
  type FreshAsk,
  type FreshEyesFinding,
  type FreshEyesOptions,
  type FreshEyesPersona,
  type FreshEyesResult,
  type FreshEyesSession,
  type FreshEyesStep,
  type Identity,
  type Opinion,
  type OpinionCategory,
  type PageFacts,
  type RequirementKind,
  type StallReason,
  type StepOutcome,
  type SuccessCheck,
  type TerminalHandoff,
} from './fresh-eyes.js'
export { DEFAULT_SETUP_COMMAND, runTerminalSetup, type Phase, type PhaseName, type TerminalOptions, type TerminalResult } from './fresh-eyes-terminal.js'
export { installGuard, isRequestAllowed, isDestructiveLabel, type AllowRule, type GuardPolicy, type WriteMode } from './guard.js'
export { pixelDiff, dHash, hammingHex, cropTop } from './image.js'
export {
  judgeSurface,
  unshuffle,
  DEFAULT_JUDGE_MODEL,
  type JudgeClaim,
  type JudgeOptions,
  type JudgeVerdict,
} from './judge.js'
export { startLoop, type LoopEvent, type LoopHandle, type LoopOptions } from './loop.js'
export { buildPacket, findDesignFiles, POINTER_PROMPT, type PacketInput } from './packet.js'
export { runProbes, probePenalty } from './probes.js'
export { routesFromSource, sitemapPaths, reactRouterPaths, nextRoutePath } from './routes.js'
export {
  capturePage,
  captureFolder,
  fileScorecard,
  localScorer,
  readCaptures,
  runScorecard,
  scorecardContext,
  scorecardRunId,
  serverScorer,
  syncScorecard,
  uploadAllShots,
  DEFAULT_SCORECARD_MODEL,
  DEFAULT_SCORECARD_VIEWPORT,
  FACTS_SCRIPT,
  type PageCapture,
  type ScoreVia,
  type Scorer,
  type ScorecardFileOutcome,
  type ScorecardOptions,
  type ScorecardPageResult,
  type ScorecardResult,
} from './scorecard.js'
export * from './scorecard-rubric.js'
export { nativeFacts, nodesToContent, parseMaestroHierarchy, parseUiautomator, pngSize, screenPath, type NativeNode } from './native-facts.js'
export { readScreens, uploadCaptures, UPLOAD_MAX_PAGES, UPLOAD_MAX_PNG_BYTES, UPLOAD_MAX_RUN_PAGES, UPLOAD_PLATFORMS, UPLOAD_SOURCES, type CapturedScreen, type UploadOptions, type UploadPlatform, type UploadResult, type UploadSource } from './upload.js'
export {
  loadState,
  saveState,
  newRunId,
  runDir,
  type RunState,
  type SurfaceState,
  type SurfaceStatus,
  type IterationRecord,
} from './state.js'
export { startSync, syncConfigFromEnv, toSnapshot, type SyncConfig, type SyncHandle } from './sync.js'
export { decide, type Verdict, type VerdictInput } from './verdict.js'
export * from './types.js'
