// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readCensus } from "./chrome-child-census.js";
import { buildTabContext, buildToolResultRow } from "./chrome-rows-fake.ts";
import { fullGc } from "./full-gc.mts";

const SESSIONS = 40;
const LONG = 256 * 1024;
const MB = 1024 * 1024;

let dir = "";

beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "chrome-census-heap-"));
	vi.stubEnv("CLAUDE_PROJECT_DIR", dir);
});

afterEach(() => {
	vi.unstubAllEnvs();
	fs.rmSync(dir, { recursive: true, force: true });
});

interface Padding {
	firstLine?: number;
	tabContext?: number;
}

const buildRows = (
	sessionId: string,
	{ firstLine = 0, tabContext = 0 }: Padding,
) => [
	{
		type: "user",
		sessionId,
		entrypoint: "sdk-cli",
		message: { content: "x".repeat(firstLine) },
	},
	{
		type: "assistant",
		sessionId,
		message: {
			content: [
				{ type: "tool_use", name: "mcp__claude-in-chrome__tabs_context_mcp" },
			],
		},
	},
	{
		...buildToolResultRow(
			buildTabContext([
				7,
				"https://a.example/a-long-address",
				"A page with a long title",
			]).replace("Tab Context:", `Tab Context:\n${"x".repeat(tabContext)}`),
		),
		sessionId,
	},
];

const useSeat = (name: string, padding: Padding) => {
	const seat = path.join(dir, name);
	const slug = path.join(seat, "projects", "-repo");
	fs.mkdirSync(slug, { recursive: true });
	for (let i = 0; i < SESSIONS; i++) {
		const id = `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
		fs.writeFileSync(
			path.join(slug, `${id}.jsonl`),
			buildRows(id, padding)
				.map((row) => `${JSON.stringify(row)}\n`)
				.join(""),
		);
	}
	for (const variable of [
		"CLAUDE_CONFIG_DIR",
		"WFC_CLAUDE_CONFIG_A",
		"WFC_CLAUDE_CONFIG_B",
		"WFC_CLAUDE_CONFIG_C",
	])
		vi.stubEnv(variable, seat);
};

const readHeapUsed = () => {
	fullGc();
	return process.memoryUsage().heapUsed;
};

const measureKept = async (name: string, padding: Padding) => {
	useSeat(name, padding);
	const before = readHeapUsed();
	const census = await readCensus(0);
	const kept = readHeapUsed() - before;
	expect(census.children).toHaveLength(SESSIONS);
	expect(census.children.flatMap((c) => c.left)).toHaveLength(SESSIONS);
	return kept;
};

describe("the memory a census keeps", () => {
	it.each<[string, Padding]>([
		["first line", { firstLine: LONG }],
		["tab list's own text", { tabContext: LONG }],
	])(
		"does not grow with the length of each transcript's %s",
		async (_, padding) => {
			await measureKept("warm-up", {});
			const short = await measureKept("short", {});
			const long = await measureKept("long", padding);
			expect(long - short).toBeLessThan(MB);
		},
	);
});
