/**
 * EVE MCP server (`eve-mcp-server`).
 *
 * Exposes the Experience Validation Engine as Model Context Protocol tools so
 * it can be driven from any MCP-capable AI client — Claude Desktop, Claude
 * Code, Codex, Cursor, Windsurf, VS Code, and others. Uses the stdio transport
 * (the client launches this as a subprocess), so nothing is ever written to
 * stdout except the MCP protocol itself; diagnostics go to stderr.
 *
 * Run directly with `eve-mcp` (see bin/eve-mcp.js) or `node dist/mcp/server.js`.
 */

import { createRequire } from "node:module";
import { McpServer } from "@modelcontextprotocol/server";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { registerComputerUseTools } from "./computerUseTools.js";

import {
  type ApplicationMapInput,
  ApplicationMapSchema,
  type BenchmarkInput,
  BenchmarkSchema,
  type CalibrateInput,
  CalibrateSchema,
  type CompareBuildsInput,
  CompareBuildsSchema,
  type DoctorInput,
  DoctorSchema,
  type EvaluateConversationInput,
  EvaluateConversationSchema,
  type EveBenchInput,
  EveBenchSchema,
  type ExperienceGateInput,
  ExperienceGateSchema,
  type GetReportInput,
  GetReportSchema,
  type ListInput,
  ListSchema,
  type McpEvalInput,
  McpEvalSchema,
  type MultimodalScanInput,
  MultimodalScanSchema,
  type ReadArtifactInput,
  ReadArtifactSchema,
  ResponseFormat,
  type RunSessionInput,
  RunSessionSchema,
  type RunUsabilityStudyInput,
  RunUsabilityStudySchema,
  type TwinSessionInput,
  TwinSessionSchema,
  type UiAuditInput,
  UiAuditSchema,
} from "./schemas.js";
import {
  compareBuilds,
  getReport,
  listCulturesTool,
  listPersonasTool,
  listProfessionsTool,
  runApplicationMap,
  runBenchmark,
  runCalibrate,
  runDoctorTool,
  runEvaluateConversation,
  runEveBenchTool,
  runExperienceGateTool,
  runMcpEvalTool,
  runMultimodalScan,
  runPredictUX,
  runProductReport,
  runReadArtifact,
  runSession,
  runTwinSessionTool,
  runUiAuditTool,
  runUsabilityStudy,
  runUserStudy,
  ToolInputError,
  type ToolOutput,
} from "./tools.js";

const require = createRequire(import.meta.url);
const pkg = require("../../package.json") as { version: string };

const READ_ONLY = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;

/** Render a tool output in the requested format as an MCP tool result. */
function respond(output: ToolOutput, format: ResponseFormat) {
  const text =
    format === ResponseFormat.JSON ? JSON.stringify(output.structured, null, 2) : output.markdown;
  return { content: [{ type: "text" as const, text }] };
}

/** Turn any thrown error into an actionable MCP tool error result. */
function fail(error: unknown) {
  if (error instanceof ToolInputError) {
    return {
      isError: true,
      content: [{ type: "text" as const, text: `[INVALID_INPUT] ${error.message}` }],
    };
  }
  const detail = error instanceof Error ? error.message : String(error);
  return {
    isError: true,
    content: [
      {
        type: "text" as const,
        text: `[EXECUTION_ERROR] EVE error: ${detail}. Hint: call eve_doctor to verify local surfaces or check input paths.`,
      },
    ],
  };
}

