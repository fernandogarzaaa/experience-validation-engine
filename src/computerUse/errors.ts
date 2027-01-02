/**
 * Structured error taxonomy for EVE's computer-use engine.
 * Every failure carries a machine-readable code, retryability flag, and
 * actionable hint so agents and System-2 planners can recover cleanly.
 */

export type ComputerUseErrorCode =
  | "STALE_REF"
  | "ELEMENT_NOT_FOUND"
  | "APP_NOT_ALLOWED"
  | "ACTION_DENIED"
  | "ADMIN_PROMPT_BLOCKED"
  | "TIMEOUT"
  | "VERIFICATION_FAILED"
  | "INTERRUPTED"
  | "SCREENSHOT_DISABLED"
  | "TERMINAL_DISABLED"
  | "TERMINAL_BLOCKED"
  | "TRANSPORT_ERROR"
  | "STEP_BUDGET_EXCEEDED"
  | "INVALID_ACTION";

export interface ComputerUseErrorDetail {
  readonly code: ComputerUseErrorCode;
  readonly message: string;
  readonly retryable: boolean;
  readonly hint?: string;
  readonly ref?: string;
}

export class ComputerUseError extends Error {
  readonly code: ComputerUseErrorCode;
  readonly retryable: boolean;
  readonly hint?: string;
  readonly ref?: string;

  constructor(detail: ComputerUseErrorDetail) {
    super(`[${detail.code}] ${detail.message}`);
    this.name = "ComputerUseError";
    this.code = detail.code;
    this.retryable = detail.retryable;
    if (detail.hint !== undefined) this.hint = detail.hint;
    if (detail.ref !== undefined) this.ref = detail.ref;
  }

  toJSON(): ComputerUseErrorDetail {
    return {
      code: this.code,
      message: this.message,
      retryable: this.retryable,
      ...(this.hint !== undefined ? { hint: this.hint } : {}),
      ...(this.ref !== undefined ? { ref: this.ref } : {}),
    };
  }
}
