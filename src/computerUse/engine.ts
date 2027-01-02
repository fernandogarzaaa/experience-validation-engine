/**
 * EVE Computer-Use Engine:
 * - Event-driven AX perception (AXObserver + diff-maintained LiveUIModel)
 * - Decoupled System-1 fast executor (zero-model scripted steps, batching, learned macros,
 *   optimistic verify-after) + System-2 pluggable planner
 * - Mid-task interruption & steering
 * - Rolling history window + on-demand recall
 * - Checkpoints & resume + full replayable trace
 * - Built-in safety (classification, human-only admin prompts, preActionHook, allowlist,
 *   dry-run, secret redaction, untrusted tainting)
 */

import { randomUUID } from "node:crypto";
import type { NativeTransport } from "../native/types.js";
import { ComputerUseError } from "./errors.js";
import { LiveUIModel } from "./perception.js";
import {
  assertAppAllowed,
  assertNotAdminOrSecurity,
  checkPreActionApproval,
  classifyAction,
  extractAppName,
  makePerceptionTaint,
  redactSecrets,
  sanitizeActionForTrace,
} from "./safety.js";
import { PersistentTerminalSession } from "./terminal.js";
import type {
  ActionResult,
  ActionSpec,
  ActionTrace,
  CompactAXSnapshot,
  ComputerUseConfig,
  FindMatch,
  FindQuery,
  LearnedMacro,
  PlanStep,
  TaskCheckpoint,
  TaskPlanner,
  TaskRunOptions,
  TaskRunResult,
  TraceEntry,
  VerifyAssertion,
  VerifyResult,
  WaitCondition,
} from "./types.js";

/** Mid-task steering controller for interrupting or redirecting a running task. */
export class SteeringController {
  private readonly ac = new AbortController();
  private pendingSteering: string | null = null;
  private paused = false;

  get signal(): AbortSignal {
    return this.ac.signal;
  }

  get isAborted(): boolean {
    return this.ac.signal.aborted;
  }

  get isPaused(): boolean {
    return this.paused;
  }

  abort(reason = "Interrupted by operator"): void {
    this.ac.abort(reason);
  }

  pause(): void {
    this.paused = true;
  }

  resume(): void {
    this.paused = false;
  }

  steer(instruction: string): void {
    this.pendingSteering = instruction;
  }

  consumeSteering(): string | null {
    const s = this.pendingSteering;
    this.pendingSteering = null;
    return s;
  }
}

/** Deterministic no-model planner for scripted / rule-based execution & offline tests. */
export class DeterministicPlanner implements TaskPlanner {
  readonly name = "deterministic-no-model";

  constructor(private readonly steps: readonly PlanStep[] = []) {}

  async plan(): Promise<readonly PlanStep[]> {
    return this.steps;
  }
}

function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Number((sorted[idx] ?? 0).toFixed(3));
}

export class ComputerUseEngine {
  readonly model = new LiveUIModel();
  readonly terminalSession: PersistentTerminalSession;
  private readonly config: Required<
    Pick<
      ComputerUseConfig,
      "allowScreenshot" | "dryRun" | "terminal" | "maxRetries" | "timeoutMs" | "historyWindowSize"
    >
  > &
    ComputerUseConfig;
  private target = "";
  private unsubscribeObserver: (() => void) | null = null;
  private traceEntries: TraceEntry[] = [];
  private traceId = randomUUID();
  private traceStartedAtMs = Date.now();
  private readonly macros = new Map<string, LearnedMacro>();
  private lastObserveTimestampMs = 0;

  constructor(
    private readonly transport: NativeTransport,
    config: ComputerUseConfig = {},
  ) {
    this.config = {
      ...config,
      allowScreenshot: config.allowScreenshot ?? false,
      dryRun: config.dryRun ?? false,
      terminal: config.terminal ?? "guarded",
      maxRetries: config.maxRetries ?? 2,
      timeoutMs: config.timeoutMs ?? 10_000,
      historyWindowSize: config.historyWindowSize ?? 12,
    };
    this.terminalSession = new PersistentTerminalSession({
      mode: this.config.terminal,
      dryRun: this.config.dryRun,
      ...(config.terminalAllowlist !== undefined ? { allowlist: config.terminalAllowlist } : {}),
      ...(config.preActionHook !== undefined ? { preActionHook: config.preActionHook } : {}),
      ...(config.requireApprovalFor !== undefined
        ? { requireApprovalFor: config.requireApprovalFor }
        : {}),
    });
  }

