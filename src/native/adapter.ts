import type { BrowserAdapter, RawSnapshot } from "../browser/adapter.js";
import type { Point, Viewport } from "../core/types.js";
import { ADAPTER_VERSION } from "../core/versions.js";
import { VISUAL_SURFACE } from "../surface/capabilities.js";
import { axSnapshotToRaw, hitTestAxNode } from "./axMapper.js";
import {
  FixtureNativeTransport,
  HERON_COMPANION_FIXTURE,
  IosSimTransport,
  MacOsAxTransport,
} from "./transports.js";
import type { AXTreeSnapshot, NativeFixtureApp, NativeTransport } from "./types.js";

export interface NativeAdapterOptions {
  /** Override the transport (tests or custom platform drivers). */
  readonly transport?: NativeTransport;
  /** Custom offline fixture when using the fixture transport. */
  readonly fixture?: NativeFixtureApp;
}

/**
 * NativeAccessibilityAdapter — drives native macOS (AXUIElement) and iOS
 * (simctl / XCUITest) apps through EVE's standard BrowserAdapter contract,
 * plus an offline SwiftUI fixture for deterministic Linux testing.
 *
 * URL schemes:
 * - `native:fixture:heron` (offline SwiftUI fixture — works everywhere)
 * - `native:macos:<AppName>` (macOS Accessibility API)
 * - `native:ios:<BundleId>` (iOS Simulator accessibility hierarchy)
 */
export class NativeAccessibilityAdapter implements BrowserAdapter {
  readonly name = "native";
  readonly version = ADAPTER_VERSION;
  readonly capabilities = VISUAL_SURFACE;

  private transport: NativeTransport;
  private viewport: Viewport = { width: 960, height: 680 };
  private scrollY = 0;
  private lastTree: AXTreeSnapshot | null = null;
  private readonly customTransport: NativeTransport | undefined;
  private readonly fixture: NativeFixtureApp;

  constructor(options: NativeAdapterOptions = {}) {
    this.customTransport = options.transport;
    this.fixture = options.fixture ?? HERON_COMPANION_FIXTURE;
    this.transport = options.transport ?? new FixtureNativeTransport(this.fixture);
  }

  private resolveTransport(url: string): NativeTransport {
    if (this.customTransport) return this.customTransport;
    if (url.startsWith("native:macos:") || url.startsWith("macos-ax://")) {
      return new MacOsAxTransport();
    }
    if (url.startsWith("native:ios:") || url.startsWith("ios-sim://")) {
      return new IosSimTransport();
    }
    return new FixtureNativeTransport(this.fixture);
  }

  async open(url: string, viewport: Viewport): Promise<void> {
    this.viewport = viewport;
    this.scrollY = 0;
    this.transport = this.resolveTransport(url);
    await this.transport.open(url);
    this.lastTree = await this.transport.tree();
  }

  async snapshot(): Promise<RawSnapshot> {
    this.lastTree = await this.transport.tree();
    return axSnapshotToRaw(this.lastTree, this.viewport, this.scrollY);
  }

  async screenshot(): Promise<Buffer | null> {
    return null;
  }

  async moveMouse(_point: Point): Promise<void> {}

  async clickAt(point: Point): Promise<void> {
    const tree = this.lastTree ?? (await this.transport.tree());
    const node = hitTestAxNode(tree.root, point);
    if (node) {
      await this.transport.press(node);
      this.lastTree = await this.transport.tree();
    }
  }

  async doubleClickAt(point: Point): Promise<void> {
    await this.clickAt(point);
  }

  async typeText(text: string, _perCharIntervalMs: number): Promise<void> {
    await this.transport.typeText(text);
    this.lastTree = await this.transport.tree();
  }

  async pressKey(key: string): Promise<void> {
    await this.transport.pressKey(key);
    this.lastTree = await this.transport.tree();
  }

  async scrollBy(deltaY: number): Promise<void> {
    this.scrollY = Math.max(0, this.scrollY + deltaY);
    await this.transport.scroll(deltaY);
  }

  async goBack(): Promise<void> {
    await this.pressKey("Escape");
  }

  async navigate(url: string): Promise<void> {
    await this.open(url, this.viewport);
  }

  async close(): Promise<void> {
    await this.transport.close();
  }
}
