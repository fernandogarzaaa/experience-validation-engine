export type { AdapterOptions, BrowserAdapter, DeviceMetrics, RawSnapshot } from "./adapter.js";
export type { SurfaceReport, SurfaceStatus } from "./doctor.js";
export { diagnoseSurfaces, isOptionalTransport, renderDoctor } from "./doctor.js";
export { DriverLoadError, DriverMissingError } from "./driverLoader.js";
export type { Gesture, MisclickPolicy, SwipePlan, SwipeSegment, TypingPlan } from "./humanizer.js";
export {
  CLICK_MISCLICK_POLICY,
  hesitationMs,
  planClick,
  planSoftKeyType,
  planSwipe,
  planTap,
  planTyping,
  TAP_MISCLICK_POLICY,
} from "./humanizer.js";
export { DEVICE_PRESETS, type DeviceName, MobileAdapter } from "./mobile.js";
export type { MockAppSpec, MockElementSpec, MockScreenSpec } from "./mock.js";
export { DEMO_APP, MockAdapter } from "./mock.js";
export type { NativeDialogHandling, PendingNativeDialog } from "./nativeDialog.js";
export {
  mergeNativeDialogs,
  recordNativeDialog,
  resolveNativeDialogHandling,
} from "./nativeDialog.js";
export { PERCEPTION_SCRIPT } from "./perceptionScript.js";
export { PlaywrightAdapter } from "./playwright.js";
export { PuppeteerAdapter } from "./puppeteer.js";
export type { RuneAdapterOptions } from "./rune.js";
export { RuneAdapter } from "./rune.js";
export { SeleniumAdapter } from "./selenium.js";

import { NativeAccessibilityAdapter } from "../native/adapter.js";
import type { AdapterOptions, BrowserAdapter } from "./adapter.js";
import { MobileAdapter } from "./mobile.js";
import { MockAdapter } from "./mock.js";
import { PlaywrightAdapter } from "./playwright.js";
import { PuppeteerAdapter } from "./puppeteer.js";
import { RuneAdapter } from "./rune.js";
import { SeleniumAdapter } from "./selenium.js";

export type AdapterName =
  "playwright" | "puppeteer" | "selenium" | "mobile" | "mock" | "rune" | "native";

/** Factory used by the CLI and config loader. */
export function createAdapter(name: AdapterName, options: AdapterOptions = {}): BrowserAdapter {
  switch (name) {
    case "playwright":
      return new PlaywrightAdapter(options);
    case "puppeteer":
      return new PuppeteerAdapter(options);
    case "selenium":
      return new SeleniumAdapter(options);
    case "mobile":
      return new MobileAdapter(options);
    case "mock":
      return new MockAdapter();
    case "rune":
      return new RuneAdapter(options);
    case "native":
      return new NativeAccessibilityAdapter();
    default: {
      const exhaustive: never = name;
      throw new Error(`Unknown adapter "${String(exhaustive)}"`);
    }
  }
}
