// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { allRegistrations } from "./lib/hook-wiring-testkit.ts";

const CHECKOUT = path.resolve(__dirname, "..");
const CHROME_ONLY = "mcp__claude-in-chrome__.*";

const manifest = JSON.parse(
	fs.readFileSync(path.join(CHECKOUT, "hooks/hooks.json"), "utf8"),
);
const unnarrowed = allRegistrations(manifest).filter((r) => !r.if);

it("ships one always-on PreToolUse entry, two PostToolUse, two PostToolUseFailure and one PostToolBatch", () => {
	const alwaysOn = (event: string) =>
		unnarrowed.filter((r) => r.event === event && r.matcher !== CHROME_ONLY)
			.length;
	expect({
		PreToolUse: alwaysOn("PreToolUse"),
		PostToolUse: alwaysOn("PostToolUse"),
		PostToolUseFailure: alwaysOn("PostToolUseFailure"),
		PostToolBatch: alwaysOn("PostToolBatch"),
	}).toEqual({
		PreToolUse: 1,
		PostToolUse: 2,
		PostToolUseFailure: 2,
		PostToolBatch: 1,
	});
});

// #4977
it("runs only the Chrome tab guard on a Chrome tool call alone", () => {
	expect(
		unnarrowed
			.filter((r) => r.matcher === CHROME_ONLY)
			.map((r) => [r.event, r.command.match(/scripts\/[\w-]+\.\w+/)?.[0]]),
	).toEqual([["PostToolUse", "scripts/guard-chrome-tabs.mts"]]);
});
