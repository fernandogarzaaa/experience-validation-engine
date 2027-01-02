/**
 * Agent-facing Computer-Use MCP tools for EVE:
 * - eve_cu_observe
 * - eve_cu_act
 * - eve_cu_wait_for
 * - eve_cu_find
 * - eve_cu_verify
 * - eve_cu_run_task
 * - eve_cu_terminal
 * - eve_cu_benchmark
 */

import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import {
  type ActionSpec,
  ComputerUseEngine,
  runComputerUseBenchmark,
  type TerminalPolicyMode,
  type VerifyAssertion,
  type WaitCondition,
} from "../computerUse/index.js";
import { FixtureNativeTransport, IosSimTransport, MacOsAxTransport } from "../native/transports.js";
import { ResponseFormat } from "./schemas.js";

const sessions = new Map<string, ComputerUseEngine>();

function resolveTerminalPolicy(): TerminalPolicyMode {
  const env = process.env.EVE_CU_TERMINAL_MODE?.toLowerCase();
  if (env === "unrestricted" || env === "guarded" || env === "disabled") return env;
  return "guarded";
}

function resolveAllowScreenshot(): boolean {
  return process.env.EVE_CU_ALLOW_SCREENSHOT === "1";
}

async function getOrOpenEngine(input: {
  readonly session_id?: string;
  readonly target?: string;
  readonly allowed_apps?: readonly string[];
  readonly allow_screenshot?: boolean;
  readonly dry_run?: boolean;
  readonly terminal_mode?: TerminalPolicyMode;
}): Promise<{ readonly sessionId: string; readonly engine: ComputerUseEngine }> {
  const sessionId = input.session_id ?? "default";
  let engine = sessions.get(sessionId);
  if (!engine) {
    const target = input.target ?? "native:fixture:heron";
    const transport = target.startsWith("native:macos:")
      ? new MacOsAxTransport()
      : target.startsWith("native:ios:")
        ? new IosSimTransport()
        : new FixtureNativeTransport();
    const allowScreenshot = resolveAllowScreenshot() && (input.allow_screenshot ?? false);
    engine = new ComputerUseEngine(transport, {
      ...(input.allowed_apps !== undefined ? { allowedApps: input.allowed_apps } : {}),
      allowScreenshot,
      dryRun: input.dry_run ?? false,
      terminal: input.terminal_mode ?? resolveTerminalPolicy(),
      // MCP standalone defaults to requiring approval for destructive/external unless caller uses dry_run
      requireApprovalFor: ["destructive", "external"],
    });
    await engine.open(target);
    sessions.set(sessionId, engine);
  }
  return { sessionId, engine };
}

function okResponse(structured: unknown, markdown: string, format: ResponseFormat) {
  const text = format === ResponseFormat.JSON ? JSON.stringify(structured, null, 2) : markdown;
  return { content: [{ type: "text" as const, text }] };
}

function errResponse(error: unknown) {
  const msg = error instanceof Error ? error.message : String(error);
  return { isError: true, content: [{ type: "text" as const, text: msg }] };
}

export const CuObserveSchema = z
  .object({
    session_id: z.string().optional(),
    target: z
      .string()
      .optional()
      .describe("Target URI: native:fixture:heron, native:macos:<App>, or native:ios:<BundleId>."),
    diff: z.boolean().default(true).describe("Include diff since last observation."),
    include_screenshot: z
      .boolean()
      .default(false)
      .describe(
        "Request screenshot fallback (only allowed if host enables EVE_CU_ALLOW_SCREENSHOT=1).",
      ),
    allowed_apps: z.array(z.string()).optional(),
    response_format: z.nativeEnum(ResponseFormat).default(ResponseFormat.JSON),
  })
  .strict();

