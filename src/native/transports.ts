import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { AXNode, AXTreeSnapshot, NativeFixtureApp, NativeTransport } from "./types.js";

const execFileAsync = promisify(execFile);

/**
 * Built-in offline SwiftUI-style native app fixture modeled on Heron Companion
 * (Home -> Chat -> Approval Sheet -> Settings) so native-app experience
 * validation runs deterministically on Linux CI without macOS.
 */
export const HERON_COMPANION_FIXTURE: NativeFixtureApp = {
  name: "Heron Companion",
  start: "home",
  screens: [
    {
      id: "home",
      windowTitle: "Heron Companion — Home",
      elements: [
        { id: "h-title", axRole: "AXHeading", label: "Heron Companion" },
        { id: "h-status", axRole: "AXStaticText", label: "Ready — Connected to local core" },
        { id: "nav-chat", axRole: "AXButton", label: "Open Chat", goto: "chat" },
        {
          id: "nav-approvals",
          axRole: "AXButton",
          label: "Pending Approvals (1)",
          goto: "approval",
        },
        { id: "nav-settings", axRole: "AXButton", label: "Settings", goto: "settings" },
      ],
    },
    {
      id: "chat",
      windowTitle: "Heron Companion — Chat",
      elements: [
        { id: "c-title", axRole: "AXHeading", label: "Chat with Heron" },
        {
          id: "c-input",
          axRole: "AXTextField",
          label: "Ask Heron anything",
          editable: true,
          value: "",
        },
        { id: "c-send", axRole: "AXButton", label: "Send message", goto: "approval" },
        { id: "c-back", axRole: "AXButton", label: "Back to Home", goto: "home" },
      ],
    },
    {
      id: "approval",
      windowTitle: "Heron Companion — Approval Required",
      elements: [
        { id: "a-title", axRole: "AXHeading", label: "Write plan.md in your working folder?" },
        {
          id: "a-impact",
          axRole: "AXStaticText",
          label: "Changes files in your working folder. You can undo it afterwards.",
        },
        { id: "a-deny", axRole: "AXButton", label: "Deny", goto: "home", focused: true },
        { id: "a-allow", axRole: "AXButton", label: "Allow once", goto: "approved" },
      ],
    },
    {
      id: "approved",
      windowTitle: "Heron Companion — Done",
      elements: [
        { id: "d-title", axRole: "AXHeading", label: "Approved and completed" },
        {
          id: "d-note",
          axRole: "AXStaticText",
          label: "plan.md was written safely in your working folder.",
        },
        { id: "d-home", axRole: "AXButton", label: "Return to Home", goto: "home" },
      ],
    },
    {
      id: "settings",
      windowTitle: "Heron Companion — Settings",
      elements: [
        { id: "s-title", axRole: "AXHeading", label: "Settings" },
        {
          id: "s-faceid",
          axRole: "AXCheckBox",
          label: "Require Face ID for remote phone approvals",
        },
        { id: "s-back", axRole: "AXButton", label: "Back to Home", goto: "home" },
      ],
    },
  ],
};

/** Offline deterministic native fixture transport (testable on Linux, macOS, Windows). */
export class FixtureNativeTransport implements NativeTransport {
  readonly platform = "fixture" as const;
  private screenId: string;
  private focusedId: string | null = null;
  private readonly values = new Map<string, string>();
  private readonly checked = new Set<string>();
  private target = "native:fixture:heron";
  private readonly listeners = new Set<
    (event: import("../computerUse/types.js").AXEvent) => void
  >();

