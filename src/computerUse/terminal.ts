/**
 * First-class persistent terminal session for EVE computer use.
 *
 * Supports three host policies:
 * - "unrestricted": no allowlist, no per-command approval (Fernando's setting for EVE standalone),
 *   while still keeping full replayable trace and secret redaction in logs.
 * - "guarded": allowlist + pre-action approval hook for hosts that want guardrails.
 * - "disabled": terminal actions are blocked.
 *
 * Note: Heron routes terminal actions through Heron's own `shell` tool and
 * `execute_typed` permission layer rather than bypassing approvals.
 */

import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { ComputerUseError } from "./errors.js";
import {
  checkPreActionApproval,
  classifyAction,
  makePerceptionTaint,
  redactSecrets,
} from "./safety.js";
import type {
  ActionSafetyClass,
  PerceptionTaint,
  PreActionHook,
  TerminalPolicyMode,
} from "./types.js";

export interface TerminalSessionOptions {
  readonly mode?: TerminalPolicyMode;
  readonly cwd?: string;
  readonly env?: Record<string, string>;
  readonly shell?: string;
  readonly allowlist?: readonly string[];
  readonly preActionHook?: PreActionHook;
  readonly requireApprovalFor?: readonly ActionSafetyClass[];
  readonly dryRun?: boolean;
}

export interface TerminalRunResult {
  readonly ok: boolean;
  readonly commandRedacted: string;
  readonly exitCode: number | null;
  readonly output: string;
  readonly outputRedacted: string;
  readonly cwd: string;
  readonly latencyMs: number;
  readonly dryRun: boolean;
  readonly safetyClass: ActionSafetyClass;
  readonly taint: PerceptionTaint;
}

const DEFAULT_GUARDED_ALLOWLIST: readonly string[] = [
  "ls",
  "pwd",
  "cat",
  "head",
  "tail",
  "wc",
  "grep",
  "rg",
  "find",
  "echo",
  "date",
  "uname",
  "whoami",
  "which",
  "git status",
  "git log",
  "git diff",
  "git branch",
  "node -v",
  "npm -v",
  "cargo --version",
];

/**
 * Persistent shell session preserving cwd, environment variables, and
 * background processes across commands, with streaming output buffer,
 * sendKeys, Ctrl-C, exit codes, and secret redaction.
 */
export class PersistentTerminalSession {
  readonly id = randomUUID();
  readonly mode: TerminalPolicyMode;
  private proc: ChildProcessWithoutNullStreams | null = null;
  private buffer = "";
  private currentCwd: string;
  private readonly env: Record<string, string>;
  private readonly shellPath: string;
  private readonly allowlist: readonly string[];
  private readonly preActionHook?: PreActionHook;
  private readonly requireApprovalFor?: readonly ActionSafetyClass[];
  private readonly defaultDryRun: boolean;

  constructor(options: TerminalSessionOptions = {}) {
    this.mode = options.mode ?? "guarded";
    this.currentCwd = options.cwd ?? process.cwd();
    this.env = { ...process.env, ...(options.env ?? {}) } as Record<string, string>;
    this.shellPath = options.shell ?? process.env.SHELL ?? "/bin/bash";
    this.allowlist = options.allowlist ?? DEFAULT_GUARDED_ALLOWLIST;
    if (options.preActionHook !== undefined) this.preActionHook = options.preActionHook;
    if (options.requireApprovalFor !== undefined) {
      this.requireApprovalFor = options.requireApprovalFor;
    }
    this.defaultDryRun = options.dryRun ?? false;
  }

  get isOpen(): boolean {
    return this.proc !== null && !this.proc.killed && this.proc.exitCode === null;
  }

  get cwd(): string {
    return this.currentCwd;
  }