export const CuActSchema = z
  .object({
    session_id: z.string().optional(),
    target: z.string().optional(),
    action: z.enum(["click", "type", "key", "scroll", "select", "drag", "terminal"]),
    ref: z.string().optional().describe("Stable element ref from eve_cu_observe (e.g. e3@g1)."),
    x: z.number().optional().describe("Coordinate fallback X."),
    y: z.number().optional().describe("Coordinate fallback Y."),
    text: z.string().optional().describe("Text for type action."),
    secret: z.boolean().default(false).describe("When true, redact text from traces and logs."),
    key: z.string().optional().describe("Key name for key action (e.g. Enter, Escape)."),
    delta_y: z.number().optional().describe("Scroll delta Y."),
    value: z.string().optional().describe("Value for select action."),
    from_ref: z.string().optional().describe("Source ref for drag."),
    to_ref: z.string().optional().describe("Destination ref for drag."),
    command: z.string().optional().describe("Shell command for terminal action."),
    cwd: z.string().optional(),
    dry_run: z.boolean().default(false),
    response_format: z.nativeEnum(ResponseFormat).default(ResponseFormat.JSON),
  })
  .strict();

export const CuWaitForSchema = z
  .object({
    session_id: z.string().optional(),
    target: z.string().optional(),
    kind: z.enum([
      "element_exists",
      "element_gone",
      "text_contains",
      "window_title",
      "value_equals",
    ]),
    role: z.string().optional(),
    label: z.string().optional(),
    text: z.string().optional(),
    includes: z.string().optional(),
    ref_or_label: z.string().optional(),
    value: z.string().optional(),
    timeout_ms: z.number().int().min(50).max(60_000).default(5000),
    response_format: z.nativeEnum(ResponseFormat).default(ResponseFormat.JSON),
  })
  .strict();

export const CuFindSchema = z
  .object({
    session_id: z.string().optional(),
    target: z.string().optional(),
    role: z.string().optional(),
    label: z.string().optional(),
    text: z.string().optional(),
    fuzzy: z.boolean().default(true),
    enabled_only: z.boolean().default(false),
    response_format: z.nativeEnum(ResponseFormat).default(ResponseFormat.JSON),
  })
  .strict();

export const CuVerifySchema = z
  .object({
    session_id: z.string().optional(),
    target: z.string().optional(),
    kind: z.enum([
      "exists",
      "not_exists",
      "text_contains",
      "value_equals",
      "window_title",
      "focused",
      "enabled",
    ]),
    role: z.string().optional(),
    label: z.string().optional(),
    text: z.string().optional(),
    includes: z.string().optional(),
    ref_or_label: z.string().optional(),
    value: z.string().optional(),
    expected: z.boolean().optional(),
    response_format: z.nativeEnum(ResponseFormat).default(ResponseFormat.JSON),
  })
  .strict();

export const CuRunTaskSchema = z
  .object({
    session_id: z.string().optional(),
    target: z.string().optional(),
    goal: z.string().min(1),
    max_steps: z.number().int().min(1).max(100).default(20),
    dry_run: z.boolean().default(false),
    scripted_steps: z
      .array(
        z.object({
          action: z.enum(["click", "type", "key", "scroll", "select", "terminal"]),
          ref: z.string().optional(),
          text: z.string().optional(),
          secret: z.boolean().optional(),
          key: z.string().optional(),
          delta_y: z.number().optional(),
          value: z.string().optional(),
          command: z.string().optional(),
        }),
      )
      .optional(),
    verify_window_includes: z.string().optional(),
    response_format: z.nativeEnum(ResponseFormat).default(ResponseFormat.JSON),
  })
  .strict();

export const CuTerminalSchema = z
  .object({
    session_id: z.string().optional(),
    operation: z.enum(["run", "read", "send_keys", "ctrl_c", "close"]),
    command: z.string().optional(),
    keys: z.string().optional(),
    cwd: z.string().optional(),
    timeout_ms: z.number().int().min(100).max(120_000).default(15_000),
    clear_buffer: z.boolean().default(false),
    dry_run: z.boolean().default(false),
    response_format: z.nativeEnum(ResponseFormat).default(ResponseFormat.JSON),
  })
  .strict();

export const CuBenchmarkSchema = z
  .object({
    response_format: z.nativeEnum(ResponseFormat).default(ResponseFormat.MARKDOWN),
  })
  .strict();