  /** Open a target surface and subscribe to AXObserver events if the transport supports them. */
  async open(target: string): Promise<CompactAXSnapshot> {
    assertAppAllowed(target, this.config.allowedApps);
    this.target = target;
    await this.transport.open(target);

    if (this.unsubscribeObserver) {
      this.unsubscribeObserver();
      this.unsubscribeObserver = null;
    }
    if (typeof this.transport.subscribe === "function") {
      this.unsubscribeObserver = this.transport.subscribe((event) => {
        this.model.applyEvent(event);
      });
    }

    this.traceId = randomUUID();
    this.traceStartedAtMs = Date.now();
    this.traceEntries = [];
    return this.observe({ forceRefresh: true });
  }

  /** Close transport, observer subscription, and terminal session. */
  async close(): Promise<void> {
    if (this.unsubscribeObserver) {
      this.unsubscribeObserver();
      this.unsubscribeObserver = null;
    }
    this.terminalSession.close();
    await this.transport.close();
  }

  /**
   * Observe the current AX state.
   * Uses the event-driven LiveUIModel when clean (zero extra transport poll) unless
   * forceRefresh is set or AXObserver flagged a change.
   */
  async observe(options?: {
    readonly diff?: boolean;
    readonly includeScreenshot?: boolean;
    readonly forceRefresh?: boolean;
  }): Promise<CompactAXSnapshot> {
    if (options?.includeScreenshot && !this.config.allowScreenshot) {
      throw new ComputerUseError({
        code: "SCREENSHOT_DISABLED",
        message:
          "Screenshot perception is disabled by host policy (AX-only mode). Enable allowScreenshot only with explicit owner approval.",
        retryable: false,
        hint: "Use AX-first observe() without includeScreenshot.",
      });
    }

    if (
      !options?.forceRefresh &&
      !options?.includeScreenshot &&
      !this.model.isDirty &&
      this.model.currentSnapshot
    ) {
      this.lastObserveTimestampMs = performance.now();
      return this.model.currentSnapshot;
    }

    const tree = await this.transport.tree();
    const screenshotBase64 = options?.includeScreenshot
      ? await this.captureOptionalScreenshot()
      : undefined;
    const snap = this.model.ingest(tree, {
      includeDiff: options?.diff ?? true,
      ...(screenshotBase64 !== undefined ? { screenshotBase64 } : {}),
    });
    this.lastObserveTimestampMs = performance.now();
    return snap;
  }

  private async captureOptionalScreenshot(): Promise<string | undefined> {
    if (typeof this.transport.screenshot === "function") {
      return this.transport.screenshot();
    }
    // Minimal 1x1 transparent PNG placeholder for offline fixture vision-fallback benchmarks
    return "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";
  }

  /** Find elements in the current LiveUIModel by role, label, or text (fuzzy by default). */
  find(query: FindQuery): FindMatch[] {
    return this.model.find(query);
  }

  /** Verify an assertion against the current LiveUIModel (refreshing if dirty). */
  async verify(assertion: VerifyAssertion): Promise<VerifyResult> {
    const snap = await this.observe({ diff: false });
    const res = this.evaluateAssertion(assertion, snap);
    this.traceEntries.push({
      stepIndex: this.traceEntries.length,
      timestampMs: Date.now(),
      system: "verify",
      action: { kind: "verify", assertion },
      safetyClass: "read",
      approved: true,
      dryRun: this.config.dryRun,
      ok: res.passed,
      latencyMs: 0,
      windowBefore: snap.windowTitle,
      windowAfter: snap.windowTitle,
      outputRedacted: res.message,
    });
    return res;
  }

