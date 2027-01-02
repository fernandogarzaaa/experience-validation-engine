/**
 * EVE Computer-Use Engine — public library surface.
 */

export {
  type BenchmarkModeSummary,
  type BenchmarkTaskSpec,
  type ComputerUseBenchmarkReport,
  HERON_BENCHMARK_FIXTURE,
  runComputerUseBenchmark,
  type SkydiveComparisonRow,
} from "./benchmark.js";
export { ComputerUseEngine, DeterministicPlanner, SteeringController } from "./engine.js";
export {
  ComputerUseError,
  type ComputerUseErrorCode,
  type ComputerUseErrorDetail,
} from "./errors.js";
export { fuzzyScore, LiveUIModel } from "./perception.js";
export {
  assertAppAllowed,
  assertNotAdminOrSecurity,
  checkPreActionApproval,
  classifyAction,
  extractAppName,
  isAdminOrSecuritySurface,
  makePerceptionTaint,
  redactSecrets,
  sanitizeActionForTrace,
} from "./safety.js";
export {
  PersistentTerminalSession,
  type TerminalRunResult,
  type TerminalSessionOptions,
} from "./terminal.js";
export type {
  ActionApprovalRequest,
  ActionResult,
  ActionSafetyClass,
  ActionSpec,
  ActionTrace,
  ApprovalDecision,
  AXEvent,
  AXEventKind,
  AXEventListener,
  AXSnapshotDiff,
  CompactAXElement,
  CompactAXSnapshot,
  ComputerUseConfig,
  FindMatch,
  FindQuery,
  LearnedMacro,
  PerceptionTaint,
  PlanStep,
  PreActionHook,
  TaskCheckpoint,
  TaskPlanner,
  TaskRunOptions,
  TaskRunResult,
  TerminalPolicyMode,
  TraceEntry,
  VerifyAssertion,
  VerifyResult,
  WaitCondition,
} from "./types.js";