function toActionSpec(input: z.infer<typeof CuActSchema>): ActionSpec {
  switch (input.action) {
    case "click":
      return {
        kind: "click",
        ...(input.ref !== undefined ? { ref: input.ref } : {}),
        ...(input.x !== undefined ? { x: input.x } : {}),
        ...(input.y !== undefined ? { y: input.y } : {}),
      };
    case "type":
      return {
        kind: "type",
        text: input.text ?? "",
        secret: input.secret,
        ...(input.ref !== undefined ? { ref: input.ref } : {}),
        ...(input.x !== undefined ? { x: input.x } : {}),
        ...(input.y !== undefined ? { y: input.y } : {}),
      };
    case "key":
      return {
        kind: "key",
        key: input.key ?? "Enter",
        ...(input.ref !== undefined ? { ref: input.ref } : {}),
      };
    case "scroll":
      return {
        kind: "scroll",
        deltaY: input.delta_y ?? 200,
        ...(input.ref !== undefined ? { ref: input.ref } : {}),
      };
    case "select":
      return { kind: "select", ref: input.ref ?? "", value: input.value ?? "" };
    case "drag":
      return {
        kind: "drag",
        ...(input.from_ref !== undefined ? { fromRef: input.from_ref } : {}),
        ...(input.to_ref !== undefined ? { toRef: input.to_ref } : {}),
      };
    case "terminal":
      return {
        kind: "terminal",
        command: input.command ?? "",
        ...(input.cwd !== undefined ? { cwd: input.cwd } : {}),
      };
  }
}

