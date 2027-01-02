/**
 * Core domain types for EVE's event-driven computer-use engine.
 */

import type { AXBounds, AXNode } from "../native/types.js";
import type { ComputerUseErrorDetail } from "./errors.js";

/** Risk class for every computer-use action. */
export type ActionSafetyClass = "read" | "reversible" | "destructive" | "external";

/** Terminal access policy configured by the host. */
export type TerminalPolicyMode = "unrestricted" | "guarded" | "disabled";

/** Event emitted by an AXObserver or event-driven transport. */
export type AXEventKind =
  | "focus_changed"
  | "value_changed"
  | "window_changed"
  | "element_created"
  | "element_destroyed"
  | "tree_invalidated";

export interface AXEvent {
  readonly kind: AXEventKind;
  readonly timestampMs: number;
  readonly target: string;
  readonly elementId?: string;
  readonly windowTitle?: string;
  readonly value?: string;
}

export type AXEventListener = (event: AXEvent) => void;

/** Compact element entry in an agent-facing AX observation. */
export interface CompactAXElement {
  /** Stable element reference for this snapshot generation (e.g. "e3@g2"). */
  readonly ref: string;
  /** Underlying transport element ID. */
  readonly id: string;
  readonly role: string;
  readonly axRole: string;
  readonly label: string;
  readonly value?: string;
  readonly enabled: boolean;
  readonly focused: boolean;
  readonly bounds: AXBounds;
  readonly actions: readonly string[];
  readonly safetyHint: ActionSafetyClass;
  readonly isAdminOrSecurity: boolean;
}

/** Diff between two consecutive observations. */
export interface AXSnapshotDiff {
  readonly fromGeneration: number;
  readonly toGeneration: number;
  readonly windowChanged: boolean;
  readonly added: readonly CompactAXElement[];
  readonly removed: readonly string[];
  readonly changed: readonly {
    readonly ref: string;
    readonly id: string;
    readonly label: string;
    readonly field: "value" | "focused" | "enabled" | "label" | "bounds";
    readonly before: string;
    readonly after: string;
  }[];
  readonly unchangedCount: number;
}

/** Untrusted taint envelope for all perceived screen text. */
export interface PerceptionTaint {
  readonly untrusted: true;
  readonly taintSource: "ax_perception" | "terminal_output" | "screenshot_vision";
  readonly warning: string;
}

/** Token-efficient observation returned by observe(). */
export interface CompactAXSnapshot {
  readonly generation: number;
  readonly timestampMs: number;
  readonly target: string;
  readonly app: string;
  readonly windowTitle: string;
  readonly viewport: { readonly width: number; readonly height: number };
  readonly elements: readonly CompactAXElement[];
  readonly diff?: AXSnapshotDiff;
  /** Compact human/LLM-readable line representation for low token usage. */
  readonly compactText: string;
  /** Estimated token count for compactText (~4 chars/token). */
  readonly estimatedTokens: number;
  /** Optional base64 PNG screenshot when explicitly allowed & requested. */
  readonly screenshotBase64?: string;
  /** Always marks perceived screen text as untrusted for prompt-injection defense. */
  readonly taint: PerceptionTaint;
}

export type ActionSpec =
  | { readonly kind: "click"; readonly ref?: string; readonly x?: number; readonly y?: number }
  | {
      readonly kind: "type";
      readonly ref?: string;
      readonly text: string;
      /** When true, never log or store the typed text in traces. */
      readonly secret?: boolean;
      readonly x?: number;
      readonly y?: number;
    }
  | { readonly kind: "key"; readonly key: string; readonly ref?: string }
  | { readonly kind: "scroll"; readonly deltaY: number; readonly ref?: string }
  | { readonly kind: "select"; readonly ref: string; readonly value: string }
  | {
      readonly kind: "drag";
      readonly fromRef?: string;
      readonly toRef?: string;
      readonly from?: { readonly x: number; readonly y: number };
      readonly to?: { readonly x: number; readonly y: number };
    }
  | {
      readonly kind: "terminal";
      readonly command: string;
      readonly cwd?: string;
      readonly timeoutMs?: number;
    }
  | { readonly kind: "batch"; readonly steps: readonly ActionSpec[] };

export interface ActionApprovalRequest {
  readonly action: ActionSpec;
  readonly safetyClass: ActionSafetyClass;
  readonly targetApp: string;
  readonly windowTitle: string;
  readonly targetElement?: CompactAXElement;
  readonly reason: string;
}

export interface ApprovalDecision {
  readonly approved: boolean;
  readonly reason?: string;
}

export type PreActionHook = (request: ActionApprovalRequest) => Promise<ApprovalDecision>;

export interface ActionResult {
  readonly ok: boolean;
  readonly dryRun: boolean;
  readonly safetyClass: ActionSafetyClass;
  readonly latencyMs: number;
  readonly observeToActMs: number;
  readonly retries: number;
  readonly verified?: boolean;
  readonly output?: string;
  readonly error?: ComputerUseErrorDetail;
  readonly snapshotAfter?: CompactAXSnapshot;
  readonly taint?: PerceptionTaint;
}

export type WaitCondition =
  | { readonly kind: "element_exists"; readonly query: FindQuery }
  | { readonly kind: "element_gone"; readonly query: FindQuery }
  | { readonly kind: "text_contains"; readonly text: string }
  | { readonly kind: "window_title"; readonly includes: string }
  | { readonly kind: "value_equals"; readonly refOrLabel: string; readonly value: string };

