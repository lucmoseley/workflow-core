// @vitest-environment node
import path from "node:path";
import { describe, expect, it } from "vitest";
import { keptSpawn } from "../lib/kept-spawn.js";

const PRELOAD = path.join(import.meta.dirname, "preload.js");

const depthSeen = (depth: string | undefined) => {
	const env: NodeJS.ProcessEnv = { ...process.env };
	delete env.WFC_GUARD_SHARE_OUT;
	delete env.WFC_GUARD_SHARE_DEPTH;
	if (depth !== undefined) env.WFC_GUARD_SHARE_DEPTH = depth;
	return keptSpawn("boundary")
		.spawnSync(
			process.execPath,
			["-r", PRELOAD, "-p", "process.env.WFC_GUARD_SHARE_DEPTH"],
			{ env, encoding: "utf8" },
		)
		.stdout.trim();
};

describe("the guard-share preload's depth (#7386)", () => {
	it.each([
		["unset", undefined, "1"],
		["garbled", "deep", "1"],
		["at 1", "1", "2"],
	])("counts on from %s", (_, depth, seen) => {
		expect(depthSeen(depth)).toBe(seen);
	});
});
