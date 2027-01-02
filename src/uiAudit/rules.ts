import type { CustomUiRule, UiAuditFinding } from "./types.js";

const DEFAULT_THEME_EXEMPT = ["theme", "token", "palette", "color", "designsystem", "style"];

function isThemeExempt(file: string, extra?: readonly string[]): boolean {
  const lower = file.toLowerCase();
  const patterns = extra && extra.length > 0 ? extra : DEFAULT_THEME_EXEMPT;
  return patterns.some((p) => lower.includes(p.toLowerCase()));
}

function windowAround(
  lines: readonly string[],
  idx: number,
  before: number,
  after: number,
): string {
  const start = Math.max(0, idx - before);
  const end = Math.min(lines.length, idx + after + 1);
  return lines.slice(start, end).join("\n");
}

function trimExcerpt(line: string): string {
  const trimmed = line.trim();
  return trimmed.length > 140 ? `${trimmed.slice(0, 137)}...` : trimmed;
}

/**
 * Analyze a SwiftUI source file for deterministic UI experience & safety invariants.
 */
export function analyzeSwiftUiFile(
  file: string,
  content: string,
  nextId: () => string,
  themeExemptPatterns?: readonly string[],
): UiAuditFinding[] {
  const findings: UiAuditFinding[] = [];
  const lines = content.split(/\r?\n/);
  const themeExempt = isThemeExempt(file, themeExemptPatterns);

  let hasAsyncLoading = false;
  let hasErrorOrEmptyUi = false;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    const trimmed = line.trim();
    if (trimmed.startsWith("//") || trimmed.startsWith("/*") || trimmed.startsWith("*")) {
      continue;
    }

    // 1. Approval / destructive button must NEVER be .defaultAction or auto-focused
    if (/\.keyboardShortcut\s*\(\s*\.defaultAction/.test(line) || /\.focused\s*\(/.test(line)) {
      const isSafeDismiss =
        /role\s*:\s*\.cancel\b/.test(line) ||
        /Button\s*\(\s*"(?:Cancel|Done|Close|Dismiss|Back|OK)"/i.test(line);
      const ctx = windowAround(lines, i, 8, 2);
      if (
        !isSafeDismiss &&
        /\b(approv\w*|allow\w*|confirm\w*|grant\w*|authorize\w*|accept\w*|permit\w*)\b/i.test(ctx)
      ) {
        const isDefault = /\.keyboardShortcut\s*\(\s*\.defaultAction/.test(line);
        findings.push({
          id: nextId(),
          ruleId: isDefault ? "swiftui.approval-default-action" : "swiftui.approval-auto-focus",
          severity: "critical",
          category: "ui.safety-invariant",
          title: isDefault
            ? "Approval control uses .keyboardShortcut(.defaultAction)"
            : "Approval control receives programmatic focus",
          description: isDefault
            ? "An approval or confirmation action is bound to .defaultAction (Return key), risking accidental authorization."
            : "An approval or confirmation action uses .focused(...), risking accidental keyboard activation.",
          file,
          line: i + 1,
          excerpt: trimExcerpt(line),
          suggestion:
            "Remove .keyboardShortcut(.defaultAction) and .focused(...) from approval controls so the user must deliberately activate them.",
        });
      }
    }

    // 2. Hardcoded .font(.system(size: ...)) breaks Dynamic Type / theme scaling
    if (!themeExempt && /\.font\s*\(\s*\.system\s*\(\s*size\s*:/.test(line)) {
      findings.push({
        id: nextId(),
        ruleId: "swiftui.hardcoded-system-font-size",
        severity: "major",
        category: "ui.theme-consistency",
        title: "Hardcoded .font(.system(size: ...)) bypasses Dynamic Type and theme tokens",
        description:
          "Fixed point sizes do not scale cleanly with user text-size preferences or shared theme tokens.",
        file,
        line: i + 1,
        excerpt: trimExcerpt(line),
        suggestion:
          "Replace .font(.system(size: ...)) with a semantic theme token or @ScaledMetric-backed text style.",
      });
    }

    // 3. Raw color literal outside theme files
    if (!themeExempt && /\bColor\s*\(\s*(red\s*:|hex\s*:|#)/.test(line)) {
      findings.push({
        id: nextId(),
        ruleId: "swiftui.raw-color-literal",
        severity: "minor",
        category: "ui.theme-consistency",
        title: "Raw Color literal outside theme tokens",
        description:
          "Inline RGB/hex colors drift across dark/light mode and high-contrast settings.",
        file,
        line: i + 1,
        excerpt: trimExcerpt(line),
        suggestion:
          "Move this color into the shared theme palette and reference it by semantic token.",
      });
    }

    // 4. Icon-only Button missing .accessibilityLabel
    if (/\bButton\s*\(/.test(line) || /\bButton\s*\{/.test(line)) {
      const ctx = windowAround(lines, i, 0, 10);
      const hasIcon = /Image\s*\(\s*systemName\s*:/.test(ctx);
      const hasText =
        /\bText\s*\(/.test(ctx) || /\bLabel\s*\(/.test(ctx) || /Button\s*\(\s*"/.test(line);
      const hasA11y = /\.accessibilityLabel\s*\(/.test(ctx) || /\.help\s*\(/.test(ctx);
      if (hasIcon && !hasText && !hasA11y) {
        findings.push({
          id: nextId(),
          ruleId: "swiftui.icon-button-missing-a11y",
          severity: "major",
          category: "ui.accessibility",
          title: "Icon-only Button lacks .accessibilityLabel",
          description:
            "VoiceOver and keyboard/switch users hear only 'button' without a descriptive label.",
          file,
          line: i + 1,
          excerpt: trimExcerpt(line),
          suggestion: "Add .accessibilityLabel('...') describing the button's action.",
        });
      }
    }

    // 5. Undersized explicit touch target (< 44pt) on interactive control
    const frameMatch = line.match(/\.frame\s*\([^)]*(?:width|height)\s*:\s*(\d+(?:\.\d+)?)/);
    if (frameMatch) {
      const dim = Number(frameMatch[1]);
      if (Number.isFinite(dim) && dim >= 6 && dim < 32) {
        const ctx = windowAround(lines, i, 5, 2);
        if (/\b(Button|Toggle|Link)\b/.test(ctx) && !/Image\s*\(/.test(line)) {
          findings.push({
            id: nextId(),
            ruleId: "swiftui.tiny-touch-target",
            severity: "major",
            category: "ui.accessibility",
            title: `Interactive control has undersized frame (${dim}pt)`,
            description:
              "Interactive targets under 32pt (HIG recommends 44pt on iOS) cause frequent mis-taps.",
            file,
            line: i + 1,
            excerpt: trimExcerpt(line),
            suggestion:
              "Use .frame(minWidth: 44, minHeight: 44) or .contentShape(Rectangle()) around the control.",
          });
        }
      }
    }

    // 6. Track async loading vs error/empty feedback
    if (/\b(isLoading|loadingState|ProgressView)\b/.test(line)) {
      hasAsyncLoading = true;
    }
    if (
      /\b(errorMessage|errorText|ContentUnavailableView|emptyState|retry|alert\s*\()\b/i.test(line)
    ) {
      hasErrorOrEmptyUi = true;
    }
  }

  if (hasAsyncLoading && !hasErrorOrEmptyUi && /:\s*View\b/.test(content)) {
    findings.push({
      id: nextId(),
      ruleId: "swiftui.async-missing-error-state",
      severity: "minor",
      category: "ui.state-coverage",
      title: "View shows loading state without visible error or empty-state fallback",
      description:
        "Views that display a loading indicator without an error/empty fallback can strand users on failure.",
      file,
      line: 1,
      excerpt: "(file-level state coverage check)",
      suggestion:
        "Render an explicit error banner/retry action or ContentUnavailableView when loading fails or returns empty.",
    });
  }

  return findings;
}

/**
 * Analyze a Web/React/HTML UI source file for deterministic UX & accessibility invariants.
 */
export function analyzeWebUiFile(
  file: string,
  content: string,
  nextId: () => string,
): UiAuditFinding[] {
  const findings: UiAuditFinding[] = [];
  const lines = content.split(/\r?\n/);

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    const trimmed = line.trim();
    if (trimmed.startsWith("//") || trimmed.startsWith("/*") || trimmed.startsWith("*")) {
      continue;
    }

    // 1. Auto-focused approval/destructive button
    if (/\bautoFocus\b/i.test(line)) {
      const ctx = windowAround(lines, i, 3, 3);
      if (/\b(approv\w*|allow\w*|confirm\w*|delete\w*|revoke\w*|grant\w*)\b/i.test(ctx)) {
        findings.push({
          id: nextId(),
          ruleId: "web.approval-autofocus",
          severity: "critical",
          category: "ui.safety-invariant",
          title: "Approval or destructive control uses autoFocus",
          description:
            "Auto-focusing an approval or destructive button lets an accidental Enter/Space keystroke trigger it.",
          file,
          line: i + 1,
          excerpt: trimExcerpt(line),
          suggestion:
            "Remove autoFocus from approval/destructive buttons; focus the container or cancel button instead.",
        });
      }
    }

    // 2. <img> without alt attribute
    if (/<img\b/i.test(line) && !/\balt\s*=/i.test(windowAround(lines, i, 0, 2))) {
      findings.push({
        id: nextId(),
        ruleId: "web.img-missing-alt",
        severity: "major",
        category: "ui.accessibility",
        title: "<img> element missing alt attribute",
        description: "Screen readers announce the raw filename or URL when alt is omitted.",
        file,
        line: i + 1,
        excerpt: trimExcerpt(line),
        suggestion:
          "Add a descriptive alt='...' attribute, or alt='' for purely decorative images.",
      });
    }

    // 3. Clickable non-semantic <div> or <span> without role/keyboard handler
    if (/<(div|span)\b[^>]*\bonClick\s*=/i.test(line)) {
      const ctx = windowAround(lines, i, 0, 2);
      const hasSemantic =
        /\brole\s*=/.test(ctx) && /\bonKeyDown\b|\bonKeyUp\b|\btabIndex\b/.test(ctx);
      if (!hasSemantic) {
        findings.push({
          id: nextId(),
          ruleId: "web.non-semantic-click-handler",
          severity: "major",
          category: "ui.accessibility",
          title: "Clickable <div>/<span> lacks semantic role and keyboard support",
          description:
            "Keyboard-only users and screen readers cannot reliably discover or activate clickable divs.",
          file,
          line: i + 1,
          excerpt: trimExcerpt(line),
          suggestion:
            "Use a native <button type='button'> or add role='button', tabIndex={0}, and onKeyDown.",
        });
      }
    }

    // 4. Tiny inline font-size (< 12px)
    const fontMatch = line.match(/font-?size\s*[:=]\s*["']?(\d+(?:\.\d+)?)px/i);
    if (fontMatch) {
      const px = Number(fontMatch[1]);
      if (Number.isFinite(px) && px > 0 && px < 12) {
        findings.push({
          id: nextId(),
          ruleId: "web.tiny-font-size",
          severity: "minor",
          category: "ui.theme-consistency",
          title: `Inline font size (${px}px) is below readable 12px floor`,
          description:
            "Sub-12px body/label text harms legibility, especially for older or low-vision users.",
          file,
          line: i + 1,
          excerpt: trimExcerpt(line),
          suggestion:
            "Increase font size to at least 12px (14–16px for body text) using a theme typography token.",
        });
      }
    }
  }

  return findings;
}

/**
 * Evaluate project-specific custom regex rules against a file.
 */
export function analyzeCustomRules(
  file: string,
  content: string,
  rules: readonly CustomUiRule[],
  nextId: () => string,
): UiAuditFinding[] {
  const findings: UiAuditFinding[] = [];
  if (rules.length === 0) return findings;
  const lines = content.split(/\r?\n/);

  for (const rule of rules) {
    if (rule.extensions && rule.extensions.length > 0) {
      if (!rule.extensions.some((ext) => file.endsWith(ext))) continue;
    }
    const regex = new RegExp(rule.pattern, rule.flags ?? "");
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i]!;
      if (regex.test(line)) {
        findings.push({
          id: nextId(),
          ruleId: rule.id,
          severity: rule.severity,
          category: rule.category,
          title: rule.title,
          description: rule.description ?? rule.title,
          file,
          line: i + 1,
          excerpt: trimExcerpt(line),
          suggestion: rule.suggestion,
        });
      }
    }
  }

  return findings;
}
