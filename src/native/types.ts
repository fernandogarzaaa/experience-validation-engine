/**
 * Unified Accessibility Tree model for native macOS (AXUIElement) and iOS
 * (XCUIElement / simctl) surfaces, plus offline deterministic fixtures.
 */

export interface AXBounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface AXNode {
  readonly id: string;
  /** Platform accessibility role (e.g. AXButton, AXTextField, XCUIElementTypeButton). */
  readonly axRole: string;
  readonly title?: string;
  readonly label?: string;
  readonly value?: string;
  readonly bounds: AXBounds;
  readonly enabled: boolean;
  readonly focused?: boolean;
  readonly actions?: readonly string[];
  readonly children?: readonly AXNode[];
}

export interface AXTreeSnapshot {
  readonly target: string;
  readonly windowTitle: string;
  readonly width: number;
  readonly height: number;
  readonly root: AXNode;
  readonly loading?: boolean;
}

export type NativePlatform = "macos-ax" | "ios-sim" | "fixture";

/** Low-level native transport seam (macOS AXUIElement, iOS Simulator, or offline fixture). */
export interface NativeTransport {
  readonly platform: NativePlatform;
  open(target: string): Promise<void>;
  tree(): Promise<AXTreeSnapshot>;
  press(node: AXNode): Promise<void>;
  typeText(text: string): Promise<void>;
  pressKey(key: string): Promise<void>;
  scroll(deltaY: number): Promise<void>;
  close(): Promise<void>;
  /** Optional AXObserver event stream (focus, value, window, element changes). */
  subscribe?(listener: (event: import("../computerUse/types.js").AXEvent) => void): () => void;
  /** Optional base64 PNG screenshot capture (used only when host explicitly enables vision fallback). */
  screenshot?(): Promise<string>;
}

export interface NativeFixtureElement {
  readonly id: string;
  readonly axRole: string;
  readonly label: string;
  readonly value?: string;
  readonly goto?: string;
  readonly editable?: boolean;
  readonly enabled?: boolean;
  readonly focused?: boolean;
  readonly width?: number;
  readonly height?: number;
}

export interface NativeFixtureScreen {
  readonly id: string;
  readonly windowTitle: string;
  readonly elements: readonly NativeFixtureElement[];
}

export interface NativeFixtureApp {
  readonly name: string;
  readonly start: string;
  readonly screens: readonly NativeFixtureScreen[];
}