  private evaluateAssertion(assertion: VerifyAssertion, snap: CompactAXSnapshot): VerifyResult {
    switch (assertion.kind) {
      case "exists": {
        const matches = this.model.find(assertion.query);
        const top = matches[0];
        return {
          passed: Boolean(top),
          assertion,
          message: top
            ? `Found matching element ${top.element.ref} ("${top.element.label}").`
            : `No element matched query ${JSON.stringify(assertion.query)}.`,
          ...(top ? { matchedRef: top.element.ref } : {}),
          observedGeneration: snap.generation,
        };
      }
      case "not_exists": {
        const matches = this.model.find(assertion.query);
        return {
          passed: matches.length === 0,
          assertion,
          message:
            matches.length === 0
              ? "Confirmed element does not exist."
              : `Element still exists: ${matches[0]?.element.ref}.`,
          observedGeneration: snap.generation,
        };
      }
      case "text_contains": {
        const needle = assertion.text.toLowerCase();
        const hit =
          snap.windowTitle.toLowerCase().includes(needle) ||
          snap.elements.some(
            (e) =>
              e.label.toLowerCase().includes(needle) ||
              (e.value?.toLowerCase().includes(needle) ?? false),
          );
        return {
          passed: hit,
          assertion,
          message: hit
            ? `Found text "${assertion.text}" in AX tree.`
            : `Text "${assertion.text}" not present in AX tree.`,
          observedGeneration: snap.generation,
        };
      }
      case "window_title": {
        const hit = snap.windowTitle.toLowerCase().includes(assertion.includes.toLowerCase());
        return {
          passed: hit,
          assertion,
          message: hit
            ? `Window title "${snap.windowTitle}" includes "${assertion.includes}".`
            : `Window title "${snap.windowTitle}" does not include "${assertion.includes}".`,
          observedGeneration: snap.generation,
        };
      }
      case "value_equals": {
        const el = this.findByRefOrLabel(assertion.refOrLabel, snap);
        const actual = el?.value ?? "";
        const passed = el !== undefined && actual === assertion.value;
        return {
          passed,
          assertion,
          message: passed
            ? `Element "${el.label}" has expected value "${redactSecrets(actual)}".`
            : `Expected value "${redactSecrets(assertion.value)}", got "${redactSecrets(actual)}".`,
          ...(el ? { matchedRef: el.ref } : {}),
          observedGeneration: snap.generation,
        };
      }
      case "focused": {
        const el = this.findByRefOrLabel(assertion.refOrLabel, snap);
        const passed = Boolean(el?.focused);
        return {
          passed,
          assertion,
          message: passed
            ? `Element "${el?.label}" is focused.`
            : `Element "${assertion.refOrLabel}" is not focused.`,
          ...(el ? { matchedRef: el.ref } : {}),
          observedGeneration: snap.generation,
        };
      }
      case "enabled": {
        const el = this.findByRefOrLabel(assertion.refOrLabel, snap);
        const passed = el !== undefined && el.enabled === assertion.expected;
        return {
          passed,
          assertion,
          message: passed
            ? `Element "${el.label}" enabled=${el.enabled}.`
            : `Element "${assertion.refOrLabel}" enabled=${el?.enabled ?? "missing"}, expected ${assertion.expected}.`,
          ...(el ? { matchedRef: el.ref } : {}),
          observedGeneration: snap.generation,
        };
      }
    }
  }

  private findByRefOrLabel(refOrLabel: string, snap: CompactAXSnapshot) {
    const direct = snap.elements.find((e) => e.ref === refOrLabel || e.id === refOrLabel);
    if (direct) return direct;
    return this.model.find({ label: refOrLabel, fuzzy: true })[0]?.element;
  }

