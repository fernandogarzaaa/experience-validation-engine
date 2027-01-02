import { describe, expect, it } from "vitest";
import { HeuristicCognition } from "../src/cognition/heuristicCognition.js";
import { EveSession } from "../src/engine/session.js";
import {
  FixtureNativeTransport,
  HERON_COMPANION_FIXTURE,
  IosSimTransport,
  MacOsAxTransport,
  NativeAccessibilityAdapter,
} from "../src/native/index.js";
import { getPersona } from "../src/personas/index.js";
import { computeScoreUncertainty } from "../src/scoring/uncertainty.js";

describe("NativeAccessibilityAdapter — macOS/iOS native UI backend & offline fixture", () => {
  it("drives the offline Heron Companion SwiftUI fixture end-to-end through EveSession on Linux", async () => {
    const adapter = new NativeAccessibilityAdapter({
      transport: new FixtureNativeTransport(HERON_COMPANION_FIXTURE),
    });

    const session = new EveSession({
      adapter,
      persona: getPersona("first-time-user"),
      policy: new HeuristicCognition(),
      startUrl: "native:fixture:heron",
      goal: "approve the pending file write",
      goalSuccessSignals: ["Approved and completed"],
      maxSteps: 15,
      seed: 42,
    });

    const result = await session.run();
    expect(result.error).toBeNull();
    expect(result.iterations.length).toBeGreaterThan(0);
    expect(result.scores.length).toBeGreaterThan(0);
  });

  it("navigates, types, presses buttons, and handles Escape back on the fixture", async () => {
    const adapter = new NativeAccessibilityAdapter();
    await adapter.open("native:fixture:heron", { width: 960, height: 680 });

    const home = await adapter.snapshot();
    expect(home.title).toContain("Home");
    const chatBtn = home.elements.find((e) => e.text === "Open Chat");
    expect(chatBtn).toBeDefined();

    await adapter.clickAt({
      x: chatBtn!.box.x + 10,
      y: chatBtn!.box.y + 10,
    });

    const chat = await adapter.snapshot();
    expect(chat.title).toContain("Chat");
    const input = chat.elements.find((e) => e.role === "textbox");
    expect(input).toBeDefined();
    await adapter.clickAt({ x: input!.box.x + 10, y: input!.box.y + 10 });
    await adapter.typeText("Write plan.md", 10);

    const afterType = await adapter.snapshot();
    expect(afterType.elements.find((e) => e.role === "textbox")?.value).toBe("Write plan.md");

    await adapter.goBack();
    const backHome = await adapter.snapshot();
    expect(backHome.title).toContain("Home");
  });

  it("fails with clear actionable errors when live macOS/iOS transports are invoked on non-macOS", async () => {
    if (process.platform === "darwin") return;
    await expect(new MacOsAxTransport().open("native:macos:Heron")).rejects.toThrow(
      /requires macOS/i,
    );
    await expect(new IosSimTransport().open("native:ios:app.heron.phone")).rejects.toThrow(
      /requires macOS/i,
    );
  });

  it("computes calibrated Wilson uncertainty bounds without false precision", () => {
    const uSmall = computeScoreUncertainty(80, 4, "uncalibrated-heuristic");
    const uLarge = computeScoreUncertainty(80, 200, "empirical-calibrated");
    expect(uSmall.lower).toBeLessThanOrEqual(80);
    expect(uSmall.upper).toBeGreaterThanOrEqual(80);
    expect(uLarge.upper - uLarge.lower).toBeLessThan(uSmall.upper - uSmall.lower);
    expect(uSmall.calibrationStatus).toBe("uncalibrated-heuristic");
    expect(uLarge.calibrationStatus).toBe("empirical-calibrated");
  });
});
