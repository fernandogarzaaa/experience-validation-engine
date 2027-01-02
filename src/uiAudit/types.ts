import type { FindingSeverity } from "../core/types.js";
import type { ScoreUncertainty } from "../scoring/uncertainty.js";

/** Dimensions scored by the deterministic UI experience & invariant auditor. */
export const UI_AUDIT_DIMENSIONS = [
  "ui.safetyInvariants",
  "ui.accessibility",
  "ui.themeConsistency",
  "ui.stateCoverage",
  "ui.platformParity",
] as const;

export type UiAuditDimension = (typeof UI_AUDIT_DIMENSIONS)[number];

/** Finding categories emitted by the UI auditor. */
export const UI_AUDIT_CATEGORIES = [
  "ui.safety-invariant",
  "ui.accessibility",
  "ui.theme-consistency",
  "ui.state-coverage",
  "ui.platform-parity",
] as const;

export type UiAuditCategory = (typeof UI_AUDIT_CATEGORIES)[number];

/** Mapping from UI audit finding category to scored dimension. */
export const UI_DIMENSION_FOR_CATEGORY: Record<UiAuditCategory, UiAuditDimension> = {
  "ui.safety-invariant": "ui.safetyInvariants",
  "ui.accessibility": "ui.accessibility",
  "ui.theme-consistency": "ui.themeConsistency",
  "ui.state-coverage": "ui.stateCoverage",
  "ui.platform-parity": "ui.platformParity",
};

export interface UiAuditFinding {
  readonly id: string;
  readonly ruleId: string;
  readonly severity: FindingSeverity;
  readonly category: UiAuditCategory;
  readonly title: string;
  readonly description: string;
  readonly file: string;
  readonly line: number;
  readonly excerpt: string;
  readonly suggestion: string;
  readonly reproCheck?: string;
}

export interface UiAuditDimensionScore {
  readonly dimension: UiAuditDimension;
  readonly value: number;
  readonly evidence: readonly string[];
}

export interface ActionableFix {
  readonly id: string;
  readonly priority: number;
  readonly severity: FindingSeverity;
  readonly ruleId: string;
  readonly category: string;
  readonly title: string;
  readonly occurrences: number;
  readonly locations: readonly string[];
  readonly suggestion: string;
}

export interface CustomUiRule {
  readonly id: string;
  readonly pattern: string;
  readonly flags?: string;
  readonly severity: FindingSeverity;
  readonly category: UiAuditCategory;
  readonly title: string;
  readonly description?: string;
  readonly suggestion: string;
  readonly extensions?: readonly string[];
}

export interface PlatformParitySpec {
  /** Label for the reference platform (e.g. "mac"). */
  readonly primaryLabel: string;
  /** Directory path for the reference platform's UI sources. */
  readonly primaryPath: string;
  /** Label for the secondary platform (e.g. "iphone"). */
  readonly secondaryLabel: string;
  /** Directory path for the secondary platform's UI sources. */
  readonly secondaryPath: string;
  /**
   * Optional regex with capture group 1 extracting feature/destination/screen
   * identifiers to compare across platforms. Defaults to Swift/TS view & enum
   * destination identifiers.
   */
  readonly symbolPattern?: string;
  /** Symbols intentionally excluded from parity comparison. */
  readonly allowMissing?: readonly string[];
}

export interface UiAuditOptions {
  /** Root directory or single file to audit. */
  readonly targetPath: string;
  /** Optional platform filter ("auto" | "swiftui" | "web"). Default "auto". */
  readonly platform?: "auto" | "swiftui" | "web";
  /** Include test files (default false). */
  readonly includeTests?: boolean;
  /** Additional project-specific regex rules. */
  readonly customRules?: readonly CustomUiRule[];
  /** Optional cross-platform parity check (e.g. Mac vs iPhone). */
  readonly parity?: PlatformParitySpec;
  /** File path substrings exempted from theme-token rules (e.g. Theme.swift). */
  readonly themeExemptPatterns?: readonly string[];
}

export interface UiAuditReport {
  readonly targetPath: string;
  readonly platform: "auto" | "swiftui" | "web";
  readonly filesScanned: number;
  readonly overallScore: number;
  readonly uncertainty: ScoreUncertainty;
  readonly reproducibility: { readonly deterministic: boolean; readonly command: string };
  readonly counts: {
    readonly critical: number;
    readonly major: number;
    readonly minor: number;
    readonly info: number;
  };
  readonly scores: readonly UiAuditDimensionScore[];
  readonly findings: readonly UiAuditFinding[];
  readonly actionableFixes: readonly ActionableFix[];
  readonly parity?: {
    readonly primaryLabel: string;
    readonly secondaryLabel: string;
    readonly primaryCount: number;
    readonly secondaryCount: number;
    readonly sharedCount: number;
    readonly missingInSecondary: readonly string[];
    readonly missingInPrimary: readonly string[];
  };
  readonly durationMs: number;
}
