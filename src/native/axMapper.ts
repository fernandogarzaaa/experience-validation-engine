import type { RawSnapshot } from "../browser/adapter.js";
import type { Point, Viewport, VisibleElement } from "../core/types.js";
import type { AXNode, AXTreeSnapshot } from "./types.js";

/** Map macOS AXRole / iOS XCUIElementType to EVE's canonical VisibleElement role. */
export function mapAxRole(axRole: string): VisibleElement["role"] {
  const r = axRole.toLowerCase();
  if (r.includes("button") || r.includes("press")) return "button";
  if (
    r.includes("textfield") ||
    r.includes("textarea") ||
    r.includes("searchfield") ||
    r.includes("securetext")
  ) {
    return "textbox";
  }
  if (r.includes("checkbox") || r.includes("switch") || r.includes("toggle")) return "checkbox";
  if (r.includes("link")) return "link";
  if (r.includes("heading") || r.includes("title")) return "heading";
  if (r.includes("menuitem")) return "menuitem";
  if (r.includes("tab") || r.includes("sidebar") || r.includes("navigation")) return "tab";
  if (r.includes("image") || r.includes("icon")) return "image";
  if (r.includes("statictext") || r.includes("text") || r.includes("label")) return "text";
  return "unknown";
}

function isInteractiveRole(role: VisibleElement["role"]): boolean {
  return (
    role === "button" ||
    role === "textbox" ||
    role === "checkbox" ||
    role === "link" ||
    role === "tab" ||
    role === "menuitem"
  );
}

/** Flatten an AXNode hierarchy into EVE VisibleElement[] (perceivable nodes only). */
export function flattenAxTree(root: AXNode): {
  elements: VisibleElement[];
  byId: Map<string, AXNode>;
} {
  const elements: VisibleElement[] = [];
  const byId = new Map<string, AXNode>();
  let nextNumId = 1;

  function visit(node: AXNode): void {
    byId.set(node.id, node);
    const role = mapAxRole(node.axRole);
    const text = (node.label || node.title || node.value || "").trim();
    const hasSize = node.bounds.width > 0 && node.bounds.height > 0;

    if (hasSize && (text.length > 0 || isInteractiveRole(role))) {
      const interactive = isInteractiveRole(role) && node.enabled;
      elements.push({
        id: nextNumId++,
        role,
        text: text || node.axRole,
        textSource: "accessibility",
        box: {
          x: node.bounds.x,
          y: node.bounds.y,
          width: node.bounds.width,
          height: node.bounds.height,
        },
        interactive,
        disabled: !node.enabled,
        editable: role === "textbox" && node.enabled,
        focused: Boolean(node.focused),
        clippedByViewport: false,
        ...(role === "textbox" && node.value !== undefined ? { value: node.value } : {}),
      });
    }

    if (node.children) {
      for (const child of node.children) {
        visit(child);
      }
    }
  }

  visit(root);
  return { elements, byId };
}

/** Convert an AXTreeSnapshot into an EVE RawSnapshot. */
export function axSnapshotToRaw(
  snap: AXTreeSnapshot,
  viewport: Viewport,
  scrollY: number,
): RawSnapshot {
  const { elements } = flattenAxTree(snap.root);
  const maxBottom = elements.reduce((m, el) => Math.max(m, el.box.y + el.box.height), snap.height);
  return {
    url: snap.target,
    title: snap.windowTitle,
    viewport: { width: snap.width || viewport.width, height: snap.height || viewport.height },
    scrollY,
    scrollHeight: Math.max(snap.height || viewport.height, maxBottom),
    elements,
    dialogs: [],
    loadingIndicator: Boolean(snap.loading),
  };
}

/** Deepest AXNode whose bounding box contains point (prefers interactive leaves). */
export function hitTestAxNode(root: AXNode, point: Point): AXNode | null {
  let hit: AXNode | null = null;
  function visit(node: AXNode): void {
    const b = node.bounds;
    const inside =
      point.x >= b.x && point.x <= b.x + b.width && point.y >= b.y && point.y <= b.y + b.height;
    if (inside) {
      hit = node;
      if (node.children) {
        for (const child of node.children) visit(child);
      }
    }
  }
  visit(root);
  return hit;
}
