// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildAuthStatusBranch } from "./lib/auth-status-fake.ts";
import {
	buildOverflowJobEnv,
	childDirFixture,
	chrome,
	dir,
	eventsLog,
	hasLaunched,
	OVERFLOW_REFUSAL,
	oneLine,
	prompt,
	readRecords,
	run,
	seat,
	store,
	writeTurns,
} from "./lib/claude-child-testkit.ts";
import { writeFakeBin } from "./lib/fake-bin.ts";
import { buildResultRow } from "./lib/headless-run-fake.ts";
import { shellQuote } from "./lib/sh-quote.mts";

childDirFixture();

describe("chrome", () => {
	it("refuses on an overflow job's seat with no login, naming the seat and why the job's key cannot stand in (#6831)", () => {
		writeTurns([[buildResultRow()]]);
		const r = chrome(buildOverflowJobEnv());
		expect(r.status).toBe(1);
		expect(r.stderr).toMatch(OVERFLOW_REFUSAL);
		expect(r.stderr).toContain("keeps --chrome off on an API key");
		expect(r.stderr).not.toContain("the seat is not logged in");
		expect(hasLaunched()).toBe(false);
	});

	it("says the seat is not logged in off an overflow job", () => {
		const r = chrome({ WFC_FAKE_AUTH_NO_LOGIN: "1" });
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("the seat is not logged in");
		expect(hasLaunched()).toBe(false);
	});

	it("says so where the child cannot start", () => {
		const vanishing = path.join(dir, "vanishing");
		fs.writeFileSync(
			vanishing,
			`#!/bin/bash\nif [ "$1" = "auth" ]; then rm -- "$0"; fi\n${buildAuthStatusBranch()}\n`,
			{ mode: 0o755 },
		);
		const r = chrome({ WFC_CLAUDE_BIN: vanishing });
		expect(r.status).toBe(1);
		const row = oneLine(r);
		expect(row.subtype).toBe("launcher_failed");
		expect(row.notes[0]).toMatch(/^claude-child: the child did not finish/);
		expect(r.stderr).toContain(row.notes[0]);
		expect(readRecords()).toEqual([]);
	});

	it("prints one line and starts no child where the store cannot be written", () => {
		writeTurns([[buildResultRow()]]);
		fs.writeFileSync(store(), "not a directory");
		const r = chrome();
		expect(r.status).toBe(1);
		const row = oneLine(r);
		expect(row.subtype).toBe("launcher_failed");
		expect(row.notes[0]).toMatch(
			/^claude-child: could not take this machine's Chrome turn/,
		);
		expect(fs.existsSync(eventsLog())).toBe(false);
	});

	it("prints one line and starts no child where the record cannot be written", () => {
		writeTurns([[buildResultRow()]]);
		const r = chrome({
			WFC_POWERSHELL: writeFakeBin(
				path.join(dir, "store-breaker"),
				"powershell",
				`rm -rf ${shellQuote(store())}; touch ${shellQuote(store())}; echo '{"processes":2,"windows":[]}'`,
			),
		});
		expect(r.status).toBe(1);
		const row = oneLine(r);
		expect(row.subtype).toBe("launcher_failed");
		expect(row.notes).toContainEqual(
			expect.stringMatching(
				/^claude-child: could not write the child's record/,
			),
		);
		expect(fs.existsSync(eventsLog())).toBe(false);
	});

	it.each([
		["seven pages", ["--pages", "7"], "at most 6"],
		["no pages", ["--pages", "0"], "from 1 to 6"],
		["a page count that is not a number", ["--pages", "two"], "from 1 to 6"],
	])("refuses %s, launching nothing", (_, pages, says) => {
		const r = run([
			"chrome",
			"--config-dir",
			seat,
			...pages,
			"--prompt-file",
			prompt(),
		]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(says);
		expect(r.stderr).toContain("usage: node");
		expect(hasLaunched()).toBe(false);
	});

	it("refuses a schema that is no JSON object, launching nothing", () => {
		const r = chrome({}, ["--schema", "[1]"]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("--schema is the answer's JSON schema");
		expect(hasLaunched()).toBe(false);
	});

	it("refuses a missing prompt file, launching nothing", () => {
		const r = run([
			"chrome",
			"--config-dir",
			seat,
			"--pages",
			"1",
			"--prompt-file",
			path.join(dir, "nope.md"),
		]);
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("could not read the prompt file");
		expect(hasLaunched()).toBe(false);
		expect(readRecords()).toEqual([]);
	});
});