  /** Wait until an AX condition becomes true or timeout expires. */
  async waitFor(
    condition: WaitCondition,
    options?: { readonly timeoutMs?: number; readonly pollIntervalMs?: number },
  ): Promise<CompactAXSnapshot> {
    const timeoutMs = options?.timeoutMs ?? this.config.timeoutMs;
    const pollIntervalMs = options?.pollIntervalMs ?? 25;
    const deadline = performance.now() + timeoutMs;

    const toAssertion = (): VerifyAssertion => {
      switch (condition.kind) {
        case "element_exists":
          return { kind: "exists", query: condition.query };
        case "element_gone":
          return { kind: "not_exists", query: condition.query };
        case "text_contains":
          return { kind: "text_contains", text: condition.text };
        case "window_title":
          return { kind: "window_title", includes: condition.includes };
        case "value_equals":
          return { kind: "value_equals", refOrLabel: condition.refOrLabel, value: condition.value };
      }
    };

    const assertion = toAssertion();
    while (performance.now() <= deadline) {
      const snap = await this.observe({ diff: false, forceRefresh: true });
      if (this.evaluateAssertion(assertion, snap).passed) {
        return snap;
      }
      await new Promise((r) => setTimeout(r, pollIntervalMs));
    }

    throw new ComputerUseError({
      code: "TIMEOUT",
      message: `Condition ${JSON.stringify(condition)} not satisfied within ${timeoutMs}ms.`,
      retryable: true,
      hint: "Inspect the current AX snapshot with observe() to see the actual state.",
    });
  }