  subscribe(listener: (event: import("../computerUse/types.js").AXEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(
    kind: import("../computerUse/types.js").AXEventKind,
    extra?: { readonly elementId?: string; readonly windowTitle?: string; readonly value?: string },
  ): void {
    const event: import("../computerUse/types.js").AXEvent = {
      kind,
      timestampMs: Date.now(),
      target: this.target,
      ...(extra?.elementId !== undefined ? { elementId: extra.elementId } : {}),
      ...(extra?.windowTitle !== undefined ? { windowTitle: extra.windowTitle } : {}),
      ...(extra?.value !== undefined ? { value: extra.value } : {}),
    };
    for (const listener of this.listeners) listener(event);
  }

  constructor(private readonly app: NativeFixtureApp = HERON_COMPANION_FIXTURE) {
    this.screenId = app.start;
  }

  async open(target: string): Promise<void> {
    this.target = target;
    this.screenId = this.app.start;
    this.focusedId = null;
  }

  async tree(): Promise<AXTreeSnapshot> {
    const screen = this.app.screens.find((s) => s.id === this.screenId) ?? this.app.screens[0]!;
    let y = 40;
    const children: AXNode[] = screen.elements.map((el) => {
      const height = el.height ?? (el.axRole === "AXHeading" ? 36 : 44);
      const width = el.width ?? 360;
      const node: AXNode = {
        id: el.id,
        axRole: el.axRole,
        label: el.label,
        ...(el.editable ? { value: this.values.get(el.id) ?? el.value ?? "" } : {}),
        ...(el.axRole === "AXCheckBox" ? { value: this.checked.has(el.id) ? "1" : "0" } : {}),
        bounds: { x: 40, y, width, height },
        enabled: el.enabled ?? true,
        focused: this.focusedId ? this.focusedId === el.id : Boolean(el.focused),
        actions: el.axRole === "AXButton" || el.axRole === "AXCheckBox" ? ["AXPress"] : [],
      };
      y += height + 16;
      return node;
    });

    return {
      target: `${this.target}#${screen.id}`,
      windowTitle: screen.windowTitle,
      width: 960,
      height: 680,
      root: {
        id: `window-${screen.id}`,
        axRole: "AXWindow",
        title: screen.windowTitle,
        bounds: { x: 0, y: 0, width: 960, height: 680 },
        enabled: true,
        children,
      },
    };
  }

  async press(node: AXNode): Promise<void> {
    const screen = this.app.screens.find((s) => s.id === this.screenId);
    const spec = screen?.elements.find((e) => e.id === node.id);
    if (!spec || spec.enabled === false) return;
    this.focusedId = spec.id;
    if (spec.axRole === "AXCheckBox") {
      if (this.checked.has(spec.id)) this.checked.delete(spec.id);
      else this.checked.add(spec.id);
    }
    this.emit("focus_changed", { elementId: spec.id });
    if (spec.axRole === "AXCheckBox") {
      this.emit("value_changed", {
        elementId: spec.id,
        value: this.checked.has(spec.id) ? "1" : "0",
      });
    }
    if (spec.goto && this.app.screens.some((s) => s.id === spec.goto)) {
      this.screenId = spec.goto;
      this.focusedId = null;
      const next = this.app.screens.find((s) => s.id === this.screenId);
      this.emit("window_changed", { windowTitle: next?.windowTitle ?? "" });
    }
  }

  async typeText(text: string): Promise<void> {
    const screen = this.app.screens.find((s) => s.id === this.screenId);
    const target =
      screen?.elements.find((e) => e.id === this.focusedId && e.editable) ??
      screen?.elements.find((e) => e.editable);
    if (!target) return;
    const prev = this.values.get(target.id) ?? target.value ?? "";
    const nextVal = prev + text;
    this.values.set(target.id, nextVal);
    this.emit("value_changed", { elementId: target.id, value: nextVal });
  }

  async pressKey(key: string): Promise<void> {
    const screen = this.app.screens.find((s) => s.id === this.screenId);
    if (!screen) return;
    if (key === "Escape") {
      const back = screen.elements.find((e) => /back|deny|cancel|home/i.test(e.label) && e.goto);
      if (back?.goto) {
        this.screenId = back.goto;
        this.focusedId = null;
      }
      return;
    }
    if (key === "Enter" && this.focusedId) {
      const focused = screen.elements.find((e) => e.id === this.focusedId);
      if (focused?.goto) {
        this.screenId = focused.goto;
        this.focusedId = null;
      }
    }
  }

  async scroll(_deltaY: number): Promise<void> {}
  async close(): Promise<void> {}
}

/**
 * macOS Accessibility API transport via JXA (osascript -l JavaScript / System Events).
 * Reads the real AXUIElement tree of a running macOS app and dispatches AXPress / keystrokes.
 */
export class MacOsAxTransport implements NativeTransport {
  readonly platform = "macos-ax" as const;
  private appName = "";

  async open(target: string): Promise<void> {
    if (process.platform !== "darwin") {
      throw new Error(
        `MacOsAxTransport requires macOS (current platform: ${process.platform}). Use "native:fixture:heron" for offline testing on Linux.`,
      );
    }
    this.appName = target
      .replace(/^native:macos:/, "")
      .replace(/^macos-ax:\/\//, "")
      .trim();
    if (!this.appName)
      throw new Error("MacOsAxTransport requires a macOS app name (e.g. native:macos:Heron).");
  }

  async tree(): Promise<AXTreeSnapshot> {
    const script = `
      const se = Application("System Events");
      const proc = se.processes.byName(${JSON.stringify(this.appName)});
      const win = proc.windows[0];
      const pos = win.position();
      const sz = win.size();
      let seq = 0;
      function walk(el, depth) {
        const id = "ax-" + (++seq);
        let role = "AXUnknown", label = "", value = "", enabled = true, focused = false;
        let x = 0, y = 0, w = 0, h = 0;
        try { role = String(el.role()); } catch {}
        try { label = String(el.title() || el.description() || el.name() || ""); } catch {}
        try { const v = el.value(); if (v !== null && v !== undefined) value = String(v); } catch {}
        try { enabled = Boolean(el.enabled()); } catch {}
        try { focused = Boolean(el.focused()); } catch {}
        try { const p = el.position(); x = p[0]; y = p[1]; } catch {}
        try { const s = el.size(); w = s[0]; h = s[1]; } catch {}
        const children = [];
        if (depth < 6) {
          try {
            const kids = el.uiElements();
            for (let i = 0; i < kids.length && i < 80; i++) children.push(walk(kids[i], depth + 1));
          } catch {}
        }
        return { id, axRole: role, label, value, bounds: { x, y, width: w, height: h }, enabled, focused, children };
      }
      JSON.stringify({
        target: ${JSON.stringify(`native:macos:${this.appName}`)},
        windowTitle: String(win.name() || ${JSON.stringify(this.appName)}),
        width: sz[0], height: sz[1],
        root: walk(win, 0)
      });
    `;
    const { stdout } = await execFileAsync("osascript", ["-l", "JavaScript", "-e", script]);
    return JSON.parse(stdout.trim()) as AXTreeSnapshot;
  }

  async press(node: AXNode): Promise<void> {
    const cx = Math.round(node.bounds.x + node.bounds.width / 2);
    const cy = Math.round(node.bounds.y + node.bounds.height / 2);
    const script = `
      const se = Application("System Events");
      const proc = se.processes.byName(${JSON.stringify(this.appName)});
      proc.frontmost = true;
      se.click({ at: [${cx}, ${cy}] });
    `;
    await execFileAsync("osascript", ["-l", "JavaScript", "-e", script]);
  }

  async typeText(text: string): Promise<void> {
    const script = `
      const se = Application("System Events");
      se.keystroke(${JSON.stringify(text)});
    `;
    await execFileAsync("osascript", ["-l", "JavaScript", "-e", script]);
  }

  async pressKey(key: string): Promise<void> {
    const code = key === "Enter" ? 36 : key === "Escape" ? 53 : key === "Tab" ? 48 : 36;
    const script = `Application("System Events").keyCode(${code});`;
    await execFileAsync("osascript", ["-l", "JavaScript", "-e", script]);
  }

  async scroll(_deltaY: number): Promise<void> {}
  async close(): Promise<void> {}
}

/**
 * iOS Simulator accessibility transport via xcrun simctl + idb accessibility hierarchy.
 */
export class IosSimTransport implements NativeTransport {
  readonly platform = "ios-sim" as const;
  private bundleId = "";
  private udid = "booted";

  async open(target: string): Promise<void> {
    if (process.platform !== "darwin") {
      throw new Error(
        `IosSimTransport requires macOS with Xcode Simulator (current platform: ${process.platform}). Use "native:fixture:heron" for offline testing on Linux.`,
      );
    }
    this.bundleId = target
      .replace(/^native:ios:/, "")
      .replace(/^ios-sim:\/\//, "")
      .trim();
    if (!this.bundleId)
      throw new Error(
        "IosSimTransport requires an iOS bundle id (e.g. native:ios:app.heron.phone).",
      );
    await execFileAsync("xcrun", ["simctl", "launch", this.udid, this.bundleId]);
  }

  async tree(): Promise<AXTreeSnapshot> {
    const { stdout } = await execFileAsync("idb", [
      "ui",
      "describe-all",
      "--udid",
      this.udid,
      "--json",
    ]);
    const raw = JSON.parse(stdout) as Array<{
      type?: string;
      AXLabel?: string;
      title?: string;
      AXValue?: string;
      frame?: { x: number; y: number; width: number; height: number };
      enabled?: boolean;
    }>;
    const children: AXNode[] = raw.map((el, i) => ({
      id: `ios-${i + 1}`,
      axRole: el.type ?? "XCUIElementTypeOther",
      label: el.AXLabel ?? el.title ?? "",
      ...(el.AXValue !== undefined ? { value: String(el.AXValue) } : {}),
      bounds: el.frame ?? { x: 0, y: 0, width: 0, height: 0 },
      enabled: el.enabled ?? true,
    }));
    return {
      target: `native:ios:${this.bundleId}`,
      windowTitle: this.bundleId,
      width: 390,
      height: 844,
      root: {
        id: "ios-root",
        axRole: "XCUIElementTypeApplication",
        title: this.bundleId,
        bounds: { x: 0, y: 0, width: 390, height: 844 },
        enabled: true,
        children,
      },
    };
  }

  async press(node: AXNode): Promise<void> {
    const cx = String(Math.round(node.bounds.x + node.bounds.width / 2));
    const cy = String(Math.round(node.bounds.y + node.bounds.height / 2));
    await execFileAsync("idb", ["ui", "tap", "--udid", this.udid, cx, cy]);
  }

  async typeText(text: string): Promise<void> {
    await execFileAsync("idb", ["ui", "text", "--udid", this.udid, text]);
  }

  async pressKey(key: string): Promise<void> {
    const code = key === "Enter" ? "40" : key === "Escape" ? "41" : "40";
    await execFileAsync("idb", ["ui", "key", "--udid", this.udid, code]);
  }

  async scroll(deltaY: number): Promise<void> {
    const y1 = deltaY > 0 ? "600" : "250";
    const y2 = deltaY > 0 ? "250" : "600";
    await execFileAsync("idb", ["ui", "swipe", "--udid", this.udid, "195", y1, "195", y2]);
  }

  async close(): Promise<void> {}
}
