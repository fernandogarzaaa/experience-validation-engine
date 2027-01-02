export type { ScoreDimensionEntry } from "../core/registry.js";
export { dimensionRegistry, dimensionsFor, registerDimension } from "./dimensions.js";
export type { ScoringInput } from "./scorer.js";
export { computeScores } from "./scorer.js";
export {
  computeScoreUncertainty,
  type ScoreCalibrationStatus,
  type ScoreUncertainty,
} from "./uncertainty.js";