  open(): void {
    if (this.mode === "disabled") {
      throw new ComputerUseError({
        code: "TERMINAL_DISABLED",
        message: "Terminal capability is disabled by host policy.",
        retryable: false,
      });
    }
    if (this.isOpen) return;

    this.proc = spawn(this.shellPath, ["--noprofile", "--norc"], {
      cwd: this.currentCwd,
      env: { ...this.env, TERM: "xterm-256color", PS1: "" },
      stdio: ["pipe", "pipe", "pipe"],
    });

    this.proc.stdout.setEncoding("utf8");
    this.proc.stderr.setEncoding("utf8");

    this.proc.stdout.on("data", (chunk: string) => {
      this.buffer += chunk;
      if (this.buffer.length > 256_000) {
        this.buffer = this.buffer.slice(-128_000);
      }
    });
    this.proc.stderr.on("data", (chunk: string) => {
      this.buffer += chunk;
      if (this.buffer.length > 256_000) {
        this.buffer = this.buffer.slice(-128_000);
      }
    });
    this.proc.on("exit", () => {
      this.proc = null;
    });
  }

  /** Read and optionally drain the accumulated output buffer (redacted). */
  readOutput(options?: { readonly clear?: boolean }): {
    readonly outputRedacted: string;
    readonly taint: PerceptionTaint;
  } {
    const out = redactSecrets(this.buffer);
    if (options?.clear) this.buffer = "";
    return { outputRedacted: out, taint: makePerceptionTaint("terminal_output") };
  }

  /** Send raw keystrokes (e.g. interactive prompt input) to the live session. */
  sendKeys(keys: string): void {
    if (!this.isOpen) this.open();
    this.proc?.stdin.write(keys);
  }

  /** Send Ctrl-C (SIGINT / ETX) to interrupt a running foreground command. */
  sendCtrlC(): void {
    if (!this.proc) return;
    try {
      this.proc.stdin.write("\x03");
      this.proc.kill("SIGINT");
    } catch {
      // Ignore if process already exited
    }
  }