export function createServer(): McpServer {
  const server = new McpServer({
    name: "eve-mcp-server",
    version: pkg.version,
  });

  server.registerTool(
    "eve_run_session",
    {
      title: "Run an EVE experience-validation session",
      description:
        "Simulate a realistic human (a persona with reading speed, memory, " +
        "emotions and patience) using a web app through a browser, then return " +
        "an evidence-backed experience report: an overall score (0-100), " +
        "severity-ranked findings, the outcome (goal achieved / abandoned / " +
        "budget exhausted), and first-person journal highlights explaining why " +
        "the user reacted as they did. Use `mock:` as the URL for an offline " +
        "demo that needs no browser. The full report.html/md/json is written to " +
        "output_dir; read it back with eve_get_report. This is experience/UX " +
        "validation, not functional or unit testing.",
      inputSchema: RunSessionSchema.shape,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async (input: RunSessionInput) => {
      try {
        return respond(await runSession(input), input.response_format);
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    "eve_run_usability_study",
    {
      title: "Run a population usability study",
      description:
        "Simulate a whole population of varied operators (different personas, " +
        "confidence, patience, professions, cultures) against the same app and " +
        "aggregate the results into a statistical usability study: success and " +
        "drop-off rates, confidence/frustration/trust distributions, a " +
        "task-completion histogram, a navigation heatmap, the expected user " +
        "segments, and the findings most humans hit. This is what you run before " +
        "shipping to answer 'how will the distribution of real users fare?' — " +
        "the population analogue of eve_run_session. Offline with `mock:`. Set " +
        "output_dir to also write the full research dataset (JSON/CSV/Markdown).",
      inputSchema: RunUsabilityStudySchema.shape,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async (input: RunUsabilityStudyInput) => {
      try {
        return respond(await runUsabilityStudy(input), input.response_format);
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    "eve_run_user_study",
    {
      title: "Run an AI-moderated user study",
      description:
        "Run a full autonomous user study: simulate a population, then convene a " +
        "panel of specialist AI researchers — UX Researcher, Interaction " +
        "Designer, Accessibility Specialist, QA Engineer, Behavioral " +
        "Psychologist, and Product Manager — who each file an independent report, " +
        "and a moderator who synthesizes them into an executive report with a " +
        "release verdict (ship / ship-with-fixes / do-not-ship), the panel's " +
        "consensus and conflicts, and a prioritized recommendation list. Use this " +
        "when you want a decision and a rationale, not just raw numbers. Offline " +
        "with `mock:`. Same inputs as eve_run_usability_study; set output_dir to " +
        "also write the study dataset and the moderated report.",
      inputSchema: RunUsabilityStudySchema.shape,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async (input: RunUsabilityStudyInput) => {
      try {
        return respond(await runUserStudy(input), input.response_format);
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    "eve_predict_ux",
    {
      title: "Heuristic simulation estimates (not population inference)",
      description:
        "Run a population, then produce heuristic simulation estimates: " +
        "abandonment/confusion/onboarding/accessibility simulation ranges " +
        "(Wilson intervals over the simulation sample only — NOT real-user " +
        "confidence intervals), a heuristic support-contact scenario score, " +
        "and confusion-risk indices per screen. Simulated operators are not " +
        "a random sample of real users: no population inference is claimed. " +
        "Use to triage where simulated users struggle before you ship. " +
        "Offline with `mock:`.",
      inputSchema: RunUsabilityStudySchema.shape,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async (input: RunUsabilityStudyInput) => {
      try {
        return respond(await runPredictUX(input), input.response_format);
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    "eve_product_report",
    {
      title: "Infer product intelligence",
      description:
        "Run a population, then infer product-level intelligence from how it " +
        "behaved — the user personas the population reveals, the business goals " +
        "its traffic serves, the critical workflows people traverse, feature " +
        "importance, high-friction pages, and the causes of drop-off. Produces " +
        "product insight, not just UX findings, so a PM or founder can see what " +
        "the product is for and where it leaks. Offline with `mock:`. Same inputs " +
        "as eve_run_usability_study.",
      inputSchema: RunUsabilityStudySchema.shape,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async (input: RunUsabilityStudyInput) => {
      try {
        return respond(await runProductReport(input), input.response_format);
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    "eve_multimodal_scan",
    {
      title: "Scan an app's multimodal perception",
      description:
        "Explore an app and analyze its perception beyond text: icons, charts, " +
        "media, loading states, toasts/notifications, text-in-images, and (with " +
        "real screenshots) animation. Surfaces perception risks — unlabeled " +
        "icons/charts/images that are ambiguous to humans and invisible to " +
        "screen readers. Stays within the human-perception boundary (no source " +
        "inspection). Offline with `mock:`.",
      inputSchema: MultimodalScanSchema.shape,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async (input: MultimodalScanInput) => {
      try {
        return respond(await runMultimodalScan(input), input.response_format);
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    "eve_read_artifact",
    {
      title: "Read a digital output like a human",
      description:
        "Put a simulated reader in front of something software *produced* " +
        "rather than something it does: a report, a slide deck, an analytics " +
        "or CSV export, a `--help` screen, a terminal transcript or CI log, an " +
        "API payload, a README. Reports what the reader understood and what " +
        "got in the way — terms used before they were defined, figures with no " +
        "caption, numbers with no baseline, slides too dense to read at slide " +
        "pace, an ending that never says what to do. Genuinely persona-relative " +
        "(a specialist keeps a dense passage a first-time reader loses) and " +
        "deterministic for a fixed seed. Reads files, http(s) URLs, or stdin.",
      inputSchema: ReadArtifactSchema.shape,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async (input: ReadArtifactInput) => {
      try {
        return respond(await runReadArtifact(input), input.response_format);
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    "eve_evaluate_conversation",
    {
      title: "Evaluate a conversational interface",
      description:
        "Put a simulated person in front of something that answers back — a " +
        "support bot, an LLM copilot, a voice assistant, an in-product 'ask " +
        "me anything'. Reports what it understood and what it missed: replies " +
        "that answered a different question without saying so, how many times " +
        "the person had to rephrase, whether it ever admitted being lost, " +
        "whether there was any route to a human, and how long they waited. " +
        "The operator rephrases and gives up the way a real person does, so " +
        "the outcome distinguishes a conversation that resolved from one they " +
        "walked away from. Works offline against `mock:`.",
      inputSchema: EvaluateConversationSchema.shape,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async (input: EvaluateConversationInput) => {
      try {
        return respond(await runEvaluateConversation(input), input.response_format);
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    "eve_calibrate",
    {
      title: "Calibrate EVE against a human study",
      description:
        "Import anonymized human usability traces from a JSON file, run a " +
        "matching EVE population, and score how realistic the simulation is: a " +
        "0–100 similarity score plus behavior, navigation, and timing similarity, " +
        "a friction-location correlation, and frustration/confidence alignment. " +
        "Low dimensions reveal where EVE and real humans diverge — the next place " +
        "to tune. The file is { task?, traces: [{ completed, path, steps?, " +
        "frustration?, confidence?, abandonedOn? }, ...] }.",
      inputSchema: CalibrateSchema.shape,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async (input: CalibrateInput) => {
      try {
        return respond(await runCalibrate(input), input.response_format);
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    "eve_twin_session",
    {
      title: "Run a session as a persistent digital twin",
      description:
        "Run one session as a named, persistent digital twin — a user model that " +
        "evolves across sessions. On first use (provide `name` and " +
        "`base_persona`) the twin is created; thereafter it is loaded from " +
        "`twin_file`, remembers the apps it has used, grows more expert, and its " +
        "confidence baseline drifts toward its lived experience. Call repeatedly " +
        "with the same twin_file/twin_id to watch it evolve (e.g. get faster on a " +
        "familiar app). Offline with `mock:`.",
      inputSchema: TwinSessionSchema.shape,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async (input: TwinSessionInput) => {
      try {
        return respond(await runTwinSessionTool(input), input.response_format);
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    "eve_application_map",
    {
      title: "Autonomously map an application",
      description:
        "Given only a URL, explore the app with several curious operators and " +
        "reconstruct a complete application map from what they perceived — the " +
        "screens and their inferred purpose, the navigation graph (as a Mermaid " +
        "diagram), the information architecture, entry points, hubs, dead-ends, " +
        "and affordances no operator got to exercise (candidate hidden / edge " +
        "functionality). No predefined workflows and no app source — perception " +
        "only. Offline with `mock:`.",
      inputSchema: ApplicationMapSchema.shape,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async (input: ApplicationMapInput) => {
      try {
        return respond(await runApplicationMap(input), input.response_format);
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    "eve_compare_builds",
    {
      title: "Compare experience across builds",
      description:
        "Run a usability study on each of several builds (ordered oldest to " +
        "newest) and analyze the experience trend across them — detecting which " +
        "metrics improved, regressed, or held steady (success rate, drop-off, " +
        "overall score, confidence, frustration, trust, effort). This is " +
        "continuous UX regression: catch an experience regression between builds " +
        "even when functional tests stay green. Use `mock:` builds offline.",
      inputSchema: CompareBuildsSchema.shape,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async (input: CompareBuildsInput) => {
      try {
        return respond(await compareBuilds(input), input.response_format);
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    "eve_list_personas",
    {
      title: "List EVE personas",
      description:
        "List the built-in personas that eve_run_session can simulate " +
        "(e.g. first-time-user, impatient-user, power-user, elderly-user, " +
        "accessibility-user), each with a description of who they model.",
      inputSchema: ListSchema.shape,
      annotations: READ_ONLY,
    },
    async (input: ListInput) => respond(listPersonasTool(), input.response_format),
  );

  server.registerTool(
    "eve_list_professions",
    {
      title: "List EVE professional overlays",
      description:
        "List the professional overlays (doctor, accountant, lawyer, designer, " +
        "…) that can be layered onto a persona via eve_run_session's " +
        "`profession` argument to add domain vocabulary and workflow priorities.",
      inputSchema: ListSchema.shape,
      annotations: READ_ONLY,
    },
    async (input: ListInput) => respond(listProfessionsTool(), input.response_format),
  );

  server.registerTool(
    "eve_list_cultures",
    {
      title: "List EVE cultural profiles",
      description:
        "List the cultural profiles / locales (en-US, de-DE, ja-JP, ar-SA, …) " +
        "that can be applied via eve_run_session's `culture` argument, affecting " +
        "reading direction, formats, and expectations.",
      inputSchema: ListSchema.shape,
      annotations: READ_ONLY,
    },
    async (input: ListInput) => respond(listCulturesTool(), input.response_format),
  );

  server.registerTool(
    "eve_bench",
    {
      title: "Run the EVE Bench scorecard",
      description:
        "Run the formal EVE Bench platform: a suite of known-quality reference " +
        "apps put through the full cognitive simulation, producing a multi-" +
        "dimensional scorecard per case — task success, overall experience, " +
        "frustration, trust, cognitive load, expectation alignment, and " +
        "learnability — plus an overall score and a construct-validity check " +
        "(excellent > average > bad). Richer than eve_benchmark; runs offline.",
      inputSchema: EveBenchSchema.shape,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (input: EveBenchInput) => {
      try {
        return respond(await runEveBenchTool(input), input.response_format);
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    "eve_benchmark",
    {
      title: "Validate EVE against benchmark apps",
      description:
        "Run EVE against known-good and known-bad reference apps and check that " +
        "it ranks them correctly (excellent > average > bad). A construct-" +
        "validity gate for the instrument itself; runs fully offline.",
      inputSchema: BenchmarkSchema.shape,
      annotations: READ_ONLY,
    },
    async (input: BenchmarkInput) => {
      try {
        return respond(await runBenchmark(input), input.response_format);
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    "eve_get_report",
    {
      title: "Read a full EVE report",
      description:
        "Read back the full report a prior eve_run_session wrote to disk — the " +
        "complete markdown report (executive summary, scored dimensions with " +
        "evidence, findings, emotional timeline, session journal) or the full " +
        "JSON. Use this when the run summary isn't enough detail.",
      inputSchema: GetReportSchema.shape,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (input: GetReportInput) => {
      try {
        const output = await getReport(input);
        return { content: [{ type: "text" as const, text: output.markdown }] };
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    "eve_ui_audit",
    {
      title: "Audit a UI codebase for UX, accessibility, theme & safety invariants",
      description:
        "Statically and deterministically audit SwiftUI (.swift) or Web (.tsx/.jsx/.html/.vue/.svelte) " +
        "UI source trees for approval/destructive button safety (no defaultAction or autoFocus on approvals), " +
        "Dynamic Type & theme-token compliance, accessibility labels & minimum touch targets, async error/empty " +
        "state coverage, custom regex rules, and optional cross-platform parity (e.g. Mac vs iPhone). " +
        "Returns dimension scores, exact file:line findings, and prioritized actionable fixes.",
      inputSchema: UiAuditSchema.shape,
      annotations: READ_ONLY,
    },
    async (input: UiAuditInput) => {
      try {
        return respond(await runUiAuditTool(input), input.response_format);
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    "eve_gate",
    {
      title: "Run a multi-check EVE experience gate",
      description:
        "Execute a declarative suite of EVE experience checks (ui-audit, session, read, mcp-eval) " +
        "against configurable pass/fail thresholds (min_score, max_critical, max_major, require_goal_achieved) " +
        "and return a single passed verdict plus deduplicated, severity-ranked actionable fixes for coding agents.",
      inputSchema: ExperienceGateSchema.shape,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async (input: ExperienceGateInput) => {
      try {
        return respond(await runExperienceGateTool(input), input.response_format);
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    "eve_mcp_eval",
    {
      title: "Evaluate an MCP server (schema, conformance & seeded fuzzing)",
      description:
        "Connect to an MCP server (stdio command or HTTP URL) and run EVE's deterministic tier-1 " +
        "oracles: tool schema quality, protocol conformance, and seeded adversarial input fuzzing. " +
        "Returns dimension scores and evidence-backed findings.",
      inputSchema: McpEvalSchema.shape,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async (input: McpEvalInput) => {
      try {
        return respond(await runMcpEvalTool(input), input.response_format);
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    "eve_doctor",
    {
      title: "Check local EVE surface readiness",
      description:
        "Inspect which browser and non-browser surfaces (Playwright, Puppeteer, Selenium, Rune, " +
        "CLI, MCP, document, mock) are installed and ready on this machine before running sessions.",
      inputSchema: DoctorSchema.shape,
      annotations: READ_ONLY,
    },
    async (input: DoctorInput) => {
      try {
        return respond(await runDoctorTool(input), input.response_format);
      } catch (error) {
        return fail(error);
      }
    },
  );

  registerComputerUseTools(server);

  return server;
}

/** Start the server over stdio. */
/**
 * Usage text for `eve-mcp --help`. The server itself speaks only MCP over
 * stdio, so a bare `--help`/`-h` must be answered here instead of starting
 * the transport (which would wait on stdin forever).
 */
export function mcpHelpText(): string {
  return [
    'eve-mcp — EVE as a Model Context Protocol server ("AI that experiences software like a human")',
    "",
    "Usage:",
    "  eve-mcp                  Start the MCP server on stdio (launched by your MCP client)",
    "  eve-mcp --help           Show this help",
    "",
    "The server exposes 18 tools over the stdio transport:",
    "  eve_run_session          Run a simulated-human session against a URL",
    "  eve_run_usability_study  Run a population usability study (many operators)",
    "  eve_run_user_study       Run an AI-moderated user study",
    "  eve_predict_ux           Predict UX outcomes without running a session",
    "  eve_product_report       Infer product intelligence from population behavior",
    "  eve_multimodal_scan      Scan a page for visual/accessibility issues",
    "  eve_read_artifact        Read a document like a simulated human",
    "  eve_evaluate_conversation Evaluate a conversational agent",
    "  eve_calibrate            Calibration substrate tooling",
    "  eve_twin_session         Run a digital-twin session",
    "  eve_application_map      Map an application's workflow graph",
    "  eve_compare_builds       Compare experience across builds",
    "  eve_list_personas        List built-in personas",
    "  eve_list_professions     List professional overlays",
    "  eve_list_cultures        List cultural profiles",
    "  eve_bench                Run the EVE Bench scorecard",
    "  eve_benchmark            Validate EVE against benchmark apps",
    "  eve_get_report           Fetch a finished session report",
    "  eve_ui_audit             Audit SwiftUI/Web UIs for UX, a11y, theme & safety invariants",
    "  eve_gate                 Run a multi-check experience gate with actionable fixes",
    "  eve_mcp_eval             Evaluate an MCP server (schema, conformance, fuzzing)",
    "  eve_doctor               Check which EVE surfaces are ready on this machine",
    "",
    "Configure your MCP client to launch `eve-mcp` (or `node bin/eve-mcp.js`)",
    "as a stdio server. Nothing is written to stdout except the MCP protocol;",
    "diagnostics go to stderr.",
    "",
  ].join("\n");
}

export async function main(): Promise<void> {
  if (process.argv.slice(2).some((a) => a === "--help" || a === "-h")) {
    process.stdout.write(mcpHelpText());
    return;
  }
  const server = createServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  process.stderr.write(`eve-mcp-server ${pkg.version} ready (stdio)\n`);
}
