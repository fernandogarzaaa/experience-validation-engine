#!/usr/bin/env node
/**
 * Ensures compiled dist/ artifacts exist after install (e.g. git-cloned plugin
 * caches where dist/ is gitignored). Runs tsc only when dist/mcp/server.js is
 * missing and tsconfig.build.json is present.
 */
import { existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const serverEntry = join(root, "dist", "mcp", "server.js");
const tsconfig = join(root, "tsconfig.build.json");
const tscBin = join(root, "node_modules", ".bin", process.platform === "win32" ? "tsc.cmd" : "tsc");

if (existsSync(serverEntry)) {
  process.exit(0);
}

if (existsSync(tsconfig) && existsSync(tscBin)) {
  try {
    execFileSync(tscBin, ["-p", tsconfig], { cwd: root, stdio: "inherit" });
  } catch (err) {
    console.error("[eve postinstall] failed to build dist/:", err instanceof Error ? err.message : err);
    process.exit(1);
  }
}