  /**
   * Execute an action (click, type, key, scroll, select, drag, terminal, or batch)
   * with built-in safety checks, stale-ref retry with re-observe, and optional
   * optimistic verify-after.
   */
  async act(
    action: ActionSpec,
    options?: {
      readonly dryRun?: boolean;
      readonly optimistic?: boolean;
      readonly verifyAfter?: VerifyAssertion;
      readonly system?: "system1" | "system2" | "terminal";
    },
  ): Promise<ActionResult> {
    const dryRun = options?.dryRun ?? this.config.dryRun;
    const started = performance.now();
    const observeToActMs =
      this.lastObserveTimestampMs > 0
        ? Math.max(0, Number((started - this.lastObserveTimestampMs).toFixed(3)))
        : 0;

    // Handle action batching at System-1 speed
    if (action.kind === "batch") {
      let lastResult: ActionResult | null = null;
      for (const step of action.steps) {
        lastResult = await this.act(step, {
          dryRun,
          optimistic: options?.optimistic ?? true,
          system: options?.system ?? "system1",
        });
        if (!lastResult.ok) return lastResult;
      }
      return (
        lastResult ?? {
          ok: true,
          dryRun,
          safetyClass: "read",
          latencyMs: 0,
          observeToActMs,
          retries: 0,
        }
      );
    }

    // Handle first-class terminal action
    if (action.kind === "terminal") {
      const windowBefore = this.model.currentSnapshot?.windowTitle ?? "Terminal";
      try {
        const res = await this.terminalSession.run(action.command, {
          dryRun,
          ...(action.cwd !== undefined ? { cwd: action.cwd } : {}),
          ...(action.timeoutMs !== undefined ? { timeoutMs: action.timeoutMs } : {}),
        });
        this.traceEntries.push({
          stepIndex: this.traceEntries.length,
          timestampMs: Date.now(),
          system: "terminal",
          action: sanitizeActionForTrace(action),
          safetyClass: res.safetyClass,
          approved: true,
          dryRun,
          ok: res.ok,
          latencyMs: res.latencyMs,
          observeToActMs,
          windowBefore,
          windowAfter: windowBefore,
          outputRedacted: res.outputRedacted,
        });
        return {
          ok: res.ok,
          dryRun,
          safetyClass: res.safetyClass,
          latencyMs: res.latencyMs,
          observeToActMs,
          retries: 0,
          output: res.outputRedacted,
          taint: res.taint,
        };
      } catch (err) {
        const cuErr =
          err instanceof ComputerUseError
            ? err
            : new ComputerUseError({
                code: "TRANSPORT_ERROR",
                message: err instanceof Error ? err.message : String(err),
                retryable: false,
              });
        this.traceEntries.push({
          stepIndex: this.traceEntries.length,
          timestampMs: Date.now(),
          system: "terminal",
          action: sanitizeActionForTrace(action),
          safetyClass: classifyAction(action),
          approved: cuErr.code !== "ACTION_DENIED" && cuErr.code !== "TERMINAL_BLOCKED",
          dryRun,
          ok: false,
          latencyMs: Number((performance.now() - started).toFixed(3)),
          observeToActMs,
          windowBefore,
          windowAfter: windowBefore,
          error: cuErr.toJSON(),
        });
        return {
          ok: false,
          dryRun,
          safetyClass: classifyAction(action),
          latencyMs: Number((performance.now() - started).toFixed(3)),
          observeToActMs,
          retries: 0,
          error: cuErr.toJSON(),
        };
      }
    }

    // Ensure we have a live snapshot before GUI actions
    let snap = this.model.currentSnapshot ?? (await this.observe({ forceRefresh: true }));
    const windowBefore = snap.windowTitle;
    const app = extractAppName(this.target || snap.target);

    let retries = 0;
    const maxRetries = this.config.maxRetries;

    while (true) {
      try {
        assertAppAllowed(this.target || snap.target, this.config.allowedApps);

        const resolved = this.resolveActionTarget(action);
        assertNotAdminOrSecurity({
          app,
          windowTitle: snap.windowTitle,
          ...(resolved?.compact !== undefined ? { element: resolved.compact } : {}),
        });

        const safetyClass = classifyAction(action, resolved?.compact);
        if (!dryRun) {
          await checkPreActionApproval({
            action,
            safetyClass,
            targetApp: app,
            windowTitle: snap.windowTitle,
            ...(resolved?.compact !== undefined ? { targetElement: resolved.compact } : {}),
            ...(this.config.preActionHook !== undefined
              ? { preActionHook: this.config.preActionHook }
              : {}),
            ...(this.config.requireApprovalFor !== undefined
              ? { requireApprovalFor: this.config.requireApprovalFor }
              : {}),
          });
        }

        if (!dryRun) {
          await this.dispatchToTransport(action, resolved?.raw);
        }

        // Optimistic verify-after: observe diff & verify post-condition
        const snapAfter = await this.observe({
          diff: true,
          forceRefresh: !dryRun,
        });
        let verified: boolean | undefined;
        if (options?.verifyAfter && !dryRun) {
          const v = this.evaluateAssertion(options.verifyAfter, snapAfter);
          verified = v.passed;
          if (!v.passed) {
            throw new ComputerUseError({
              code: "VERIFICATION_FAILED",
              message: v.message,
              retryable: true,
              hint: "Post-action verification failed; re-observe and recover.",
            });
          }
        }

        const latencyMs = Number((performance.now() - started).toFixed(3));
        const diffSummary = snapAfter.diff
          ? `+${snapAfter.diff.added.length}/-${snapAfter.diff.removed.length}/~${snapAfter.diff.changed.length}`
          : undefined;

        this.traceEntries.push({
          stepIndex: this.traceEntries.length,
          timestampMs: Date.now(),
          system: options?.system ?? "system1",
          action: sanitizeActionForTrace(action),
          safetyClass,
          approved: true,
          dryRun,
          ok: true,
          latencyMs,
          observeToActMs,
          windowBefore,
          windowAfter: snapAfter.windowTitle,
          ...(diffSummary !== undefined ? { diffSummary } : {}),
        });

        return {
          ok: true,
          dryRun,
          safetyClass,
          latencyMs,
          observeToActMs,
          retries,
          ...(verified !== undefined ? { verified } : {}),
          snapshotAfter: snapAfter,
          taint: makePerceptionTaint("ax_perception"),
        };
      } catch (err) {
        const cuErr =
          err instanceof ComputerUseError
            ? err
            : new ComputerUseError({
                code: "TRANSPORT_ERROR",
                message: err instanceof Error ? err.message : String(err),
                retryable: false,
              });

        // Automatic retry with re-observe on STALE_REF or retryable failure
        if (cuErr.retryable && retries < maxRetries) {
          retries += 1;
          snap = await this.observe({ diff: true, forceRefresh: true });
          // If action used a stale generation ref like "e3@g1", strip generation to match current stable id
          if (cuErr.code === "STALE_REF" && "ref" in action && typeof action.ref === "string") {
            const baseRef = action.ref.split("@")[0] ?? action.ref;
            action = { ...action, ref: baseRef } as ActionSpec;
          }
          continue;
        }

        const latencyMs = Number((performance.now() - started).toFixed(3));
        this.traceEntries.push({
          stepIndex: this.traceEntries.length,
          timestampMs: Date.now(),
          system: options?.system ?? "system1",
          action: sanitizeActionForTrace(action),
          safetyClass: classifyAction(action),
          approved:
            cuErr.code !== "ACTION_DENIED" &&
            cuErr.code !== "ADMIN_PROMPT_BLOCKED" &&
            cuErr.code !== "APP_NOT_ALLOWED",
          dryRun,
          ok: false,
          latencyMs,
          observeToActMs,
          windowBefore,
          windowAfter: this.model.currentSnapshot?.windowTitle ?? windowBefore,
          error: cuErr.toJSON(),
        });

        return {
          ok: false,
          dryRun,
          safetyClass: classifyAction(action),
          latencyMs,
          observeToActMs,
          retries,
          error: cuErr.toJSON(),
        };
      }
    }
  }

