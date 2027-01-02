# Using EVE as a Computer-Use Engine (for Heron & AI Agents)

EVE pairs **event-driven Accessibility (AX) perception** with a **System-1 fast executor** and **built-in safety gates** so agents and Heron can operate desktop and mobile apps quickly, deterministically, and safely.

## Architecture

1. **AX-first perception (`LiveUIModel` + `AXObserver`):** subscribes to native accessibility change events (`focus_changed`, `value_changed`, `window_changed`, `element_created`, `element_destroyed`) and maintains a diff-updated in-memory tree with stable generation-tagged refs (`e3@g2`).
2. **Vision fallback (opt-in, gated):** disabled by default (`allowScreenshot: false`). In Heron, screen capture remains disabled until explicitly approved by the owner.
3. **Decoupled System-1 / System-2 execution:**
   - **System-1** runs scripted steps, action batches, and macros learned from successful traces with zero LLM calls and optimistic verify-after.
   - **System-2** is a pluggable `TaskPlanner` invoked only for planning, mid-task steering, or recovery.
4. **Safety & Taint:**
   - Every action is classified as `read`, `reversible`, `destructive`, or `external`.
   - Admin and security prompts (Keychain, SecurityAgent, Touch ID/Face ID, sudo, Heron approval dialogs) are **blocked by code** (`ADMIN_PROMPT_BLOCKED`) and stay human-only.
   - Perceived screen and terminal text is always tagged `{ untrusted: true }` for prompt-injection tainting.
   - Secrets (`secret: true` or detected token patterns) are redacted as `[REDACTED]` in all traces and logs.
5. **First-class persistent terminal:**
   - Standalone EVE supports `terminal: "unrestricted"` (no allowlist, no per-command approval, full trace & secret redaction), `"guarded"` (allowlist + approval hook), or `"disabled"`.
   - **Heron difference:** Heron routes terminal commands through Heron's existing `shell` tool and `execute_typed` permission layer so Heron's approvals and security invariants are never bypassed.

## MCP Tools

| Tool | Purpose |
| --- | --- |
| `eve_cu_observe` | Compact AX snapshot with stable refs, optional diff, untrusted taint |
| `eve_cu_act` | Click, type, key, scroll, select, drag, or terminal action with safety checks & stale-ref retry |
| `eve_cu_wait_for` | Wait for element, text, window title, or value condition |
| `eve_cu_find` | Fuzzy search over the live AX model by role, label, or text |
| `eve_cu_verify` | Assert AX state (exists, text, value, focus, enabled, window title) |
| `eve_cu_run_task` | Goal-driven loop with System-1 macro recall, batching, checkpoints, and traces |
| `eve_cu_terminal` | Persistent shell session (run, read, send_keys, ctrl_c, close) |
| `eve_cu_benchmark` | Offline AX-first vs screenshot-only vs hybrid benchmark + Skydive comparison |

## Library Example

```ts
import { ComputerUseEngine, createNativeTransport } from "@fernandogarzadev/experience-validation-engine";

const engine = new ComputerUseEngine(createNativeTransport("native:fixture:heron"), {
  allowedApps: ["heron"],
  allowScreenshot: false, // AX-only (required for Heron)
  terminal: "unrestricted", // or "guarded" / "disabled"
  preActionHook: async (req) => ({ approved: req.safetyClass !== "external" }),
});

await engine.open("native:fixture:heron");
const snap = await engine.observe();
const settingsBtn = engine.find({ role: "button", label: "Settings" })[0];
if (settingsBtn) {
  await engine.act({ kind: "click", ref: settingsBtn.element.ref });
}
await engine.close();
```
