// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildAuthStatusBranch } from "./lib/auth-status-fake.ts";
import {
	childDirFixture,
	dir,
	hasLaunched,
	readSeen,
	run,
	seat,
	writeStub,
} from "./lib/claude-child-testkit.ts";

childDirFixture();

describe("usage", () => {
	it("runs /usage on the named seat, approving no tool", () => {
		const r = run(["usage", "--config-dir", seat]);
		expect(r.status).toBe(0);
		expect(r.stdout).toBe("child said hello\n");
		expect(readSeen().argv).toEqual([
			"-p",
			"/usage",
			"--permission-mode",
			"manual",
		]);
		expect(readSeen().env.CLAUDE_CONFIG_DIR).toBe(seat);
	});

	it("passes on the child's exit status", () => {
		writeStub(3);
		expect(run(["usage", "--config-dir", seat]).status).toBe(3);
	});

	it("refuses a binary that cannot answer for its auth, naming the cached reading", () => {
		const r = run(["usage", "--config-dir", seat], {
			WFC_CLAUDE_BIN: path.join(dir, "missing"),
		});
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("cannot run its claude binary");
		expect(r.stderr).toContain("allowance.js --config-dir");
	});

	it("names the cached reading where the child cannot start", () => {
		const vanishing = path.join(dir, "vanishing");
		fs.writeFileSync(
			vanishing,
			`#!/bin/bash\nif [ "$1" = "auth" ]; then rm -- "$0"; fi\n${buildAuthStatusBranch()}\n`,
			{ mode: 0o755 },
		);
		const r = run(["usage", "--config-dir", seat], {
			WFC_CLAUDE_BIN: vanishing,
		});
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("the child did not finish");
		expect(r.stderr).toContain("allowance.js --config-dir");
	});
});

describe("refuses, launching nothing", () => {
	it.each([
		[
			"a config dir that is not a seat",
			["usage", "--config-dir", "/tmp/elsewhere"],
			"not one of this machine's seats",
		],
		["no config dir", ["usage"], "--config-dir is required"],
		[
			"a flag no mode takes",
			["usage", "--config-dir", "SEAT", "--dangerously-skip-permissions"],
			"unknown flag",
		],
		[
			"a chrome flag on usage",
			["usage", "--config-dir", "SEAT", "--pages", "1"],
			"unknown flag",
		],
		[
			"a free prompt",
			["usage", "--config-dir", "SEAT", "do anything"],
			"do anything",
		],
		["no mode", ["--config-dir", "SEAT"], "a command is required"],
		["an unknown mode", ["print", "--config-dir", "SEAT"], "unknown command"],
	])("%s", (_, args, says) => {
		const r = run(args.map((a) => (a === "SEAT" ? seat : a)));
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(says);
		expect(r.stderr).toContain("usage: node");
		expect(hasLaunched()).toBe(false);
	});
});