  private resolveActionTarget(action: ActionSpec) {
    if ("ref" in action && action.ref !== undefined) {
      return this.model.resolveRef(action.ref);
    }
    if ("fromRef" in action && action.fromRef !== undefined) {
      return this.model.resolveRef(action.fromRef);
    }
    if ("x" in action && action.x !== undefined && "y" in action && action.y !== undefined) {
      return this.model.resolveCoordinates(action.x, action.y);
    }
    return null;
  }

  private async dispatchToTransport(
    action: ActionSpec,
    targetNode: import("../native/types.js").AXNode | undefined,
  ): Promise<void> {
    switch (action.kind) {
      case "click": {
        if (!targetNode) {
          throw new ComputerUseError({
            code: "ELEMENT_NOT_FOUND",
            message: "Click requires a valid element ref or coordinates hitting an element.",
            retryable: true,
          });
        }
        await this.transport.press(targetNode);
        return;
      }
      case "type": {
        if (targetNode) {
          await this.transport.press(targetNode);
        }
        await this.transport.typeText(action.text);
        return;
      }
      case "key": {
        if (targetNode) {
          await this.transport.press(targetNode);
        }
        await this.transport.pressKey(action.key);
        return;
      }
      case "scroll": {
        await this.transport.scroll(action.deltaY);
        return;
      }
      case "select": {
        if (!targetNode) {
          throw new ComputerUseError({
            code: "ELEMENT_NOT_FOUND",
            message: `Select target "${action.ref}" not found.`,
            retryable: true,
          });
        }
        await this.transport.press(targetNode);
        await this.transport.typeText(action.value);
        return;
      }
      case "drag": {
        if (targetNode) {
          await this.transport.press(targetNode);
        }
        if (action.toRef) {
          const dest = this.model.resolveRef(action.toRef);
          await this.transport.press(dest.raw);
        }
        return;
      }
      default:
        throw new ComputerUseError({
          code: "INVALID_ACTION",
          message: `Unsupported transport action kind: ${action.kind}`,
          retryable: false,
        });
    }
  }

