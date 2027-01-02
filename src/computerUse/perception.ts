/**
 * Event-driven AX perception and live in-memory UI model.
 *
 * Instead of polling full screenshots on every turn, LiveUIModel subscribes to
 * AXObserver events (focus, value, window, element created/destroyed) and
 * maintains a diff-updated in-memory tree with stable element refs and
 * generation counters for stale-ref detection.
 */

import { mapAxRole } from "../native/axMapper.js";
import type { AXNode, AXTreeSnapshot } from "../native/types.js";
import { ComputerUseError } from "./errors.js";
import {
  classifyAction,
  extractAppName,
  isAdminOrSecuritySurface,
  makePerceptionTaint,
  redactSecrets,
} from "./safety.js";
import type {
  AXEvent,
  AXSnapshotDiff,
  CompactAXElement,
  CompactAXSnapshot,
  FindMatch,
  FindQuery,
} from "./types.js";

function flattenAxNodes(root: AXNode): AXNode[] {
  const out: AXNode[] = [];
  const visit = (node: AXNode): void => {
    if (node.axRole !== "AXWindow" && node.axRole !== "AXGroup") {
      out.push(node);
    }
    if (node.children) {
      for (const child of node.children) visit(child);
    }
  };
  visit(root);
  return out;
}

/** Simple normalized trigram/substring fuzzy similarity in [0, 1]. */
export function fuzzyScore(haystack: string, needle: string): number {
  const h = haystack.toLowerCase().trim();
  const n = needle.toLowerCase().trim();
  if (!n) return 1;
  if (!h) return 0;
  if (h === n) return 1;
  if (h.includes(n)) return 0.85 + 0.1 * (n.length / Math.max(1, h.length));
  const nWords = n.split(/\s+/).filter(Boolean);
  if (nWords.length > 1) {
    const matched = nWords.filter((w) => h.includes(w)).length;
    if (matched > 0) return 0.5 + 0.35 * (matched / nWords.length);
  }
  // Character bigram overlap
  const bigrams = (s: string): Set<string> => {
    const set = new Set<string>();
    for (let i = 0; i < s.length - 1; i++) set.add(s.slice(i, i + 2));
    return set;
  };
  const a = bigrams(h);
  const b = bigrams(n);
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const bg of b) {
    if (a.has(bg)) inter++;
  }
  return (2 * inter) / (a.size + b.size);
}

/**
 * Live in-memory UI model backed by AX snapshots + AXObserver event diffs.
 */
export class LiveUIModel {
  private generation = 0;
  private dirty = true;
  private lastSnapshot: CompactAXSnapshot | null = null;
  private readonly rawByRef = new Map<string, AXNode>();
  private readonly compactByRef = new Map<string, CompactAXElement>();
  private readonly idToStableIndex = new Map<string, number>();
  private nextStableIndex = 1;
  private readonly eventLog: AXEvent[] = [];

  get currentGeneration(): number {
    return this.generation;
  }

  get isDirty(): boolean {
    return this.dirty;
  }

  get currentSnapshot(): CompactAXSnapshot | null {
    return this.lastSnapshot;
  }

  get recentEvents(): readonly AXEvent[] {
    return this.eventLog;
  }

  /** Apply an incoming AXObserver event to mark or incrementally patch the model. */
  applyEvent(event: AXEvent): void {
    this.eventLog.push(event);
    if (this.eventLog.length > 200) this.eventLog.shift();
    this.dirty = true;
  }

