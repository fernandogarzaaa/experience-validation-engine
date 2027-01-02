/**
 * Score calibration & uncertainty metadata.
 *
 * Prevents EVE scores from implying false precision: every aggregate score
 * carries an explicit Wilson-style interval over its finite evidence sample
 * plus a calibration status tag.
 */

export type ScoreCalibrationStatus = "uncalibrated-heuristic" | "empirical-calibrated";

export interface ScoreUncertainty {
  readonly pointEstimate: number;
  readonly lower: number;
  readonly upper: number;
  readonly confidenceLevel: number;
  readonly sampleSize: number;
  readonly calibrationStatus: ScoreCalibrationStatus;
  readonly note: string;
}

/**
 * Compute a conservative 95% Wilson-interval bound on a 0..100 score given
 * the number of independent checks/files/observations that produced it.
 */
export function computeScoreUncertainty(
  score: number,
  sampleSize: number,
  calibrationStatus: ScoreCalibrationStatus = "uncalibrated-heuristic",
): ScoreUncertainty {
  const clamped = Math.max(0, Math.min(100, Math.round(score)));
  const n = Math.max(1, Math.round(sampleSize));
  const p = clamped / 100;
  const z = 1.96; // 95% nominal interval
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const center = (p + z2 / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p) + z2 / (4 * n)) / n)) / denom;

  const lower = Math.max(0, Math.round((center - half) * 100));
  const upper = Math.min(100, Math.round((center + half) * 100));

  const note =
    calibrationStatus === "empirical-calibrated"
      ? `Calibrated 95% interval over n=${n} observations.`
      : `Uncalibrated heuristic interval over n=${n} check(s)/file(s); use for relative triage and regression tracking, not population inference.`;

  return {
    pointEstimate: clamped,
    lower: Math.min(lower, clamped),
    upper: Math.max(upper, clamped),
    confidenceLevel: 0.95,
    sampleSize: n,
    calibrationStatus,
    note,
  };
}