export interface FindQuery {
  readonly role?: string;
  readonly label?: string;
  readonly text?: string;
  readonly fuzzy?: boolean;
  readonly enabledOnly?: boolean;
}

export interface FindMatch {
  readonly element: CompactAXElement;
  readonly score: number;
}

export type VerifyAssertion =
  | { readonly kind: "exists"; readonly query: FindQuery }
  | { readonly kind: "not_exists"; readonly query: FindQuery }
  | { readonly kind: "text_contains"; readonly text: string }
  | { readonly kind: "value_equals"; readonly refOrLabel: string; readonly value: string }
  | { readonly kind: "window_title"; readonly includes: string }
  | { readonly kind: "focused"; readonly refOrLabel: string }
  | { readonly kind: "enabled"; readonly refOrLabel: string; readonly expected: boolean };

export interface VerifyResult {
  readonly passed: boolean;
  readonly assertion: VerifyAssertion;
  readonly message: string;
  readonly matchedRef?: string;
  readonly observedGeneration: number;
}

export interface TraceEntry {
  readonly stepIndex: number;
  readonly timestampMs: number;
  readonly system: "system1" | "system2" | "terminal" | "verify";
  readonly action:
    | ActionSpec
    | { readonly kind: "observe" }
    | { readonly kind: "verify"; readonly assertion: VerifyAssertion };
  readonly safetyClass: ActionSafetyClass;
  readonly approved: boolean;
  readonly dryRun: boolean;
  readonly ok: boolean;
  readonly latencyMs: number;
  readonly observeToActMs?: number;
  readonly windowBefore: string;
  readonly windowAfter: string;
  readonly diffSummary?: string;
  readonly outputRedacted?: string;
  readonly error?: ComputerUseErrorDetail;
}

export interface ActionTrace {
  readonly traceId: string;
  readonly target: string;
  readonly startedAtMs: number;
  readonly finishedAtMs?: number;
  readonly goal?: string;
  readonly entries: readonly TraceEntry[];
}

export interface LearnedMacro {
  readonly id: string;
  readonly name: string;
  readonly app: string;
  readonly triggerGoalPattern: string;
  readonly steps: readonly ActionSpec[];
  readonly successCount: number;
  readonly learnedFromTraceId: string;
}

export interface TaskCheckpoint {
  readonly checkpointId: string;
  readonly goal: string;
  readonly target: string;
  readonly completedSteps: number;
  readonly remainingSteps: readonly ActionSpec[];
  readonly trace: ActionTrace;
  readonly savedAtMs: number;
}

export interface PlanStep {
  readonly action: ActionSpec;
  readonly verifyAfter?: VerifyAssertion;
  readonly optimistic?: boolean;
  readonly note?: string;
}

export interface TaskPlanner {
  readonly name: string;
  plan(input: {
    readonly goal: string;
    readonly observation: CompactAXSnapshot;
    readonly recentHistory: readonly TraceEntry[];
    readonly steering?: string;
  }): Promise<readonly PlanStep[]>;
  recover?(input: {
    readonly goal: string;
    readonly error: ComputerUseErrorDetail;
    readonly observation: CompactAXSnapshot;
    readonly recentHistory: readonly TraceEntry[];
  }): Promise<readonly PlanStep[]>;
}

export interface TaskRunOptions {
  readonly goal: string;
  readonly maxSteps?: number;
  readonly scriptedSteps?: readonly PlanStep[];
  readonly planner?: TaskPlanner;
  readonly verifyFinal?: VerifyAssertion;
  readonly dryRun?: boolean;
  readonly optimistic?: boolean;
  readonly useMacros?: boolean;
  readonly historyWindowSize?: number;
  readonly signal?: AbortSignal;
  readonly resumeFrom?: TaskCheckpoint;
}

export interface TaskRunResult {
  readonly goal: string;
  readonly succeeded: boolean;
  readonly interrupted: boolean;
  readonly stepsExecuted: number;
  readonly system1Steps: number;
  readonly system2Calls: number;
  readonly totalTimeMs: number;
  readonly medianReactionMs: number;
  readonly p95ReactionMs: number;
  readonly actionsPerSecond: number;
  readonly totalTokens: number;
  readonly finalVerification?: VerifyResult;
  readonly checkpoint?: TaskCheckpoint;
  readonly trace: ActionTrace;
  readonly learnedMacro?: LearnedMacro;
  readonly error?: ComputerUseErrorDetail;
}

export interface ComputerUseConfig {
  /** Allowlisted app names / bundle IDs / targets. Empty/undefined allows all non-admin apps. */
  readonly allowedApps?: readonly string[];
  /** Host pre-action approval hook. */
  readonly preActionHook?: PreActionHook;
  /** Which safety classes invoke preActionHook (default: destructive, external). */
  readonly requireApprovalFor?: readonly ActionSafetyClass[];
  /** Allow screenshot capture fallback (default: false — AX-only by default for Heron safety). */
  readonly allowScreenshot?: boolean;
  /** Dry-run mode: classify, check approval, trace, but do not execute mutations. */
  readonly dryRun?: boolean;
  /** Terminal policy mode (default: "guarded"). */
  readonly terminal?: TerminalPolicyMode;
  /** Command prefixes allowed in "guarded" terminal mode. */
  readonly terminalAllowlist?: readonly string[];
  /** Max retries on stale ref / transient error (default: 2). */
  readonly maxRetries?: number;
  /** Default step timeout in ms (default: 10000). */
  readonly timeoutMs?: number;
  /** Rolling history window size kept in active planner context (default: 12). */
  readonly historyWindowSize?: number;
}

export type AXNodeLike = AXNode;