export function registerComputerUseTools(server: McpServer): void {
  server.registerTool(
    "eve_cu_observe",
    {
      title: "Observe UI accessibility tree (AX-first)",
      description:
        "Return a compact, token-efficient AX snapshot with stable element refs, optional diff since " +
        "the previous observation, and explicit untrusted perception taint metadata. Screenshot fallback " +
        "is disabled unless explicitly enabled by host policy.",
      inputSchema: CuObserveSchema.shape,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (input) => {
      try {
        const { sessionId, engine } = await getOrOpenEngine({
          ...(input.session_id !== undefined ? { session_id: input.session_id } : {}),
          ...(input.target !== undefined ? { target: input.target } : {}),
          ...(input.allowed_apps !== undefined ? { allowed_apps: input.allowed_apps } : {}),
          allow_screenshot: input.include_screenshot,
        });
        const snap = await engine.observe({
          diff: input.diff,
          includeScreenshot: input.include_screenshot,
        });
        return okResponse(
          { session_id: sessionId, ...snap },
          snap.compactText,
          input.response_format,
        );
      } catch (e) {
        return errResponse(e);
      }
    },
  );

  server.registerTool(
    "eve_cu_act",
    {
      title: "Act on a UI element or terminal",
      description:
        "Execute a click, type, key, scroll, select, drag, or terminal action by stable element ref " +
        "(with coordinate fallback), with built-in safety classification, human-only admin prompt blocking, " +
        "dry-run support, stale-ref retry, and secret redaction.",
      inputSchema: CuActSchema.shape,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async (input) => {
      try {
        const { sessionId, engine } = await getOrOpenEngine({
          ...(input.session_id !== undefined ? { session_id: input.session_id } : {}),
          ...(input.target !== undefined ? { target: input.target } : {}),
          dry_run: input.dry_run,
        });
        const res = await engine.act(toActionSpec(input), { dryRun: input.dry_run });
        const md = res.ok
          ? `Action ${input.action} succeeded (${res.safetyClass}, ${res.latencyMs}ms).`
          : `Action ${input.action} failed: ${res.error?.message ?? "unknown"}`;
        return okResponse({ session_id: sessionId, ...res }, md, input.response_format);
      } catch (e) {
        return errResponse(e);
      }
    },
  );

  server.registerTool(
    "eve_cu_wait_for",
    {
      title: "Wait for an accessibility condition",
      description:
        "Wait until an AX element, text, window title, or value condition holds or timeout expires.",
      inputSchema: CuWaitForSchema.shape,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (input) => {
      try {
        const { sessionId, engine } = await getOrOpenEngine({
          ...(input.session_id !== undefined ? { session_id: input.session_id } : {}),
          ...(input.target !== undefined ? { target: input.target } : {}),
        });
        let condition: WaitCondition;
        switch (input.kind) {
          case "element_exists":
          case "element_gone":
            condition = {
              kind: input.kind,
              query: {
                ...(input.role !== undefined ? { role: input.role } : {}),
                ...(input.label !== undefined ? { label: input.label } : {}),
                ...(input.text !== undefined ? { text: input.text } : {}),
              },
            };
            break;
          case "text_contains":
            condition = { kind: "text_contains", text: input.text ?? "" };
            break;
          case "window_title":
            condition = { kind: "window_title", includes: input.includes ?? "" };
            break;
          case "value_equals":
            condition = {
              kind: "value_equals",
              refOrLabel: input.ref_or_label ?? "",
              value: input.value ?? "",
            };
            break;
        }
        const snap = await engine.waitFor(condition, { timeoutMs: input.timeout_ms });
        return okResponse(
          { session_id: sessionId, satisfied: true, snapshot: snap },
          snap.compactText,
          input.response_format,
        );
      } catch (e) {
        return errResponse(e);
      }
    },
  );

  server.registerTool(
    "eve_cu_find",
    {
      title: "Find UI elements by role, label, or text",
      description: "Search the live AX UI model with optional fuzzy matching.",
      inputSchema: CuFindSchema.shape,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (input) => {
      try {
        const { sessionId, engine } = await getOrOpenEngine({
          ...(input.session_id !== undefined ? { session_id: input.session_id } : {}),
          ...(input.target !== undefined ? { target: input.target } : {}),
        });
        await engine.observe({ diff: false });
        const matches = engine.find({
          ...(input.role !== undefined ? { role: input.role } : {}),
          ...(input.label !== undefined ? { label: input.label } : {}),
          ...(input.text !== undefined ? { text: input.text } : {}),
          fuzzy: input.fuzzy,
          enabledOnly: input.enabled_only,
        });
        const md =
          matches
            .map(
              (m) => `${m.element.ref} [${m.element.role}] "${m.element.label}" (score=${m.score})`,
            )
            .join("\n") || "No matches.";
        return okResponse(
          { session_id: sessionId, count: matches.length, matches },
          md,
          input.response_format,
        );
      } catch (e) {
        return errResponse(e);
      }
    },
  );

  server.registerTool(
    "eve_cu_verify",
    {
      title: "Verify an assertion on the AX UI state",
      description:
        "Assert element existence, text, window title, value, focus, or enabled state on the live AX model.",
      inputSchema: CuVerifySchema.shape,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (input) => {
      try {
        const { sessionId, engine } = await getOrOpenEngine({
          ...(input.session_id !== undefined ? { session_id: input.session_id } : {}),
          ...(input.target !== undefined ? { target: input.target } : {}),
        });
        let assertion: VerifyAssertion;
        switch (input.kind) {
          case "exists":
          case "not_exists":
            assertion = {
              kind: input.kind,
              query: {
                ...(input.role !== undefined ? { role: input.role } : {}),
                ...(input.label !== undefined ? { label: input.label } : {}),
                ...(input.text !== undefined ? { text: input.text } : {}),
              },
            };
            break;
          case "text_contains":
            assertion = { kind: "text_contains", text: input.text ?? "" };
            break;
          case "window_title":
            assertion = { kind: "window_title", includes: input.includes ?? "" };
            break;
          case "value_equals":
            assertion = {
              kind: "value_equals",
              refOrLabel: input.ref_or_label ?? "",
              value: input.value ?? "",
            };
            break;
          case "focused":
            assertion = { kind: "focused", refOrLabel: input.ref_or_label ?? "" };
            break;
          case "enabled":
            assertion = {
              kind: "enabled",
              refOrLabel: input.ref_or_label ?? "",
              expected: input.expected ?? true,
            };
            break;
        }
        const res = await engine.verify(assertion);
        return okResponse({ session_id: sessionId, ...res }, res.message, input.response_format);
      } catch (e) {
        return errResponse(e);
      }
    },
  );

  server.registerTool(
    "eve_cu_run_task",
    {
      title: "Run a goal-driven computer-use task",
      description:
        "Execute a plan/act/verify loop with System-1 macro recall, deterministic scripted steps, " +
        "optimistic verify-after, step budget, and full replayable trace.",
      inputSchema: CuRunTaskSchema.shape,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async (input) => {
      try {
        const { sessionId, engine } = await getOrOpenEngine({
          ...(input.session_id !== undefined ? { session_id: input.session_id } : {}),
          ...(input.target !== undefined ? { target: input.target } : {}),
          dry_run: input.dry_run,
        });
        const scriptedSteps = input.scripted_steps?.map((s) => ({
          action: toActionSpec({
            action: s.action,
            secret: s.secret ?? false,
            dry_run: input.dry_run,
            response_format: input.response_format,
            ...(s.ref !== undefined ? { ref: s.ref } : {}),
            ...(s.text !== undefined ? { text: s.text } : {}),
            ...(s.key !== undefined ? { key: s.key } : {}),
            ...(s.delta_y !== undefined ? { delta_y: s.delta_y } : {}),
            ...(s.value !== undefined ? { value: s.value } : {}),
            ...(s.command !== undefined ? { command: s.command } : {}),
          }),
          optimistic: true,
        }));
        const res = await engine.runTask({
          goal: input.goal,
          maxSteps: input.max_steps,
          dryRun: input.dry_run,
          ...(scriptedSteps !== undefined ? { scriptedSteps } : {}),
          ...(input.verify_window_includes !== undefined
            ? { verifyFinal: { kind: "window_title", includes: input.verify_window_includes } }
            : {}),
        });
        const md = `Task "${res.goal}": ${res.succeeded ? "SUCCEEDED" : "FAILED"} in ${res.stepsExecuted} step(s), ${res.totalTimeMs}ms (p50=${res.medianReactionMs}ms, ${res.actionsPerSecond} act/s).`;
        return okResponse({ session_id: sessionId, ...res }, md, input.response_format);
      } catch (e) {
        return errResponse(e);
      }
    },
  );

  server.registerTool(
    "eve_cu_terminal",
    {
      title: "Operate persistent terminal session",
      description:
        "Run commands, read streaming output, send keys, or send Ctrl-C in EVE's persistent terminal " +
        "session. Respects host policy (EVE_CU_TERMINAL_MODE=unrestricted|guarded|disabled) with secret " +
        "redaction and untrusted taint metadata.",
      inputSchema: CuTerminalSchema.shape,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async (input) => {
      try {
        const { sessionId, engine } = await getOrOpenEngine({
          ...(input.session_id !== undefined ? { session_id: input.session_id } : {}),
          dry_run: input.dry_run,
        });
        switch (input.operation) {
          case "run": {
            const res = await engine.terminalSession.run(input.command ?? "", {
              timeoutMs: input.timeout_ms,
              dryRun: input.dry_run,
              ...(input.cwd !== undefined ? { cwd: input.cwd } : {}),
            });
            return okResponse(
              { session_id: sessionId, ...res },
              res.outputRedacted,
              input.response_format,
            );
          }
          case "read": {
            const out = engine.terminalSession.readOutput({ clear: input.clear_buffer });
            return okResponse(
              { session_id: sessionId, ...out },
              out.outputRedacted,
              input.response_format,
            );
          }
          case "send_keys":
            engine.terminalSession.sendKeys(input.keys ?? "");
            return okResponse(
              { session_id: sessionId, ok: true },
              "Sent keys.",
              input.response_format,
            );
          case "ctrl_c":
            engine.terminalSession.sendCtrlC();
            return okResponse(
              { session_id: sessionId, ok: true },
              "Sent Ctrl-C.",
              input.response_format,
            );
          case "close":
            engine.terminalSession.close();
            return okResponse(
              { session_id: sessionId, ok: true },
              "Closed terminal session.",
              input.response_format,
            );
        }
      } catch (e) {
        return errResponse(e);
      }
    },
  );

  server.registerTool(
    "eve_cu_benchmark",
    {
      title: "Run offline computer-use benchmark (AX-first vs screenshot vs hybrid)",
      description:
        "Run EVE's deterministic offline OSWorld/Heron computer-use benchmark and return real " +
        "measured reaction latency, throughput, tokens, Wilson 95% CI, and comparison vs published Skydive claims.",
      inputSchema: CuBenchmarkSchema.shape,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (input) => {
      try {
        const report = await runComputerUseBenchmark();
        return okResponse(report, report.markdown, input.response_format);
      } catch (e) {
        return errResponse(e);
      }
    },
  );
}
