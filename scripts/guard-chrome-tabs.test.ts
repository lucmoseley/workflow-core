// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildTabContext, buildToolResultRow } from "./lib/chrome-rows-fake.ts";
import { readStopGuardBlock } from "./lib/stop-guard-testkit.ts";

const GUARD = path.join(__dirname, "guard-chrome-tabs.js");
const PLAN = "https://claude.ai/artifact/plan";
const DOCS = "https://example.com/docs";

let dir = "";
let sid = "";
let transcript = "";

beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "chrome-tabs-"));
	sid = `s-${path.basename(dir)}`;
	transcript = path.join(dir, "session.jsonl");
});

afterEach(() => {
	fs.rmSync(dir, { recursive: true, force: true });
});

const writeTranscript = (...results: string[][]) =>
	fs.writeFileSync(
		transcript,
		`${results.map((texts) => JSON.stringify(buildToolResultRow(...texts))).join("\n")}\n`,
	);

const callChrome = (entrypoint = "cli") =>
	readStopGuardBlock(GUARD, {
		dir,
		sid,
		transcript,
		env: { CLAUDE_CODE_ENTRYPOINT: entrypoint },
		payload: {
			hook_event_name: "PostToolUse",
			tool_name: "mcp__claude-in-chrome__tabs_create_mcp",
		},
	});

const stop = () =>
	readStopGuardBlock(GUARD, {
		dir,
		sid,
		transcript,
		message: "result: done.",
		env: { CLAUDE_CODE_ENTRYPOINT: "cli" },
	});

describe("#4977: a session holding the Chrome tools is told of tabs left open", () => {
	it("refuses the stop while the last tab listing holds a tab, naming it", () => {
		writeTranscript(["Done.", buildTabContext([11, PLAN, "Health plan"])]);
		expect(callChrome()).toBeNull();
		const out = stop();
		expect(out?.decision).toBe("block");
		expect(out?.reason).toContain(`11 "Health plan" (${PLAN})`);
	});

	it("lets the same tabs stand once told, and refuses again when the set changes", () => {
		writeTranscript(["Done.", buildTabContext([11, PLAN, "Health plan"])]);
		callChrome();
		expect(stop()?.decision).toBe("block");
		expect(stop()).toBeNull();
		writeTranscript([
			"Done.",
			buildTabContext([11, PLAN, "Health plan"], [12, DOCS]),
		]);
		expect(stop()?.reason).toContain(DOCS);
	});
});

describe("what passes", () => {
	it("passes a session that never called a Chrome tool, whatever its transcript holds", () => {
		writeTranscript(["Done.", buildTabContext([11, PLAN])]);
		expect(stop()).toBeNull();
	});

	it("passes once every tab is closed", () => {
		writeTranscript(
			["Done.", buildTabContext([11, PLAN])],
			["Closed tab 11. Group is now empty (auto-removed)."],
		);
		callChrome();
		expect(stop()).toBeNull();
	});

	it("passes a print-mode session, which a launcher accounts for", () => {
		writeTranscript(["Done.", buildTabContext([11, PLAN])]);
		callChrome("sdk-cli");
		expect(stop()).toBeNull();
	});
});
