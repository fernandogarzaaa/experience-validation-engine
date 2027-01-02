export { NativeAccessibilityAdapter, type NativeAdapterOptions } from "./adapter.js";
export { axSnapshotToRaw, flattenAxTree, hitTestAxNode, mapAxRole } from "./axMapper.js";
export {
  FixtureNativeTransport,
  HERON_COMPANION_FIXTURE,
  IosSimTransport,
  MacOsAxTransport,
} from "./transports.js";
export type {
  AXBounds,
  AXNode,
  AXTreeSnapshot,
  NativeFixtureApp,
  NativeFixtureElement,
  NativeFixtureScreen,
  NativePlatform,
  NativeTransport,
} from "./types.js";
