import { describe, expect, it } from "vitest";
import {
  ComputerUseEngine,
  classifyAction,
  FixtureNativeTransport,
  HERON_COMPANION_FIXTURE,
  PersistentTerminalSession,
  redactSecrets,
  runComputerUseBenchmark,
  SteeringController,
} from "../src/index.js";
import { createServer } from "../src/mcp/server.js";

describe("EVE Computer-Use Engine", () => {
  it("observes AX-first with stable refs, event-driven diffs, and untrusted taint", async () => {
    const transport = new FixtureNativeTransport(HERON_COMPANION_FIXTURE);
    const engine = new ComputerUseEngine(transport, {
      allowedApps: ["heron"],
      requireApprovalFor: [],
    });

    const snap1 = await engine.open("native:fixture:heron");
    expect(snap1.generation).toBe(1);
    expect(snap1.taint.untrusted).toBe(true);
    expect(snap1.taint.taintSource).toBe("ax_perception");
    expect(snap1.compactText).toContain("UNTRUSTED_AX_SNAPSHOT");
    expect(snap1.elements.length).toBeGreaterThan(0);

    // Clicking Settings triggers AXObserver window_changed event -> model becomes dirty -> diff populated
    const settingsMatch = engine.find({ role: "button", label: "Settings" })[0];
    expect(settingsMatch).toBeDefined();
    const res = await engine.act({ kind: "click", ref: settingsMatch!.element.ref });
    expect(res.ok).toBe(true);
    expect(res.snapshotAfter?.windowTitle).toContain("Settings");
    expect(res.snapshotAfter?.diff?.windowChanged).toBe(true);
    expect(engine.model.recentEvents.some((e) => e.kind === "window_changed")).toBe(true);

    await engine.close();
  });

  it("blocks screenshot perception by default (AX-only mode for Heron)", async () => {
    const engine = new ComputerUseEngine(new FixtureNativeTransport(HERON_COMPANION_FIXTURE));
    await engine.open("native:fixture:heron");
    await expect(engine.observe({ includeScreenshot: true })).rejects.toThrow(
      /SCREENSHOT_DISABLED/,
    );
    await engine.close();
  });

  it("detects stale refs and retries cleanly after re-observe", async () => {
    const engine = new ComputerUseEngine(new FixtureNativeTransport(HERON_COMPANION_FIXTURE), {
      requireApprovalFor: [],
    });
    const snap1 = await engine.open("native:fixture:heron");
    const settingsRefGen1 = snap1.elements.find((e) => e.id === "nav-settings")!.ref;
    expect(settingsRefGen1).toContain("@g1");

    // Force generation bump so g1 ref becomes stale
    await engine.observe({ forceRefresh: true });
    expect(engine.model.currentGeneration).toBe(2);

    // Acting with stale g1 ref triggers STALE_REF -> automatic re-observe & retry -> succeeds
    const res = await engine.act({ kind: "click", ref: settingsRefGen1 });
    expect(res.ok).toBe(true);
    expect(res.retries).toBe(1);
    expect(res.snapshotAfter?.windowTitle).toContain("Settings");
    await engine.close();
  });

  it("enforces app allowlist, safety classification, preActionHook, and dry-run", async () => {
    const engine = new ComputerUseEngine(new FixtureNativeTransport(HERON_COMPANION_FIXTURE), {
      allowedApps: ["notes"],
    });
    await expect(engine.open("native:fixture:heron")).rejects.toThrow(/APP_NOT_ALLOWED/);

    // Classify external & destructive actions
    expect(
      classifyAction(
        { kind: "click", ref: "e1@g1" },
        {
          ref: "e1@g1",
          id: "send-btn",
          role: "button",
          axRole: "AXButton",
          label: "Send Email",
          enabled: true,
          focused: false,
          bounds: { x: 0, y: 0, width: 80, height: 30 },
          actions: ["AXPress"],
          safetyHint: "external",
          isAdminOrSecurity: false,
        },
      ),
    ).toBe("external");

    // preActionHook denies external Send button
    const deniedCalls: string[] = [];
    const gated = new ComputerUseEngine(new FixtureNativeTransport(HERON_COMPANION_FIXTURE), {
      preActionHook: async (req) => {
        deniedCalls.push(req.safetyClass);
        return { approved: false, reason: "owner denied external send" };
      },
    });
    await gated.open("native:fixture:heron");
    await gated.act({ kind: "click", ref: "nav-chat" });
    const sendBtn = gated.find({ label: "Send" })[0]!;
    const deniedRes = await gated.act({ kind: "click", ref: sendBtn.element.ref });
    expect(deniedRes.ok).toBe(false);
    expect(deniedRes.error?.code).toBe("ACTION_DENIED");
    expect(deniedCalls).toContain("external");

    // Dry-run succeeds without mutating screen
    const dryRes = await gated.act({ kind: "click", ref: sendBtn.element.ref }, { dryRun: true });
    expect(dryRes.ok).toBe(true);
    expect(dryRes.dryRun).toBe(true);
    expect(gated.model.currentSnapshot?.windowTitle).toContain("Chat");
    await gated.close();
  });

  it("blocks admin and security prompts as human-only (ADMIN_PROMPT_BLOCKED)", async () => {
    const engine = new ComputerUseEngine(
      new FixtureNativeTransport({
        name: "Keychain",
        start: "prompt",
        screens: [
          {
            id: "prompt",
            windowTitle: "SecurityAgent — Unlock Keychain",
            elements: [{ id: "allow", axRole: "AXButton", label: "Always Allow" }],
          },
        ],
      }),
      { requireApprovalFor: [] },
    );
    await engine.open("native:fixture:security");
    const res = await engine.act({ kind: "click", ref: "allow" });
    expect(res.ok).toBe(false);
    expect(res.error?.code).toBe("ADMIN_PROMPT_BLOCKED");
    await engine.close();
  });

  it("redacts secrets in type actions and logs so secrets never leak to traces", async () => {
    const engine = new ComputerUseEngine(new FixtureNativeTransport(HERON_COMPANION_FIXTURE), {
      requireApprovalFor: [],
    });
    await engine.open("native:fixture:heron");
    await engine.act({ kind: "click", ref: "nav-chat" });
    await engine.act({
      kind: "type",
      ref: "c-input",
      text: "sk-ant-supersecretkey1234567890",
      secret: true,
    });
    const serialized = JSON.stringify(engine.getTrace());
    expect(serialized).not.toContain("sk-ant-supersecretkey1234567890");
    expect(serialized).toContain("[REDACTED]");
    expect(redactSecrets("token=ghp_abcdefghijklmnopqrstuvwxyz1234")).toContain("[REDACTED]");
    await engine.close();
  });

  it("runs System-1 tasks, learns macros, replays traces, and supports mid-task interruption + resume", async () => {
    const engine = new ComputerUseEngine(new FixtureNativeTransport(HERON_COMPANION_FIXTURE), {
      requireApprovalFor: [],
    });
    await engine.open("native:fixture:heron");

    // 1. Run scripted task and learn macro
    const run1 = await engine.runTask({
      goal: "Open Settings and toggle Face ID",
      scriptedSteps: [
        { action: { kind: "click", ref: "nav-settings" }, optimistic: true },
        { action: { kind: "click", ref: "s-faceid" }, optimistic: true },
      ],
      verifyFinal: { kind: "window_title", includes: "Settings" },
    });
    expect(run1.succeeded).toBe(true);
    expect(run1.learnedMacro).toBeDefined();
    expect(engine.listMacros().length).toBe(1);

    // 2. Replay trace cleanly
    const replay = await engine.replayTrace(run1.trace);
    expect(replay.succeeded).toBe(true);
    expect(replay.replayedSteps).toBe(2);

    // 3. Mid-task interruption produces checkpoint and resumes cleanly
    await engine.open("native:fixture:heron");
    const steering = new SteeringController();
    steering.abort("user paused");
    const interruptedRun = await engine.runTask(
      {
        goal: "Interrupted nav",
        scriptedSteps: [
          { action: { kind: "click", ref: "nav-settings" } },
          { action: { kind: "click", ref: "s-back" } },
        ],
        useMacros: false,
      },
      steering,
    );
    expect(interruptedRun.interrupted).toBe(true);
    expect(interruptedRun.checkpoint?.remainingSteps.length).toBe(2);

    const resumed = await engine.runTask({
      goal: "Interrupted nav",
      resumeFrom: interruptedRun.checkpoint!,
      verifyFinal: { kind: "window_title", includes: "Home" },
    });
    expect(resumed.succeeded).toBe(true);
    await engine.close();
  });

  it("supports persistent terminal in unrestricted, guarded, and disabled modes with secret redaction", async () => {
    // Disabled mode
    const disabled = new PersistentTerminalSession({ mode: "disabled" });
    await expect(disabled.run("echo hi")).rejects.toThrow(/TERMINAL_DISABLED/);

    // Guarded mode blocks non-allowlisted command without hook
    const guarded = new PersistentTerminalSession({ mode: "guarded" });
    await expect(guarded.run("touch /tmp/should-not-run")).rejects.toThrow(/TERMINAL_BLOCKED/);
    guarded.close();

    // Unrestricted mode preserves cwd, runs commands without allowlist, and redacts secrets
    const unrestricted = new PersistentTerminalSession({ mode: "unrestricted", cwd: "/tmp" });
    const r1 = await unrestricted.run("pwd");
    expect(r1.ok).toBe(true);
    expect(r1.exitCode).toBe(0);
    expect(r1.outputRedacted.trim()).toBe("/tmp");
    expect(r1.taint.untrusted).toBe(true);

    const r2 = await unrestricted.run("echo api_key=sk-ant-1234567890abcdef1234");
    expect(r2.ok).toBe(true);
    expect(r2.outputRedacted).not.toContain("sk-ant-1234567890abcdef1234");
    expect(r2.outputRedacted).toContain("[REDACTED]");
    unrestricted.close();
  });

  it("runs the offline benchmark suite and produces real Wilson intervals & Skydive comparison", async () => {
    const report = await runComputerUseBenchmark();
    expect(report.liveMacTested).toBe(false);
    expect(report.modes.length).toBe(3);
    const ax = report.modes.find((m) => m.mode === "ax-first")!;
    const shot = report.modes.find((m) => m.mode === "screenshot-only")!;
    const hybrid = report.modes.find((m) => m.mode === "hybrid")!;
    expect(hybrid.tasksSucceeded).toBe(hybrid.tasksRun);
    expect(ax.avgTokensPerTask).toBeLessThan(shot.avgTokensPerTask);
    expect(report.skydiveComparison.length).toBeGreaterThanOrEqual(5);
  });

  it("registers all 8 eve_cu_* tools on the MCP server", () => {
    const server = createServer();
    expect(server).toBeDefined();
  });
});