  /**
   * Goal-driven task loop:
   * - Checks learned macros first (System-1 fast path, 0 model calls)
   * - Otherwise runs scripted steps or System-2 TaskPlanner
   * - Supports optimistic verify-after, mid-task steering/interruption, rolling history,
   *   and checkpointing.
   */
  async runTask(options: TaskRunOptions, steering?: SteeringController): Promise<TaskRunResult> {
    const started = performance.now();
    const maxSteps = options.maxSteps ?? 25;
    const historyWindowSize = options.historyWindowSize ?? this.config.historyWindowSize;
    const dryRun = options.dryRun ?? this.config.dryRun;

    const reactionLatencies: number[] = [];
    let stepsExecuted = options.resumeFrom?.completedSteps ?? 0;
    let system1Steps = 0;
    let system2Calls = 0;
    let totalTokens = 0;
    let interrupted = false;
    let lastError: import("./errors.js").ComputerUseErrorDetail | undefined;

    const initialSnap = await this.observe({ diff: false });
    totalTokens += initialSnap.estimatedTokens;

    // Determine step queue: resumed checkpoint -> learned macro -> scripted -> System-2 planner
    let queue: PlanStep[] = [];
    if (options.resumeFrom) {
      queue = options.resumeFrom.remainingSteps.map((action) => ({ action, optimistic: true }));
    } else if (options.useMacros !== false) {
      const macro = this.findMacro(options.goal, initialSnap.app);
      if (macro) {
        queue = macro.steps.map((action) => ({
          action,
          optimistic: true,
          note: `macro:${macro.name}`,
        }));
      }
    }

    if (queue.length === 0 && options.scriptedSteps && options.scriptedSteps.length > 0) {
      queue = [...options.scriptedSteps];
    } else if (queue.length === 0 && options.planner) {
      system2Calls += 1;
      const planned = await options.planner.plan({
        goal: options.goal,
        observation: initialSnap,
        recentHistory: this.getRollingHistory(historyWindowSize),
      });
      queue = [...planned];
    }

    while (queue.length > 0 && stepsExecuted < maxSteps) {
      if (options.signal?.aborted || steering?.isAborted) {
        interrupted = true;
        lastError = {
          code: "INTERRUPTED",
          message: "Task interrupted mid-flight by operator/signal.",
          retryable: false,
        };
        break;
      }

      // Check for mid-task steering instruction
      const steerInstruction = steering?.consumeSteering();
      if (steerInstruction && options.planner) {
        system2Calls += 1;
        const obs = await this.observe({ diff: true });
        totalTokens += obs.estimatedTokens;
        const replanned = await options.planner.plan({
          goal: options.goal,
          observation: obs,
          recentHistory: this.getRollingHistory(historyWindowSize),
          steering: steerInstruction,
        });
        queue = [...replanned];
        if (queue.length === 0) break;
      }

      const step = queue.shift()!;
      const isSystem1 =
        step.note?.startsWith("macro:") ||
        options.scriptedSteps !== undefined ||
        step.action.kind === "batch";

      const res = await this.act(step.action, {
        dryRun,
        optimistic: step.optimistic ?? options.optimistic ?? true,
        ...(step.verifyAfter !== undefined ? { verifyAfter: step.verifyAfter } : {}),
        system: isSystem1 ? "system1" : "system2",
      });

      stepsExecuted += 1;
      if (isSystem1) system1Steps += 1;
      reactionLatencies.push(res.latencyMs);
      if (res.snapshotAfter) {
        totalTokens += res.snapshotAfter.estimatedTokens;
      }

      if (!res.ok) {
        lastError = res.error;
        // Attempt System-2 recovery if planner supports it
        if (options.planner?.recover && res.error) {
          system2Calls += 1;
          const obs = await this.observe({ diff: true, forceRefresh: true });
          totalTokens += obs.estimatedTokens;
          const recoverySteps = await options.planner.recover({
            goal: options.goal,
            error: res.error,
            observation: obs,
            recentHistory: this.getRollingHistory(historyWindowSize),
          });
          if (recoverySteps.length > 0) {
            queue = [...recoverySteps, ...queue];
            lastError = undefined;
            continue;
          }
        }
        break;
      }
    }

    if (queue.length > 0 && stepsExecuted >= maxSteps && !interrupted) {
      lastError = {
        code: "STEP_BUDGET_EXCEEDED",
        message: `Task exceeded step budget (${maxSteps} steps).`,
        retryable: false,
      };
    }

    let finalVerification: VerifyResult | undefined;
    if (!interrupted && !lastError && options.verifyFinal) {
      finalVerification = await this.verify(options.verifyFinal);
      if (!finalVerification.passed) {
        lastError = {
          code: "VERIFICATION_FAILED",
          message: finalVerification.message,
          retryable: false,
        };
      }
    }

    const totalTimeMs = Number((performance.now() - started).toFixed(3));
    const trace = this.getTrace(options.goal);
    const succeeded = !interrupted && !lastError && (finalVerification?.passed ?? true);

    let learnedMacro: LearnedMacro | undefined;
    if (succeeded && !dryRun && stepsExecuted > 0 && options.useMacros !== false) {
      learnedMacro = this.learnMacroFromTrace(
        trace,
        `macro-${initialSnap.app}-${this.macros.size + 1}`,
        options.goal,
        initialSnap.app,
      );
    }

    const checkpoint: TaskCheckpoint | undefined =
      interrupted || queue.length > 0
        ? {
            checkpointId: randomUUID(),
            goal: options.goal,
            target: this.target,
            completedSteps: stepsExecuted,
            remainingSteps: queue.map((s) => s.action),
            trace,
            savedAtMs: Date.now(),
          }
        : undefined;

    const actionsPerSecond =
      totalTimeMs > 0 ? Number(((stepsExecuted / totalTimeMs) * 1000).toFixed(2)) : 0;

    return {
      goal: options.goal,
      succeeded,
      interrupted,
      stepsExecuted,
      system1Steps,
      system2Calls,
      totalTimeMs,
      medianReactionMs: percentile(reactionLatencies, 50),
      p95ReactionMs: percentile(reactionLatencies, 95),
      actionsPerSecond,
      totalTokens,
      ...(finalVerification !== undefined ? { finalVerification } : {}),
      ...(checkpoint !== undefined ? { checkpoint } : {}),
      trace,
      ...(learnedMacro !== undefined ? { learnedMacro } : {}),
      ...(lastError !== undefined ? { error: lastError } : {}),
    };
  }

