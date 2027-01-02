import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { renderGateMarkdown, runExperienceGate } from "../src/gate/index.js";
import { runExperienceGateTool } from "../src/mcp/tools.js";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "eve-gate-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

describe("runExperienceGate — multi-check coding-agent experience gate", () => {
  it("passes when all checks satisfy thresholds", async () => {
    const dir = await makeTempDir();
    await writeFile(
      join(dir, "Clean.swift"),
      'struct CleanView: View { var body: some View { Text("OK") } }\n',
    );

    const report = await runExperienceGate({
      thresholds: { minScore: 60, maxCritical: 0 },
      checks: [
        {
          kind: "ui-audit",
          name: "swiftui-safety",
          options: { targetPath: dir, platform: "swiftui" },
        },
        {
          kind: "session",
          name: "mock-smoke",
          url: "mock:",
          persona: "first-time-user",
          maxSteps: 10,
          seed: 7,
        },
      ],
    });

    expect(report.passed).toBe(true);
    expect(report.passedChecks).toBe(2);
    expect(report.failedChecks).toBe(0);
    expect(renderGateMarkdown(report)).toContain("PASS");
  });

  it("fails with prioritized actionable fixes when a critical UI safety violation exists", async () => {
    const dir = await makeTempDir();
    await writeFile(
      join(dir, "Unsafe.swift"),
      'Button("Approve") { go() }.keyboardShortcut(.defaultAction)\n',
    );

    const out = await runExperienceGateTool({
      fail_fast: true,
      thresholds: { min_score: 80, max_critical: 0 },
      checks: [
        {
          kind: "ui-audit",
          name: "approval-safety",
          target_path: dir,
          platform: "swiftui",
          include_tests: false,
        },
      ],
      response_format: "json" as never,
    });

    const structured = out.structured as {
      passed: boolean;
      actionableFixes: Array<{ severity: string }>;
    };
    expect(structured.passed).toBe(false);
    expect(structured.actionableFixes[0]?.severity).toBe("critical");
  });
});