  /** Ingest a fresh AXTreeSnapshot and produce a CompactAXSnapshot with optional diff. */
  ingest(
    tree: AXTreeSnapshot,
    options?: { readonly includeDiff?: boolean; readonly screenshotBase64?: string },
  ): CompactAXSnapshot {
    const prev = this.lastSnapshot;
    const prevById = new Map<string, CompactAXElement>();
    if (prev) {
      for (const el of prev.elements) prevById.set(el.id, el);
    }

    this.generation += 1;
    const gen = this.generation;
    const app = extractAppName(tree.target);
    const flat = flattenAxNodes(tree.root);

    this.rawByRef.clear();
    this.compactByRef.clear();

    const elements: CompactAXElement[] = flat.map((node) => {
      let stableNum = this.idToStableIndex.get(node.id);
      if (stableNum === undefined) {
        stableNum = this.nextStableIndex++;
        this.idToStableIndex.set(node.id, stableNum);
      }
      const ref = `e${stableNum}@g${gen}`;
      const label = redactSecrets(node.label ?? node.title ?? node.id);
      const value = node.value !== undefined ? redactSecrets(node.value) : undefined;
      const role = mapAxRole(node.axRole);
      const isAdminOrSecurity = isAdminOrSecuritySurface({
        app,
        windowTitle: tree.windowTitle,
        elementLabel: label,
        axRole: node.axRole,
      });

      const base: CompactAXElement = {
        ref,
        id: node.id,
        role,
        axRole: node.axRole,
        label,
        ...(value !== undefined ? { value } : {}),
        enabled: node.enabled,
        focused: Boolean(node.focused),
        bounds: node.bounds,
        actions: node.actions ?? [],
        safetyHint: "reversible",
        isAdminOrSecurity,
      };
      const safetyHint = classifyAction({ kind: "click", ref }, base);
      const el: CompactAXElement = { ...base, safetyHint };

      this.rawByRef.set(ref, node);
      this.compactByRef.set(ref, el);
      return el;
    });

    let diff: AXSnapshotDiff | undefined;
    if (options?.includeDiff && prev) {
      const added: CompactAXElement[] = [];
      const changed: {
        ref: string;
        id: string;
        label: string;
        field: "value" | "focused" | "enabled" | "label" | "bounds";
        before: string;
        after: string;
      }[] = [];
      const seenIds = new Set<string>();
      let unchangedCount = 0;

      for (const el of elements) {
        seenIds.add(el.id);
        const old = prevById.get(el.id);
        if (!old) {
          added.push(el);
          continue;
        }
        let elChanged = false;
        if ((old.value ?? "") !== (el.value ?? "")) {
          changed.push({
            ref: el.ref,
            id: el.id,
            label: el.label,
            field: "value",
            before: old.value ?? "",
            after: el.value ?? "",
          });
          elChanged = true;
        }
        if (old.focused !== el.focused) {
          changed.push({
            ref: el.ref,
            id: el.id,
            label: el.label,
            field: "focused",
            before: String(old.focused),
            after: String(el.focused),
          });
          elChanged = true;
        }
        if (old.enabled !== el.enabled) {
          changed.push({
            ref: el.ref,
            id: el.id,
            label: el.label,
            field: "enabled",
            before: String(old.enabled),
            after: String(el.enabled),
          });
          elChanged = true;
        }
        if (old.label !== el.label) {
          changed.push({
            ref: el.ref,
            id: el.id,
            label: el.label,
            field: "label",
            before: old.label,
            after: el.label,
          });
          elChanged = true;
        }
        if (!elChanged) unchangedCount++;
      }

      const removed: string[] = [];
      for (const old of prev.elements) {
        if (!seenIds.has(old.id)) removed.push(old.id);
      }

      diff = {
        fromGeneration: prev.generation,
        toGeneration: gen,
        windowChanged: prev.windowTitle !== tree.windowTitle,
        added,
        removed,
        changed,
        unchangedCount,
      };
    }

    const lines = [
      `[UNTRUSTED_AX_SNAPSHOT g=${gen} app=${app} window="${redactSecrets(tree.windowTitle)}"]`,
      ...elements.map((el) => {
        const flags = [
          el.focused ? "focused" : "",
          !el.enabled ? "disabled" : "",
          el.isAdminOrSecurity ? "ADMIN_HUMAN_ONLY" : "",
          el.safetyHint === "external" || el.safetyHint === "destructive"
            ? el.safetyHint.toUpperCase()
            : "",
        ]
          .filter(Boolean)
          .join(",");
        const val = el.value !== undefined && el.value.length > 0 ? ` val="${el.value}"` : "";
        return `${el.ref} [${el.role}] "${el.label}"${val}${flags ? ` (${flags})` : ""}`;
      }),
    ];
    const compactText = lines.join("\n");
    const estimatedTokens = Math.max(1, Math.ceil(compactText.length / 4));

    const snapshot: CompactAXSnapshot = {
      generation: gen,
      timestampMs: Date.now(),
      target: tree.target,
      app,
      windowTitle: redactSecrets(tree.windowTitle),
      viewport: { width: tree.width, height: tree.height },
      elements,
      ...(diff !== undefined ? { diff } : {}),
      compactText,
      estimatedTokens,
      ...(options?.screenshotBase64 !== undefined
        ? { screenshotBase64: options.screenshotBase64 }
        : {}),
      taint: makePerceptionTaint("ax_perception"),
    };

    this.lastSnapshot = snapshot;
    this.dirty = false;
    return snapshot;
  }

