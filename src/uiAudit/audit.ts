import { readdir, readFile, stat } from "node:fs/promises";
import { extname, join, relative } from "node:path";
import type { FindingSeverity } from "../core/types.js";
import { scoreFromFindings } from "../scoring/scorer.js";
import { computeScoreUncertainty } from "../scoring/uncertainty.js";
import { analyzeCustomRules, analyzeSwiftUiFile, analyzeWebUiFile } from "./rules.js";
import {
  type ActionableFix,
  type PlatformParitySpec,
  UI_AUDIT_DIMENSIONS,
  UI_DIMENSION_FOR_CATEGORY,
  type UiAuditDimension,
  type UiAuditDimensionScore,
  type UiAuditFinding,
  type UiAuditOptions,
  type UiAuditReport,
} from "./types.js";
import { registerUiAuditVocabulary } from "./vocabulary.js";

const SKIP_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  ".build",
  "target",
  "DerivedData",
  ".next",
  "coverage",
  "out",
  ".cache",
]);

const SWIFT_EXTS = new Set([".swift"]);
const WEB_EXTS = new Set([".tsx", ".jsx", ".html", ".htm", ".vue", ".svelte"]);

const SEVERITY_RANK: Record<FindingSeverity, number> = {
  critical: 4,
  major: 3,
  minor: 2,
  info: 1,
};

function isTestFile(filePath: string): boolean {
  const lower = filePath.toLowerCase();
  return (
    lower.includes("/tests/") ||
    lower.includes("/__tests__/") ||
    lower.endsWith("tests.swift") ||
    lower.endsWith("test.swift") ||
    lower.endsWith(".test.ts") ||
    lower.endsWith(".test.tsx") ||
    lower.endsWith(".spec.ts") ||
    lower.endsWith(".spec.tsx")
  );
}

async function collectFiles(
  root: string,
  allowedExts: ReadonlySet<string>,
  includeTests: boolean,
): Promise<string[]> {
  const info = await stat(root);
  if (info.isFile()) {
    return allowedExts.has(extname(root).toLowerCase()) ? [root] : [];
  }

  const out: string[] = [];
  async function walk(dir: string): Promise<void> {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (SKIP_DIRS.has(entry.name)) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
      } else if (entry.isFile()) {
        if (!allowedExts.has(extname(entry.name).toLowerCase())) continue;
        if (!includeTests && isTestFile(full)) continue;
        out.push(full);
      }
    }
  }
  await walk(root);
  return out.sort();
}

