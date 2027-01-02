import { createAdapter } from "../browser/index.js";
import { HeuristicCognition } from "../cognition/heuristicCognition.js";
import type { FindingSeverity } from "../core/types.js";
import { EveSession } from "../engine/session.js";
import { readArtifact } from "../humanity/index.js";
import { evaluateMcpServer } from "../mcpEval/index.js";
import { getPersona } from "../personas/index.js";
import { computeScoreUncertainty } from "../scoring/uncertainty.js";
import { auditUi } from "../uiAudit/index.js";
import type {
  GateActionableFix,
  GateCheckResult,
  GateCheckSpec,
  GateReport,
  GateSpec,
  GateThresholds,
} from "./types.js";

const DEFAULT_THRESHOLDS: Required<Pick<GateThresholds, "minScore" | "maxCritical">> = {
  minScore: 70,
  maxCritical: 0,
};

const SEVERITY_RANK: Record<FindingSeverity, number> = {
  critical: 4,
  major: 3,
  minor: 2,
  info: 1,
};

interface RawFinding {
  readonly severity: FindingSeverity;
  readonly category: string;
  readonly title: string;
  readonly location?: string;
  readonly suggestion: string;
}

function evaluateThresholds(
  score: number,
  counts: GateCheckResult["counts"],
  thresholds: GateThresholds,
  outcome?: string,
): string[] {
  const reasons: string[] = [];
  const minScore = thresholds.minScore ?? DEFAULT_THRESHOLDS.minScore;
  const maxCritical = thresholds.maxCritical ?? DEFAULT_THRESHOLDS.maxCritical;

  if (score < minScore) {
    reasons.push(`score ${score}/100 is below threshold ${minScore}/100`);
  }
  if (counts.critical > maxCritical) {
    reasons.push(`${counts.critical} critical finding(s) exceed limit ${maxCritical}`);
  }
  if (thresholds.maxMajor !== undefined && counts.major > thresholds.maxMajor) {
    reasons.push(`${counts.major} major finding(s) exceed limit ${thresholds.maxMajor}`);
  }
  if (thresholds.requireGoalAchieved && outcome && outcome !== "goal-achieved") {
    reasons.push(`session outcome was "${outcome}" (required "goal-achieved")`);
  }
  return reasons;
}

function computeOverallScore(scores: readonly { value: number }[]): number {
  if (scores.length === 0) return 100;
  return Math.round(scores.reduce((sum, s) => sum + s.value, 0) / scores.length);
}

function countBySeverity(
  findings: readonly { severity: FindingSeverity }[],
): GateCheckResult["counts"] {
  return {
    critical: findings.filter((f) => f.severity === "critical").length,
    major: findings.filter((f) => f.severity === "major").length,
    minor: findings.filter((f) => f.severity === "minor").length,
    info: findings.filter((f) => f.severity === "info").length,
  };
}

async function runSingleCheck(
  check: GateCheckSpec,
  inherited: GateThresholds,
): Promise<{ result: GateCheckResult; rawFixes: Array<RawFinding & { sourceCheck: string }> }> {
  const started = Date.now();
  const thresholds: GateThresholds = { ...inherited, ...check.thresholds };
  const rawFixes: Array<RawFinding & { sourceCheck: string }> = [];

  if (check.kind === "ui-audit") {
    const report = await auditUi(check.options);
    const failureReasons = evaluateThresholds(report.overallScore, report.counts, thresholds);
    for (const fix of report.actionableFixes) {
      rawFixes.push({
        sourceCheck: check.name,
        severity: fix.severity,
        category: fix.category,
        title: fix.title,
        location: fix.locations[0],
        suggestion: fix.suggestion,
      });
    }
    return {
      result: {
        name: check.name,
        kind: check.kind,
        passed: failureReasons.length === 0,
        score: report.overallScore,
        counts: report.counts,
        failureReasons,
        durationMs: Date.now() - started,
      },
      rawFixes,
    };
  }

  if (check.kind === "read") {
    const persona = getPersona(check.persona ?? "first-time-user");
    const report = await readArtifact(check.target, {
      persona,
      ...(check.goal ? { goal: check.goal } : {}),
    });
    const counts = countBySeverity(report.findings);
    const readScore = computeOverallScore(report.scores);
    const failureReasons = evaluateThresholds(readScore, counts, thresholds);
    for (const f of report.findings) {
      rawFixes.push({
        sourceCheck: check.name,
        severity: f.severity,
        category: f.category,
        title: f.title,
        suggestion: f.description,
      });
    }
    return {
      result: {
        name: check.name,
        kind: check.kind,
        passed: failureReasons.length === 0,
        score: readScore,
        counts,
        failureReasons,
        durationMs: Date.now() - started,
      },
      rawFixes,
    };
  }

  if (check.kind === "mcp-eval") {
    const report = await evaluateMcpServer(check.target, {
      fuzz: check.fuzz === false ? false : check.seed !== undefined ? { seed: check.seed } : true,
    });
    const counts = countBySeverity(report.findings);
    const score =
      report.scores.length > 0
        ? Math.round(report.scores.reduce((s, d) => s + d.value, 0) / report.scores.length)
        : 100;
    const failureReasons = evaluateThresholds(score, counts, thresholds);
    for (const f of report.findings) {
      rawFixes.push({
        sourceCheck: check.name,
        severity: f.severity,
        category: f.category,
        title: f.title,
        location: f.tool,
        suggestion: f.description,
      });
    }
    return {
      result: {
        name: check.name,
        kind: check.kind,
        passed: failureReasons.length === 0,
        score,
        counts,
        failureReasons,
        durationMs: Date.now() - started,
      },
      rawFixes,
    };
  }

  // Session check
  const persona = getPersona(check.persona ?? "first-time-user");
  const backend =
    check.url.startsWith("native:") ||
    check.url.startsWith("macos-ax://") ||
    check.url.startsWith("ios-sim://")
      ? "native"
      : check.url.startsWith("mock:")
        ? "mock"
        : "playwright";
  const adapter = await createAdapter(backend, { headless: true });
  const session = new EveSession({
    adapter,
    persona,
    policy: new HeuristicCognition(),
    startUrl: check.url,
    goal: check.goal ?? "explore the application",
    goalSuccessSignals: check.successKeywords ? [...check.successKeywords] : [],
    maxSteps: check.maxSteps ?? 40,
    seed: check.seed ?? 42,
  });
  const result = await session.run();
  const counts = countBySeverity(result.findings);
  const sessionScore = computeOverallScore(result.scores);
  const outcome = result.goalAchieved ? "goal-achieved" : result.endReason;
  const failureReasons = evaluateThresholds(sessionScore, counts, thresholds, outcome);
  for (const f of result.findings) {
    rawFixes.push({
      sourceCheck: check.name,
      severity: f.severity,
      category: f.category,
      title: f.title,
      suggestion: f.description,
    });
  }
  return {
    result: {
      name: check.name,
      kind: check.kind,
      passed: failureReasons.length === 0,
      score: sessionScore,
      counts,
      failureReasons,
      durationMs: Date.now() - started,
    },
    rawFixes,
  };
}

