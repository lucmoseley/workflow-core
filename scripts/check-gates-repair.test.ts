// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { dir, gatedOn, run, stubGh } from "./lib/check-gates-testkit.ts";
import { isGroupDead } from "./lib/process-fixture.ts";
import { shellQuote } from "./lib/sh-quote.mts";
import { WAIT_CEILING_MS, waitUntil } from "./lib/wait-for.ts";

const OUTLIVES_WAIT_S = (2 * WAIT_CEILING_MS) / 1000;

describe("a segment that owes a repair", () => {
	it("gives a dead command a state of its own, at WARN", () => {
		const r = run([], stubGh([{ number: 7, body: gatedOn("false") }]));
		expect(r.status).toBe(0);
		expect(r.out).toContain("WARN");
		expect(r.out).toContain("[DEAD]");
		expect(r.out).toContain("nothing on stdout");
	});

	it("reports a command that no longer exists", () => {
		const r = run(
			[],
			stubGh([{ number: 7, body: gatedOn("wfc-no-such-command-xyz") }]),
		);
		expect(r.out).toContain("#7  [DEAD]");
		expect(r.out).toContain("not found");
	});

	it("tells a silent command apart from a dead one", () => {
		const r = run([], stubGh([{ number: 7, body: gatedOn("true") }]));
		expect(r.out).toContain("[NO-OUTPUT]");
		expect(r.out).toContain("exit 0, nothing on stdout");
	});

	it("names an over-budget check rather than waiting on it", () => {
		const r = run(
			["--timeout", "1"],
			stubGh([{ number: 2491, body: gatedOn("sleep 30") }]),
		);
		expect(r.out).toContain("[OVER-BUDGET]");
		expect(r.out).toContain("killed at 1s");
		expect(r.out).toContain("run it by hand");
	});

	it("calls a check killed from outside dead, not over budget", () => {
		const r = run([], stubGh([{ number: 7, body: gatedOn("kill -TERM $$") }]));
		expect(r.out).toContain("#7  [DEAD]");
		expect(r.out).toContain("nothing on stdout");
		expect(r.out).not.toContain("[OVER-BUDGET]");
	});

	it("refuses to guess which part of a prose-wrapped segment is the command, tagging it NOT-A-COMMAND and saying its backtick never closes", () => {
		const r = run(
			[],
			stubGh([
				{ number: 2065, body: gatedOn("`node scripts/x.js` (see its header)") },
			]),
		);
		expect(r.out).toContain("[NOT-A-COMMAND]");
		expect(r.out).toContain("never closes");
	});

	it("refuses a segment whose inner backticks would run as substitution, tagging it NOT-A-COMMAND and running nothing", () => {
		const substituted = path.join(dir, "substituted");
		const r = run(
			[],
			stubGh([
				{
					number: 7,
					body: gatedOn(`\`echo one \`touch ${shellQuote(substituted)}\`\``),
				},
			]),
		);
		expect(r.out).toContain("[NOT-A-COMMAND]");
		expect(r.out).toContain("command substitution");
		expect(fs.existsSync(substituted)).toBe(false);
	});

	it("tags a check that tests a release by git ancestry RELEASE-ANCESTRY, naming release-contains.js and running nothing (#6616)", () => {
		const ran = path.join(dir, "ran");
		const r = run(
			[],
			stubGh([
				{
					number: 5509,
					body: gatedOn(
						`\`touch ${shellQuote(ran)}; git merge-base --is-ancestor 5f045060d v4.3.1 && echo met || echo unmet\``,
					),
				},
			]),
		);
		expect(r.out).toContain("#5509  [RELEASE-ANCESTRY]");
		expect(r.out).toContain("release-contains.js");
		expect(fs.existsSync(ran)).toBe(false);
	});

	it("tags a check whose gh run names no repo TRACKER-RUNS where the tracker sits apart, naming -R and running nothing, while a gh issue read runs (#7851)", () => {
		fs.mkdirSync(path.join(dir, ".claude"));
		fs.writeFileSync(
			path.join(dir, ".claude", "workflow-core.json"),
			JSON.stringify({ tracker: "o/tracker", codeRepo: "o/code" }),
		);
		const ran = path.join(dir, "ran");
		const issueRead = path.join(dir, "issue-read");
		const r = run(
			[],
			stubGh([
				{
					number: 7189,
					body: gatedOn(
						`\`touch ${shellQuote(ran)}; gh run list -w scheduled-checks.yml && echo met\``,
					),
				},
				{
					number: 7190,
					body: gatedOn(
						`\`touch ${shellQuote(issueRead)}; gh issue view 7 && echo "unmet: open"\``,
					),
				},
			]),
		);
		expect(r.out).toContain("#7189  [TRACKER-RUNS]");
		expect(r.out).toContain("add `-R o/code`");
		expect(fs.existsSync(ran)).toBe(false);
		expect(r.out).not.toContain("#7190  [TRACKER-RUNS]");
		expect(fs.existsSync(issueRead)).toBe(true);
	});

	it("refuses an empty pair of backticks, tagging it NOT-A-COMMAND", () => {
		const r = run([], stubGh([{ number: 7, body: gatedOn("``") }]));
		expect(r.out).toContain("[NOT-A-COMMAND]");
		expect(r.out).toContain("empty pair");
	});

	it("kills what the command spawned, not just the shell", async () => {
		const pgidFile = path.join(dir, "pgid");
		const r = run(
			// guess, #8184
			["--timeout", "2"],
			stubGh([
				{
					number: 2491,
					body: gatedOn(
						`ps -o pgid= -p $$ > ${shellQuote(pgidFile)}; sh -c 'sleep ${OUTLIVES_WAIT_S}' & wait`,
					),
				},
			]),
		);
		expect(r.out).toContain("[OVER-BUDGET]");
		const pgid = Number(fs.readFileSync(pgidFile, "utf8"));
		expect(pgid).toBeGreaterThan(1);
		await waitUntil("the check's process group to die", () =>
			expect(isGroupDead(pgid)).toBe(true),
		);
	});
});