async function extractSymbols(dir: string, pattern: RegExp): Promise<Set<string>> {
  const allExts = new Set([...SWIFT_EXTS, ...WEB_EXTS, ".ts"]);
  const files = await collectFiles(dir, allExts, false);
  const symbols = new Set<string>();
  for (const file of files) {
    const content = await readFile(file, "utf8");
    const globalRe = new RegExp(
      pattern.source,
      pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`,
    );
    for (const match of content.matchAll(globalRe)) {
      const sym = match[1]?.trim();
      if (sym) symbols.add(sym);
    }
  }
  return symbols;
}

async function runParityCheck(
  spec: PlatformParitySpec,
  nextId: () => string,
): Promise<{
  findings: UiAuditFinding[];
  summary: NonNullable<UiAuditReport["parity"]>;
}> {
  const pattern = spec.symbolPattern
    ? new RegExp(spec.symbolPattern, "g")
    : /(?:struct\s+(\w+View)\s*:\s*View|case\s+(\w+)\b)/g;

  const allow = new Set(spec.allowMissing ?? []);
  const [primary, secondary] = await Promise.all([
    extractSymbols(spec.primaryPath, pattern),
    extractSymbols(spec.secondaryPath, pattern),
  ]);

  const missingInSecondary = [...primary].filter((s) => !secondary.has(s) && !allow.has(s)).sort();
  const missingInPrimary = [...secondary].filter((s) => !primary.has(s) && !allow.has(s)).sort();
  const sharedCount = [...primary].filter((s) => secondary.has(s)).length;

  const findings: UiAuditFinding[] = [];
  for (const sym of missingInSecondary) {
    findings.push({
      id: nextId(),
      ruleId: "ui.platform-parity-gap",
      severity: "major",
      category: "ui.platform-parity",
      title: `${sym} exists in ${spec.primaryLabel} but is missing in ${spec.secondaryLabel}`,
      description: `Cross-platform parity check found '${sym}' in ${spec.primaryLabel} (${spec.primaryPath}) without a counterpart in ${spec.secondaryLabel} (${spec.secondaryPath}).`,
      file: spec.secondaryPath,
      line: 1,
      excerpt: sym,
      suggestion: `Implement '${sym}' for ${spec.secondaryLabel} or add it to allowMissing if intentionally platform-specific.`,
    });
  }

  return {
    findings,
    summary: {
      primaryLabel: spec.primaryLabel,
      secondaryLabel: spec.secondaryLabel,
      primaryCount: primary.size,
      secondaryCount: secondary.size,
      sharedCount,
      missingInSecondary,
      missingInPrimary,
    },
  };
}

/** Deduplicate findings into severity-ranked, agent-actionable fix tickets. */
export function buildActionableFixes(findings: readonly UiAuditFinding[]): ActionableFix[] {
  const grouped = new Map<string, UiAuditFinding[]>();
  for (const f of findings) {
    const key = `${f.ruleId}::${f.severity}`;
    const list = grouped.get(key) ?? [];
    list.push(f);
    grouped.set(key, list);
  }

  const fixes = [...grouped.values()]
    .map((group) => {
      const first = group[0]!;
      return {
        ruleId: first.ruleId,
        severity: first.severity,
        category: first.category,
        title: first.title,
        occurrences: group.length,
        locations: group.slice(0, 10).map((g) => `${g.file}:${g.line}`),
        suggestion: first.suggestion,
      };
    })
    .sort((a, b) => {
      const sevDiff = (SEVERITY_RANK[b.severity] ?? 0) - (SEVERITY_RANK[a.severity] ?? 0);
      if (sevDiff !== 0) return sevDiff;
      return b.occurrences - a.occurrences;
    });

  return fixes.map((f, idx) => ({
    id: `FIX-${String(idx + 1).padStart(3, "0")}`,
    priority: idx + 1,
    ...f,
  }));
}

/**
 * Audit a UI codebase (SwiftUI and/or Web/React/HTML) for deterministic UX,
 * accessibility, theme-token, state-coverage, and safety invariants.
 */
export async function auditUi(options: UiAuditOptions): Promise<UiAuditReport> {
  registerUiAuditVocabulary();
  const started = Date.now();
  const platform = options.platform ?? "auto";
  const allowedExts =
    platform === "swiftui"
      ? SWIFT_EXTS
      : platform === "web"
        ? WEB_EXTS
        : new Set([...SWIFT_EXTS, ...WEB_EXTS]);

  const files = await collectFiles(options.targetPath, allowedExts, options.includeTests ?? false);
  let seq = 0;
  const nextId = () => `UI-${String(++seq).padStart(4, "0")}`;

  const findings: UiAuditFinding[] = [];
  for (const fullPath of files) {
    const content = await readFile(fullPath, "utf8");
    const rel = relative(options.targetPath, fullPath) || fullPath;
    const ext = extname(fullPath).toLowerCase();

    if (SWIFT_EXTS.has(ext)) {
      findings.push(...analyzeSwiftUiFile(rel, content, nextId, options.themeExemptPatterns));
    } else if (WEB_EXTS.has(ext)) {
      findings.push(...analyzeWebUiFile(rel, content, nextId));
    }

    if (options.customRules && options.customRules.length > 0) {
      findings.push(...analyzeCustomRules(rel, content, options.customRules, nextId));
    }
  }

  let paritySummary: UiAuditReport["parity"];
  if (options.parity) {
    const parityRes = await runParityCheck(options.parity, nextId);
    findings.push(...parityRes.findings);
    paritySummary = parityRes.summary;
  }

  const activeDimensions: readonly UiAuditDimension[] = options.parity
    ? UI_AUDIT_DIMENSIONS
    : UI_AUDIT_DIMENSIONS.filter((d) => d !== "ui.platformParity");

  const scores: UiAuditDimensionScore[] = activeDimensions.map((dimension) => {
    const relevant = findings.filter((f) => UI_DIMENSION_FOR_CATEGORY[f.category] === dimension);
    const scored = scoreFromFindings(dimension, relevant);
    return { dimension, value: scored.value, evidence: scored.evidence };
  });

  const overallScore =
    scores.length > 0
      ? Math.round(scores.reduce((sum, s) => sum + s.value, 0) / scores.length)
      : 100;

  const counts = {
    critical: findings.filter((f) => f.severity === "critical").length,
    major: findings.filter((f) => f.severity === "major").length,
    minor: findings.filter((f) => f.severity === "minor").length,
    info: findings.filter((f) => f.severity === "info").length,
  };

  return {
    targetPath: options.targetPath,
    platform,
    filesScanned: files.length,
    overallScore,
    uncertainty: computeScoreUncertainty(
      overallScore,
      Math.max(1, files.length),
      "uncalibrated-heuristic",
    ),
    reproducibility: {
      deterministic: true,
      command: `eve ui-audit ${options.targetPath} --platform ${platform} --json`,
    },
    counts,
    scores,
    findings,
    actionableFixes: buildActionableFixes(findings),
    ...(paritySummary ? { parity: paritySummary } : {}),
    durationMs: Date.now() - started,
  };
}

/** Render a UI audit report as crisp, agent- and human-readable Markdown. */
export function renderUiAuditMarkdown(report: UiAuditReport): string {
  const lines: string[] = [
    `# EVE UI Audit — ${report.targetPath}`,
    "",
    `- **Overall score:** ${report.overallScore}/100`,
    `- **Files scanned:** ${report.filesScanned} (platform: ${report.platform}, ${report.durationMs}ms)`,
    `- **Findings:** ${report.counts.critical} critical, ${report.counts.major} major, ${report.counts.minor} minor, ${report.counts.info} info`,
    "",
    "## Dimension scores",
    "",
    "| Dimension | Score | Evidence |",
    "| --- | ---: | --- |",
    ...report.scores.map((s) => `| ${s.dimension} | ${s.value}/100 | ${s.evidence[0] ?? ""} |`),
  ];

  if (report.parity) {
    lines.push(
      "",
      "## Platform parity",
      "",
      `- ${report.parity.primaryLabel}: ${report.parity.primaryCount} symbols | ${report.parity.secondaryLabel}: ${report.parity.secondaryCount} symbols | shared: ${report.parity.sharedCount}`,
      `- Missing in ${report.parity.secondaryLabel}: ${report.parity.missingInSecondary.length > 0 ? report.parity.missingInSecondary.join(", ") : "none"}`,
    );
  }

  if (report.actionableFixes.length > 0) {
    lines.push("", "## Prioritized actionable fixes", "");
    for (const fix of report.actionableFixes) {
      lines.push(
        `### ${fix.id} [${fix.severity.toUpperCase()}] ${fix.title} (${fix.occurrences}x)`,
        `- **Rule:** \`${fix.ruleId}\``,
        `- **Locations:** ${fix.locations.join(", ")}`,
        `- **Fix:** ${fix.suggestion}`,
        "",
      );
    }
  } else {
    lines.push("", "No UI findings detected.");
  }

  return lines.join("\n");
}