/**
 * Execute a declarative multi-check EVE experience gate and return a single
 * pass/fail verdict with prioritized, deduplicated actionable fixes.
 */
export async function runExperienceGate(spec: GateSpec): Promise<GateReport> {
  const started = Date.now();
  const inherited = spec.thresholds ?? {};
  const checks: GateCheckResult[] = [];
  const allRawFixes: Array<RawFinding & { sourceCheck: string }> = [];

  for (const check of spec.checks) {
    const { result, rawFixes } = await runSingleCheck(check, inherited);
    checks.push(result);
    allRawFixes.push(...rawFixes);
    if (spec.failFast && !result.passed) {
      break;
    }
  }

  // Deduplicate fixes by (sourceCheck, category, title) and rank by severity
  const seen = new Set<string>();
  const deduped: Array<RawFinding & { sourceCheck: string }> = [];
  for (const fix of allRawFixes) {
    const key = `${fix.sourceCheck}::${fix.category}::${fix.title}`;
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(fix);
  }

  deduped.sort((a, b) => (SEVERITY_RANK[b.severity] ?? 0) - (SEVERITY_RANK[a.severity] ?? 0));
  const actionableFixes: GateActionableFix[] = deduped.map((f, idx) => ({
    id: `GATE-FIX-${String(idx + 1).padStart(3, "0")}`,
    priority: idx + 1,
    severity: f.severity,
    sourceCheck: f.sourceCheck,
    category: f.category,
    title: f.title,
    ...(f.location ? { location: f.location } : {}),
    suggestion: f.suggestion,
  }));

  const passedChecks = checks.filter((c) => c.passed).length;
  const failedChecks = checks.length - passedChecks;
  const passed = failedChecks === 0 && checks.length > 0;
  const meanScore =
    checks.length > 0 ? Math.round(checks.reduce((s, c) => s + c.score, 0) / checks.length) : 0;

  const summary = passed
    ? `PASS — all ${passedChecks}/${checks.length} experience checks passed (mean score ${meanScore}/100).`
    : `FAIL — ${failedChecks}/${checks.length} experience check(s) failed (mean score ${meanScore}/100, ${actionableFixes.length} actionable fix(es)).`;

  return {
    passed,
    summary,
    totalChecks: checks.length,
    passedChecks,
    failedChecks,
    meanScore,
    uncertainty: computeScoreUncertainty(
      meanScore,
      Math.max(1, checks.length),
      "uncalibrated-heuristic",
    ),
    reproducibility: { deterministic: true, command: "eve gate <spec.json> --json" },
    checks,
    actionableFixes,
    durationMs: Date.now() - started,
  };
}

/** Render a GateReport as clean Markdown. */
export function renderGateMarkdown(report: GateReport): string {
  const lines: string[] = [
    `# EVE Experience Gate — ${report.passed ? "PASS" : "FAIL"}`,
    "",
    report.summary,
    "",
    "| Check | Kind | Status | Score | Critical | Major | Reasons |",
    "| --- | --- | --- | ---: | ---: | ---: | --- |",
    ...report.checks.map(
      (c) =>
        `| ${c.name} | ${c.kind} | ${c.passed ? "PASS" : "FAIL"} | ${c.score}/100 | ${c.counts.critical} | ${c.counts.major} | ${c.failureReasons.join("; ") || "—"} |`,
    ),
  ];

  if (report.actionableFixes.length > 0) {
    lines.push("", "## Prioritized fixes", "");
    for (const fix of report.actionableFixes.slice(0, 20)) {
      const loc = fix.location ? ` (${fix.location})` : "";
      lines.push(
        `- **${fix.id} [${fix.severity.toUpperCase()}]** (${fix.sourceCheck}) ${fix.title}${loc} — ${fix.suggestion}`,
      );
    }
  }

  return lines.join("\n");
}
