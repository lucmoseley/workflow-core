// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { assertPin } from "./lib/call-cost-harness.js";
import {
	type CostFixture,
	defineCostFixture,
} from "./lib/hook-cost-testkit.ts";
import { keptSpawn } from "./lib/kept-spawn.js";

const ENTRY = path.join(__dirname, "guard-chrome-tabs.mts");
const PRELOAD = path.join(__dirname, "lib/fixtures/list-loads-preload.mjs");

const costFixture = defineCostFixture();

let fx: CostFixture;

beforeEach(() => {
	fx = costFixture("chrome-tabs-cost-");
});

afterEach(() => {
	fs.rmSync(fx.dir, { recursive: true, force: true });
});

const PIN = {
	deny: {
		"lib/chrome-child-store.js": "#8542",
		"lib/chrome-child.js": "#8542",
		"lib/chrome-session-tabs.mts": "#8542",
		"lib/chrome-windows.mts": "#8542",
		"lib/session-transcript.js": "#8542",
	},
	// measured 143804, plus 25%, #8542
	maxBytes: 180_000,
};

const readLoads = (log: string) => {
	const lines = fs
		.readFileSync(log, "utf8")
		.trimEnd()
		.split("\n")
		.map((l): { kind: string; value: string } => JSON.parse(l));
	const pick = (kind: string) =>
		lines.filter((l) => l.kind === kind).map((l) => l.value);
	return {
		modules: pick("module").map((url) =>
			path.relative(__dirname, fileURLToPath(url)),
		),
		children: pick("child"),
	};
};

const weigh = (modules: string[]) => {
	const sizes = Object.fromEntries(
		modules.map((m) => [m, fs.statSync(path.join(__dirname, m)).size]),
	);
	const bytes = Object.values(sizes).reduce((sum, n) => sum + n, 0);
	return { modules, sizes, bytes };
};

describe("guard-chrome-tabs.mts's per-call cost (#8542)", () => {
	it("keeps a Chrome tool call under PostToolUse within its load pin, and starts nothing", () => {
		const log = path.join(fx.dir, "loads.jsonl");
		const r = keptSpawn("fd").spawnSync(
			process.execPath,
			["--import", PRELOAD, ENTRY],
			{
				cwd: fx.repo,
				encoding: "utf8",
				env: {
					...fx.env,
					CLAUDE_CODE_ENTRYPOINT: "cli",
					LIST_LOADS_LOG: log,
				},
				input: JSON.stringify({
					session_id: "sess-8542",
					transcript_path: path.join(fx.dir, "home", "transcript.jsonl"),
					cwd: fx.repo,
					hook_event_name: "PostToolUse",
					tool_name: "mcp__claude-in-chrome__tabs_create_mcp",
					tool_input: {},
				}),
			},
		);
		expect(r).toMatchObject({ status: 0, stdout: "", stderr: "" });
		const { modules, children } = readLoads(log);
		expect(modules).toContain("guard-chrome-tabs.mts");
		assertPin(weigh(modules), PIN);
		expect(children).toEqual([]);
	});
});
