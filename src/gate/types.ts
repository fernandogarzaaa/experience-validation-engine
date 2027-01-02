import type { FindingSeverity } from "../core/types.js";
import type { ScoreUncertainty } from "../scoring/uncertainty.js";
import type { UiAuditOptions } from "../uiAudit/types.js";

export interface GateThresholds {
  /** Minimum overall score (0-100) required to pass. Default: 70. */
  readonly minScore?: number;
  /** Maximum critical findings allowed. Default: 0. */
  readonly maxCritical?: number;
  /** Maximum major findings allowed. Default: undefined (no limit). */
  readonly maxMajor?: number;
  /** For session checks: require outcome === "goal-achieved". Default: false. */
  readonly requireGoalAchieved?: boolean;
}

export interface SessionGateCheck {
  readonly kind: "session";
  readonly name: string;
  readonly url: string;
  readonly persona?: string;
  readonly goal?: string;
  readonly successKeywords?: readonly string[];
  readonly maxSteps?: number;
  readonly seed?: number | string;
  readonly thresholds?: GateThresholds;
}

export interface ReadGateCheck {
  readonly kind: "read";
  readonly name: string;
  readonly target: string;
  readonly persona?: string;
  readonly goal?: string;
  readonly thresholds?: GateThresholds;
}

export interface McpEvalGateCheck {
  readonly kind: "mcp-eval";
  readonly name: string;
  readonly target: string;
  readonly fuzz?: boolean;
  readonly seed?: number;
  readonly thresholds?: GateThresholds;
}

export interface UiAuditGateCheck {
  readonly kind: "ui-audit";
  readonly name: string;
  readonly options: UiAuditOptions;
  readonly thresholds?: GateThresholds;
}

export type GateCheckSpec = SessionGateCheck | ReadGateCheck | McpEvalGateCheck | UiAuditGateCheck;

export interface GateSpec {
  /** Global default thresholds inherited by checks that omit overrides. */
  readonly thresholds?: GateThresholds;
  /** Stop executing remaining checks after the first failure. Default: false. */
  readonly failFast?: boolean;
  /** Ordered list of experience checks to execute. */
  readonly checks: readonly GateCheckSpec[];
}

export interface GateActionableFix {
  readonly id: string;
  readonly priority: number;
  readonly severity: FindingSeverity;
  readonly sourceCheck: string;
  readonly category: string;
  readonly title: string;
  readonly location?: string;
  readonly suggestion: string;
}

export interface GateCheckResult {
  readonly name: string;
  readonly kind: GateCheckSpec["kind"];
  readonly passed: boolean;
  readonly score: number;
  readonly counts: {
    readonly critical: number;
    readonly major: number;
    readonly minor: number;
    readonly info: number;
  };
  readonly failureReasons: readonly string[];
  readonly durationMs: number;
}

export interface GateReport {
  readonly passed: boolean;
  readonly summary: string;
  readonly totalChecks: number;
  readonly passedChecks: number;
  readonly failedChecks: number;
  readonly meanScore: number;
  readonly uncertainty: ScoreUncertainty;
  readonly reproducibility: { readonly deterministic: boolean; readonly command: string };
  readonly checks: readonly GateCheckResult[];
  readonly actionableFixes: readonly GateActionableFix[];
  readonly durationMs: number;
}