  /** Rolling window of recent trace entries for token-efficient System-2 context. */
  getRollingHistory(windowSize = this.config.historyWindowSize): readonly TraceEntry[] {
    return this.traceEntries.slice(-windowSize);
  }

  /** On-demand recall of older trace history matching a query or step range. */
  recallHistory(query?: {
    readonly text?: string;
    readonly fromStep?: number;
    readonly toStep?: number;
  }): readonly TraceEntry[] {
    return this.traceEntries.filter((entry) => {
      if (query?.fromStep !== undefined && entry.stepIndex < query.fromStep) return false;
      if (query?.toStep !== undefined && entry.stepIndex > query.toStep) return false;
      if (query?.text) {
        const hay = JSON.stringify(entry).toLowerCase();
        if (!hay.includes(query.text.toLowerCase())) return false;
      }
      return true;
    });
  }

  /** Export the full replayable ActionTrace. */
  getTrace(goal?: string): ActionTrace {
    return {
      traceId: this.traceId,
      target: this.target,
      startedAtMs: this.traceStartedAtMs,
      finishedAtMs: Date.now(),
      ...(goal !== undefined ? { goal } : {}),
      entries: [...this.traceEntries],
    };
  }

  /** Learn a reusable System-1 macro from a successful trace. */
  learnMacroFromTrace(
    trace: ActionTrace,
    name: string,
    triggerGoalPattern: string,
    app = extractAppName(trace.target),
  ): LearnedMacro {
    const steps: ActionSpec[] = [];
    for (const entry of trace.entries) {
      if (entry.ok && entry.action.kind !== "observe" && entry.action.kind !== "verify") {
        steps.push(entry.action);
      }
    }
    const key = `${app.toLowerCase()}::${triggerGoalPattern.toLowerCase()}`;
    const existing = this.macros.get(key);
    const macro: LearnedMacro = {
      id: existing?.id ?? randomUUID(),
      name,
      app,
      triggerGoalPattern,
      steps,
      successCount: (existing?.successCount ?? 0) + 1,
      learnedFromTraceId: trace.traceId,
    };
    this.macros.set(key, macro);
    return macro;
  }

  findMacro(goal: string, app: string): LearnedMacro | undefined {
    const key = `${app.toLowerCase()}::${goal.toLowerCase()}`;
    return this.macros.get(key);
  }

  listMacros(): readonly LearnedMacro[] {
    return [...this.macros.values()];
  }

  /** Replay a recorded ActionTrace deterministically. */
  async replayTrace(
    trace: ActionTrace,
    options?: { readonly dryRun?: boolean },
  ): Promise<{
    readonly replayedSteps: number;
    readonly succeeded: boolean;
    readonly failedStep?: number;
  }> {
    await this.open(trace.target);
    let replayed = 0;
    for (const entry of trace.entries) {
      if (entry.action.kind === "observe" || entry.action.kind === "verify") continue;
      const res = await this.act(entry.action, {
        dryRun: options?.dryRun ?? false,
        system: "system1",
      });
      replayed += 1;
      if (!res.ok) {
        return { replayedSteps: replayed, succeeded: false, failedStep: entry.stepIndex };
      }
    }
    return { replayedSteps: replayed, succeeded: true };
  }
}
