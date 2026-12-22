// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { GOOD, GOOD_B } from "./lib/priced-options-guard-testkit.ts";
import {
	dir,
	pricedOptionsSandbox,
	runInJob,
	sid,
	transcriptWith,
} from "./lib/priced-options-run-testkit.ts";
import { EXEMPT_NAMES } from "./lib/priced-options-testkit.ts";
import { runInProcess } from "./lib/run-in-process.js";
import { readProgramLibs } from "./lib-closure-fixture.ts";

pricedOptionsSandbox();

describe("the ceiling every shape and filing limb shares (mantahostels#2786)", () => {
	const unpriced = `${GOOD.replace(`${GOOD_B} `, "")}\n\nneeds input: the expiry period.`;
	const turns = [
		unpriced,
		"Both commits are in. Nothing else ran.",
		"Landed it.\n\nresult:",
		"needs input: whether to widen the guard.",
		"result: assessed.\n\nSay the word and I'll wire it in.",
	];

	it("blocks five times and then goes quiet", () => {
		for (const text of turns)
			expect(runInJob(transcriptWith(text))).not.toBeNull();
		expect(runInJob(transcriptWith(unpriced))).toBeNull();
	});

	it("says it has gone quiet, rather than falling silent", () => {
		for (const text of turns.slice(0, 4)) runInJob(transcriptWith(text));
		const reason = runInJob(transcriptWith(turns[4]))?.reason ?? "";
		expect(reason).toContain("last Stop block of the session");
		expect(reason).toContain("get this one right unaided");
		expect(reason).toContain("checks count separately and may still block");
		for (const name of EXEMPT_NAMES) expect(reason).toContain(name);
	});

	it("holds the notice back until the last block", () => {
		for (const text of turns.slice(0, 3)) runInJob(transcriptWith(text));
		const reason = runInJob(transcriptWith(turns[3]))?.reason ?? "";
		expect(reason).not.toContain("last Stop block of the session");
	});

	it("tells the session when reply shape has spent its share", () => {
		for (const text of turns.slice(0, 3)) runInJob(transcriptWith(text));
		const reason = runInJob(transcriptWith(turns[3]))?.reason ?? "";
		expect(reason).toContain("will not refuse a turn for reply shape alone");
		expect(reason).toContain("checks count separately and may still block");
		for (const name of EXEMPT_NAMES) expect(reason).toContain(name);
	});

	it("never tells it twice, nor before", () => {
		for (const text of turns.slice(0, 2)) runInJob(transcriptWith(text));
		expect(runInJob(transcriptWith(turns[2]))?.reason ?? "").not.toContain(
			"for reply shape alone",
		);
		runInJob(transcriptWith(turns[3]));
		expect(runInJob(transcriptWith(turns[4]))?.reason ?? "").not.toContain(
			"for reply shape alone",
		);
	});
});

describe("a lib that will not load (#2645)", () => {
	it("blocks the stop naming it, then lets the re-stop and an unread payload through", () => {
		const scripts = path.join(dir, "plugin", "scripts");
		fs.mkdirSync(path.join(scripts, "lib"), { recursive: true });
		const program = "guard-priced-options.js";
		for (const f of [
			program,
			...readProgramLibs(program).map((l) => `lib/${l}`),
		])
			fs.copyFileSync(path.join(__dirname, f), path.join(scripts, f));
		fs.rmSync(path.join(scripts, "lib", "shell-var-name.js"));
		const runBroken = (input: string) => {
			const r = runInProcess(path.join(scripts, program), [], {
				stdin: input,
				env: { ...process.env, CLAUDE_CONFIG_DIR: path.join(dir, "config") },
			});
			expect(r.status).toBe(0);
			return r.stdout;
		};
		const payload = { session_id: sid, last_assistant_message: "Done." };

		const block = JSON.parse(runBroken(JSON.stringify(payload)));
		expect(block.decision).toBe("block");
		expect(block.reason).toContain("shell-var-name");
		expect(
			runBroken(JSON.stringify({ ...payload, stop_hook_active: true })),
		).toBe("");
		expect(runBroken("not json")).toBe("");
	});
});
