#!/usr/bin/env node
/**
 * CI experience regression check: compares baseline vs candidate runs using
 * EVE's compareBuilds engine (including the offline native SwiftUI fixture)
 * and fails non-zero if any tracked metric regresses.
 */
import { compareBuilds } from "../dist/mcp/tools.js";

const result = await compareBuilds({
  builds: [
    { url: "native:fixture:heron", label: "baseline-native-fixture" },
    { url: "native:fixture:heron", label: "candidate-native-fixture" },
  ],
  population_size: 4,
  seed: 42,
  max_steps: 20,
  response_format: "json",
});

const structured = result.structured;
const verdict = structured.verdict ?? "stable";
console.log(JSON.stringify({ verdict, regressions: structured.regressions ?? [], summary: structured.summary }, null, 2));

if (verdict === "regressing") {
  console.error("Experience regression detected by eve_compare_builds!");
  process.exit(1);
}
