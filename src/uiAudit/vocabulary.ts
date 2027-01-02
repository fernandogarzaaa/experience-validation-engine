import { findingCategoryRegistry, registerFindingCategory } from "../core/findingCategories.js";
import { dimensionRegistry, registerDimension } from "../scoring/dimensions.js";
import { UI_AUDIT_CATEGORIES, UI_AUDIT_DIMENSIONS, UI_DIMENSION_FOR_CATEGORY } from "./types.js";

const ALL_SURFACES = ["visual", "textual"] as const;

const DIMENSION_DESCRIPTIONS: Record<(typeof UI_AUDIT_DIMENSIONS)[number], string> = {
  "ui.safetyInvariants":
    "UI safety invariants: approval/destructive controls must never be default-action or auto-focused.",
  "ui.accessibility":
    "Accessibility labels, alt text, keyboard semantics, and minimum interactive touch target sizing.",
  "ui.themeConsistency":
    "Design-token and Dynamic Type compliance (avoiding hardcoded font sizes and raw color literals).",
  "ui.stateCoverage": "User-facing coverage of loading, empty, and error states in async views.",
  "ui.platformParity":
    "Feature, screen, and destination parity across companion platforms (e.g. Mac vs iPhone).",
};

const CATEGORY_DESCRIPTIONS: Record<(typeof UI_AUDIT_CATEGORIES)[number], string> = {
  "ui.safety-invariant": "A violation of a UI approval or destructive-action safety invariant.",
  "ui.accessibility":
    "A missing accessibility label, alt text, semantic role, or undersized touch target.",
  "ui.theme-consistency": "Hardcoded font size or raw color literal bypassing design tokens.",
  "ui.state-coverage": "Async or loading view missing user-visible error or empty state feedback.",
  "ui.platform-parity":
    "A screen, destination, or feature present on one platform but missing on another.",
};

let registered = false;

/** Idempotently register the UI audit dimensions and finding categories. */
export function registerUiAuditVocabulary(): void {
  if (registered) return;
  registered = true;

  for (const id of UI_AUDIT_DIMENSIONS) {
    if (!dimensionRegistry.has(id)) {
      registerDimension({
        id,
        description: DIMENSION_DESCRIPTIONS[id],
        weight: 0,
        appliesTo: ALL_SURFACES,
      });
    }
  }

  for (const id of UI_AUDIT_CATEGORIES) {
    if (!findingCategoryRegistry.has(id)) {
      registerFindingCategory({
        id,
        description: CATEGORY_DESCRIPTIONS[id],
        appliesTo: ALL_SURFACES,
        scoresInto: UI_DIMENSION_FOR_CATEGORY[id],
      });
    }
  }
}
