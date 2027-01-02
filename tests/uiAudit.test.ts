import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runDoctorTool, runUiAuditTool } from "../src/mcp/tools.js";
import { auditUi, renderUiAuditMarkdown } from "../src/uiAudit/index.js";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "eve-ui-audit-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

describe("auditUi — SwiftUI and Web UI experience & safety invariants", () => {
  it("flags approval button defaultAction, hardcoded system font, and missing a11y label in SwiftUI", async () => {
    const dir = await makeTempDir();
    await writeFile(
      join(dir, "ApprovalSheet.swift"),
      [
        "import SwiftUI",
        "struct ApprovalSheet: View {",
        "  @State var isLoading = false",
        "  var body: some View {",
        "    VStack {",
        '      Text("Approve action").font(.system(size: 15))',
        "      Button(action: approve) {",
        '        Image(systemName: "checkmark")',
        "      }",
        "      .keyboardShortcut(.defaultAction)",
        "      .frame(width: 24, height: 24)",
        "    }",
        "  }",
        "}",
      ].join("\n"),
    );

    const report = await auditUi({ targetPath: dir, platform: "swiftui" });
    expect(report.filesScanned).toBe(1);
    expect(report.counts.critical).toBe(1);
    expect(report.findings.some((f) => f.ruleId === "swiftui.approval-default-action")).toBe(true);
    expect(report.findings.some((f) => f.ruleId === "swiftui.hardcoded-system-font-size")).toBe(
      true,
    );
    expect(report.findings.some((f) => f.ruleId === "swiftui.icon-button-missing-a11y")).toBe(true);
    expect(report.findings.some((f) => f.ruleId === "swiftui.tiny-touch-target")).toBe(true);
    expect(report.findings.some((f) => f.ruleId === "swiftui.async-missing-error-state")).toBe(
      true,
    );
    expect(report.actionableFixes[0]?.severity).toBe("critical");

    const md = renderUiAuditMarkdown(report);
    expect(md).toContain("Prioritized actionable fixes");
    expect(md).toContain("swiftui.approval-default-action");
  });

  it("passes clean SwiftUI code using theme tokens and accessible controls", async () => {
    const dir = await makeTempDir();
    await writeFile(
      join(dir, "CleanApprovalView.swift"),
      [
        "import SwiftUI",
        "struct CleanApprovalView: View {",
        "  @State var isLoading = false",
        "  @State var errorMessage: String? = nil",
        "  var body: some View {",
        "    VStack {",
        '      Button(action: approve) { Image(systemName: "checkmark") }',
        '        .accessibilityLabel("Approve request")',
        "        .frame(minWidth: 44, minHeight: 44)",
        "    }",
        "  }",
        "}",
      ].join("\n"),
    );

    const report = await auditUi({ targetPath: dir, platform: "swiftui" });
    expect(report.counts.critical).toBe(0);
    expect(report.counts.major).toBe(0);
    expect(report.overallScore).toBe(100);
  });

  it("detects Web UX & safety issues and cross-platform parity gaps", async () => {
    const dir = await makeTempDir();
    const macDir = join(dir, "mac");
    const iosDir = join(dir, "ios");
    await mkdir(macDir, { recursive: true });
    await mkdir(iosDir, { recursive: true });

    await writeFile(
      join(dir, "Dialog.tsx"),
      [
        "export function Dialog() {",
        "  return (",
        "    <div onClick={() => {}}>",
        '      <img src="/logo.png" />',
        "      <button autoFocus>Approve Transfer</button>",
        "    </div>",
        "  );",
        "}",
      ].join("\n"),
    );
    await writeFile(
      join(macDir, "Screens.swift"),
      "struct HomeView: View {}\nstruct ModelsView: View {}\n",
    );
    await writeFile(join(iosDir, "Screens.swift"), "struct HomeView: View {}\n");

    const report = await auditUi({
      targetPath: dir,
      parity: {
        primaryLabel: "mac",
        primaryPath: macDir,
        secondaryLabel: "ios",
        secondaryPath: iosDir,
      },
    });

    expect(report.findings.some((f) => f.ruleId === "web.approval-autofocus")).toBe(true);
    expect(report.findings.some((f) => f.ruleId === "web.img-missing-alt")).toBe(true);
    expect(report.findings.some((f) => f.ruleId === "web.non-semantic-click-handler")).toBe(true);
    expect(report.parity?.missingInSecondary).toContain("ModelsView");
  });

  it("exposes eve_ui_audit and eve_doctor through MCP tool handlers", async () => {
    const dir = await makeTempDir();
    await writeFile(
      join(dir, "Ok.swift"),
      'struct OkView: View { var body: some View { Text("Hi") } }\n',
    );

    const [auditOut, doctorOut] = await Promise.all([
      runUiAuditTool({
        target_path: dir,
        platform: "swiftui",
        include_tests: false,
        response_format: "json" as never,
      }),
      runDoctorTool({ response_format: "json" as never }),
    ]);
    expect((auditOut.structured as { overallScore: number }).overallScore).toBe(100);
    expect(Array.isArray((doctorOut.structured as { surfaces: unknown[] }).surfaces)).toBe(true);
  });
});
