// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runInProcessAsync } from "./lib/run-in-process.js";

const SELF = path.join(__dirname, "verify-persist-replay.js");

let root = "";
beforeEach(() => {
	root = fs.mkdtempSync(path.join(os.tmpdir(), "verify-persist-replay-"));
	fs.mkdirSync(path.join(root, ".claude"));
	const buildHook = (script: string) => ({
		type: "command",
		command: `WFC_NOTIFY_PERSIST=1 node "$CLAUDE_PROJECT_DIR"/scripts/${script} --notify`,
	});
	fs.writeFileSync(
		path.join(root, ".claude", "settings.json"),
		JSON.stringify({
			hooks: {
				SessionStart: [
					{
						hooks: [
							buildHook("check-ci-status.js"),
							buildHook("reap-finished-sessions.js"),
						],
					},
				],
			},
		}),
	);
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

const run = (args: string[]) =>
	runInProcessAsync(SELF, args, {
		cwd: root,
		env: { ...process.env, CLAUDE_PROJECT_DIR: root },
	});

describe("verify-persist-replay", () => {
	it("refuses an --only key it does not know, rather than reporting success over an empty table", async () => {
		const r = await run(["--only", "no-such-checker"]);
		expect(r.status).toBe(2);
		expect(r.stderr).toMatch(/no such producer: no-such-checker\./);
		expect(r.stdout).not.toMatch(/^OK:/m);
	});

	it("reads --only as a comma-separated set, naming only the keys it does not know", async () => {
		const r = await run(["--only", "ci-status,no-such-checker"]);
		expect(r.status).toBe(2);
		expect(r.stderr).toMatch(/no such producer: no-such-checker\./);
	});
});
