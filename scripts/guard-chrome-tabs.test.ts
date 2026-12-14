// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildTabContext, buildToolResultRow } from "./lib/chrome-rows-fake.ts";
import { spawnStopGuard } from "./lib/stop-guard-testkit.ts";

const GUARD = path.join(__dirname, "guard-chrome-tabs.mts");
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
	spawnStopGuard(GUARD, {
		dir,
		sid,
		transcript,
		env: { CLAUDE_CODE_ENTRYPOINT: entrypoint },
		payload: {
			hook_event_name: "PostToolUse",
			tool_name: "mcp__claude-in-chrome__tabs_create_mcp",
		},
	});

const stop = (message = "result: done.") =>
	spawnStopGuard(GUARD, {
		dir,
		sid,
		transcript,
		message,
		env: { CLAUDE_CODE_ENTRYPOINT: "cli" },
	});

describe("#4977: a session holding the Chrome tools is told of tabs left open", () => {
	it("refuses the stop while the last tab listing holds a tab, naming it and the way out", async () => {
		writeTranscript(["Done.", buildTabContext([11, PLAN, "Health plan"])]);
		expect(await callChrome()).toBeNull();
		const out = await stop();
		expect(out?.decision).toBe("block");
		expect(out?.reason).toContain(`11 "Health plan" (${PLAN})`);
		expect(out?.reason).toContain("Close each with `tabs_close_mcp`");
		expect(out?.reason).toContain("name it in your reply by title and URL");
	});

	it("passes a tab the reply names by URL, and refuses the one it does not", async () => {
		writeTranscript([
			"Done.",
			buildTabContext([11, PLAN, "Health plan"], [12, DOCS]),
		]);
		await callChrome();
		const partial = await stop(
			`result: plan left open for you: "Health plan" (${PLAN}).`,
		);
		expect(partial?.reason).toContain(DOCS);
		expect(partial?.reason).not.toContain(PLAN);
		expect(
			await stop(`result: left open for you: ${PLAN} and ${DOCS}.`),
		).toBeNull();
	});

	it("keeps passing a tab named once, at a later Stop whose reply does not name it", async () => {
		writeTranscript(["Done.", buildTabContext([11, PLAN, "Health plan"])]);
		await callChrome();
		expect(await stop(`result: left open for you: ${PLAN}`)).toBeNull();
		expect(await stop("result: next thing done.")).toBeNull();
	});

	it("refuses a tab whose URL the reply carries only as the start of a longer one", async () => {
		writeTranscript(["Done.", buildTabContext([14, "https://example.com/"])]);
		await callChrome();
		expect(
			(await stop("result: see https://example.com/docs."))?.reason,
		).toContain("14");
		expect(
			await stop("result: left open for you: https://example.com/."),
		).toBeNull();
	});

	it("refuses a created tab the tally knows no URL for, whatever the reply says", async () => {
		writeTranscript(["Created new tab. Tab ID: 13"]);
		await callChrome();
		expect((await stop("result: left open for you."))?.reason).toContain(
			"13 an untitled tab",
		);
	});
});

describe("what passes", () => {
	it("passes a session that never called a Chrome tool, whatever its transcript holds", async () => {
		writeTranscript(["Done.", buildTabContext([11, PLAN])]);
		expect(await stop()).toBeNull();
	});

	it("passes once every tab is closed", async () => {
		writeTranscript(
			["Done.", buildTabContext([11, PLAN])],
			["Closed tab 11. Group is now empty (auto-removed)."],
		);
		await callChrome();
		expect(await stop()).toBeNull();
	});

	it("passes a print-mode session, which a launcher accounts for", async () => {
		writeTranscript(["Done.", buildTabContext([11, PLAN])]);
		await callChrome("sdk-cli");
		expect(await stop()).toBeNull();
	});
});