  /**
   * Resolve an element ref, throwing STALE_REF if it belongs to an older generation
   * or ELEMENT_NOT_FOUND if it doesn't exist.
   */
  resolveRef(ref: string): { readonly raw: AXNode; readonly compact: CompactAXElement } {
    const raw = this.rawByRef.get(ref);
    const compact = this.compactByRef.get(ref);
    if (raw && compact) return { raw, compact };

    // Detect stale generation ref (e.g. "e3@g1" when current generation is 2)
    const genMatch = /@g(\d+)$/.exec(ref);
    if (genMatch) {
      const refGen = Number(genMatch[1]);
      if (refGen < this.generation) {
        throw new ComputerUseError({
          code: "STALE_REF",
          message: `Element ref "${ref}" is stale (current generation is g${this.generation}).`,
          retryable: true,
          ref,
          hint: "Re-observe the window to obtain fresh element refs.",
        });
      }
    }

    // Also allow matching by bare stable prefix "e3" or raw id on current snapshot
    if (this.lastSnapshot) {
      for (const el of this.lastSnapshot.elements) {
        if (el.id === ref || el.ref.startsWith(`${ref}@`)) {
          const r = this.rawByRef.get(el.ref);
          if (r) return { raw: r, compact: el };
        }
      }
    }

    throw new ComputerUseError({
      code: "ELEMENT_NOT_FOUND",
      message: `No element matches ref "${ref}" in generation g${this.generation}.`,
      retryable: true,
      ref,
      hint: "Call observe() or find() to locate a valid element ref.",
    });
  }

  /** Find element closest to (x, y) coordinates as a coordinate fallback. */
  resolveCoordinates(
    x: number,
    y: number,
  ): { readonly raw: AXNode; readonly compact: CompactAXElement } | null {
    if (!this.lastSnapshot) return null;
    for (const el of this.lastSnapshot.elements) {
      const b = el.bounds;
      if (x >= b.x && x <= b.x + b.width && y >= b.y && y <= b.y + b.height) {
        const raw = this.rawByRef.get(el.ref);
        if (raw) return { raw, compact: el };
      }
    }
    return null;
  }

  /** Find elements by role, label, or text with fuzzy matching. */
  find(query: FindQuery): FindMatch[] {
    if (!this.lastSnapshot) return [];
    const fuzzy = query.fuzzy ?? true;
    const matches: FindMatch[] = [];

    for (const el of this.lastSnapshot.elements) {
      if (query.enabledOnly && !el.enabled) continue;
      if (query.role) {
        const want = query.role.toLowerCase();
        if (el.role.toLowerCase() !== want && el.axRole.toLowerCase() !== want) {
          continue;
        }
      }

      let score = 1;
      if (query.label) {
        score = fuzzy
          ? fuzzyScore(el.label, query.label)
          : el.label.toLowerCase().includes(query.label.toLowerCase())
            ? 1
            : 0;
        if (score < 0.45) continue;
      }
      if (query.text) {
        const combined = `${el.label} ${el.value ?? ""}`;
        const textScore = fuzzy
          ? fuzzyScore(combined, query.text)
          : combined.toLowerCase().includes(query.text.toLowerCase())
            ? 1
            : 0;
        if (textScore < 0.45) continue;
        score = Math.min(score, textScore);
      }

      matches.push({ element: el, score: Number(score.toFixed(3)) });
    }

    matches.sort((a, b) => b.score - a.score);
    return matches;
  }
}