  /** Run a command in the persistent session and wait for its exit code. */
  async run(
    command: string,
    options?: {
      readonly timeoutMs?: number;
      readonly dryRun?: boolean;
      readonly cwd?: string;
    },
  ): Promise<TerminalRunResult> {
    const started = performance.now();
    const dryRun = options?.dryRun ?? this.defaultDryRun;
    const commandRedacted = redactSecrets(command);
    const actionSpec = {
      kind: "terminal" as const,
      command,
      ...(options?.cwd !== undefined ? { cwd: options.cwd } : {}),
    };
    const safetyClass = classifyAction(actionSpec);

    if (this.mode === "disabled") {
      throw new ComputerUseError({
        code: "TERMINAL_DISABLED",
        message: "Terminal capability is disabled by host policy.",
        retryable: false,
      });
    }

    if (this.mode === "guarded") {
      const trimmed = command.trim();
      const allowedByPrefix = this.allowlist.some(
        (prefix) => trimmed === prefix || trimmed.startsWith(`${prefix} `),
      );
      if (!allowedByPrefix) {
        if (!this.preActionHook) {
          throw new ComputerUseError({
            code: "TERMINAL_BLOCKED",
            message: `Command "${commandRedacted}" is not in the guarded terminal allowlist and no approval hook is configured.`,
            retryable: false,
            hint: 'Use terminal: "unrestricted" or provide a preActionHook / allowlist entry.',
          });
        }
        await checkPreActionApproval({
          action: actionSpec,
          safetyClass: safetyClass === "read" ? "reversible" : safetyClass,
          targetApp: "terminal",
          windowTitle: `Terminal (${this.currentCwd})`,
          preActionHook: this.preActionHook,
          requireApprovalFor: ["read", "reversible", "destructive", "external"],
        });
      } else if (this.preActionHook) {
        await checkPreActionApproval({
          action: actionSpec,
          safetyClass,
          targetApp: "terminal",
          windowTitle: `Terminal (${this.currentCwd})`,
          preActionHook: this.preActionHook,
          ...(this.requireApprovalFor !== undefined
            ? { requireApprovalFor: this.requireApprovalFor }
            : {}),
        });
      }
    }

    // In "unrestricted" mode: no allowlist and no per-command approval.
    if (dryRun) {
      return {
        ok: true,
        commandRedacted,
        exitCode: 0,
        output: `[dry-run] would run: ${commandRedacted}`,
        outputRedacted: `[dry-run] would run: ${commandRedacted}`,
        cwd: options?.cwd ?? this.currentCwd,
        latencyMs: Math.round(performance.now() - started),
        dryRun: true,
        safetyClass,
        taint: makePerceptionTaint("terminal_output"),
      };
    }

    if (!this.isOpen) this.open();
    const proc = this.proc;
    if (!proc) {
      throw new ComputerUseError({
        code: "TRANSPORT_ERROR",
        message: "Failed to open persistent terminal session.",
        retryable: true,
      });
    }

    const token = `__EVE_DONE_${randomUUID().replace(/-/g, "")}__`;
    const timeoutMs = options?.timeoutMs ?? 15_000;
    const prefix = options?.cwd ? `cd ${JSON.stringify(options.cwd)} && ` : "";
    const wrapped = `${prefix}${command}\n__eve_ec=$?\nprintf '\n${token}%d|%s\n' "$__eve_ec" "$PWD"\n`;

    const result = await new Promise<{ output: string; exitCode: number | null; cwd: string }>(
      (resolve, reject) => {
        let acc = "";
        let settled = false;

        const onData = (chunk: string): void => {
          acc += chunk;
          const idx = acc.indexOf(token);
          if (idx !== -1) {
            const after = acc.slice(idx + token.length);
            const nl = after.indexOf("\n");
            if (nl !== -1) {
              settled = true;
              cleanup();
              const meta = after.slice(0, nl).trim();
              const pipeIdx = meta.indexOf("|");
              const exitCode = pipeIdx !== -1 ? Number(meta.slice(0, pipeIdx)) : Number(meta) || 0;
              const newCwd = pipeIdx !== -1 ? meta.slice(pipeIdx + 1) : this.currentCwd;
              const output = acc.slice(0, idx).replace(/\r?\n$/, "");
              resolve({ output, exitCode: Number.isNaN(exitCode) ? 0 : exitCode, cwd: newCwd });
            }
          }
        };

        const timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          cleanup();
          this.sendCtrlC();
          reject(
            new ComputerUseError({
              code: "TIMEOUT",
              message: `Terminal command timed out after ${timeoutMs}ms: ${commandRedacted}`,
              retryable: true,
              hint: "Increase timeoutMs or run long-lived processes in the background.",
            }),
          );
        }, timeoutMs);

        const onExit = (): void => {
          if (settled) return;
          settled = true;
          cleanup();
          resolve({ output: acc, exitCode: proc.exitCode, cwd: this.currentCwd });
        };

        const cleanup = (): void => {
          clearTimeout(timer);
          proc.stdout.off("data", onData);
          proc.stderr.off("data", onData);
          proc.off("exit", onExit);
        };

        proc.stdout.on("data", onData);
        proc.stderr.on("data", onData);
        proc.on("exit", onExit);
        proc.stdin.write(wrapped);
      },
    );

    this.currentCwd = result.cwd;
    const outputRedacted = redactSecrets(result.output);
    return {
      ok: result.exitCode === 0,
      commandRedacted,
      exitCode: result.exitCode,
      output: outputRedacted,
      outputRedacted,
      cwd: this.currentCwd,
      latencyMs: Math.round(performance.now() - started),
      dryRun: false,
      safetyClass,
      taint: makePerceptionTaint("terminal_output"),
    };
  }

  close(): void {
    if (this.proc) {
      try {
        this.proc.stdin.end();
        this.proc.kill("SIGTERM");
      } catch {
        // ignore
      }
      this.proc = null;
    }
  }
}
