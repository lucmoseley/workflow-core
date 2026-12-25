// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { inProcess } from "./lib/check-in-process-testkit.ts";
import { GH_FAILING_SCRIPT, installGhStubServer } from "./lib/gh-stub.ts";
import {
	BATCH,
	buildSuiteRuns,
	FAST,
	git,
	SLOW,
} from "./lib/suite-runs-testkit.ts";

const SCRIPT = path.join(__dirname, "check-file-ci-time.js");
const TICKET_SCRIPT = path.join(__dirname, "report-slow-test-files.mts");

const LAST_THREE = ["103", "102", "101"];

const serveGh =
	installGhStubServer(`if (argv[0] === "api" && argv[1].endsWith("/issues")) {
	out("[[]]");
	exit(0);
}
err("unrouted: " + argv.join(" "));
exit(1);`);

let dir: string;
let repo: string;
let reports: string;
let writeRun: ReturnType<typeof buildSuiteRuns>["writeRun"];
beforeEach(() => {
	dir = fs.realpathSync(
		fs.mkdtempSync(path.join(os.tmpdir(), "wfc-file-ci-time-")),
	);
	({ repo, reports, writeRun } = buildSuiteRuns(dir));
	vi.stubEnv("WFC_GH", serveGh(dir).env.WFC_GH);
});
afterEach(() => {
	vi.unstubAllEnvs();
	fs.rmSync(dir, { recursive: true, force: true });
});

const runIn = async (cwd: string, script: string, ...flags: string[]) => {
	const r = await inProcess(script, flags, cwd);
	return { exit: r.exit, out: `${r.stdout}${r.stderr}` };
};

const run = () => runIn(repo, SCRIPT, "--reports", reports);

const runTicket = () =>
	runIn(repo, TICKET_SCRIPT, "--reports", reports, "--dry-run");

describe("check-file-ci-time.js", () => {
	it("fails on each file over the limit, naming its median and three times", async () => {
		writeRun("103", { [SLOW]: 340, [FAST]: 1 });
		writeRun("102", { [SLOW]: 61, [FAST]: 90 });
		writeRun("101", { [SLOW]: 89, [FAST]: 2 });
		const { exit, out } = await run();
		expect(exit).toBe(1);
		expect(out).toContain(
			`89 s  ${SLOW} — 340 s (run 103), 61 s (run 102), 89 s (run 101)`,
		);
		expect(out).not.toContain(`${FAST} —`);
		expect(out).toContain("FAIL: 1 file(s) over 60 s");
		expect(out).toContain(
			'Cut each by measured cost (#4290), profiled first, under the one rolling ticket "Test files over their speed budget", never a ticket per file. The scheduled sweep stays red while any median is over.',
		);
	});

	it("fails on a 61 s median and passes one of exactly 60 s, naming the newest runs", async () => {
		for (const r of LAST_THREE) writeRun(r, { [SLOW]: 61, [FAST]: 60 });
		const { exit, out } = await run();
		expect(exit).toBe(1);
		expect(out).toContain(`61 s  ${SLOW}`);
		expect(out).toContain(
			"is over 60 s (newest runs read: 103, 102, 101), slowest first:",
		);
		expect(out).not.toContain(`${FAST} —`);
	});

	it("prints OK with no file over, naming the newest runs", async () => {
		for (const r of LAST_THREE) writeRun(r, { [SLOW]: 60 });
		const { exit, out } = await run();
		expect(exit).toBe(0);
		expect(out).toContain(
			"OK: no test file's median CI time over the last 3 runs of its current version is over 60 s (newest runs read: 103, 102, 101).",
		);
	});

	it("counts only the failing files in its FAIL line, an unjudged slow one warned", async () => {
		writeRun("103", { [SLOW]: 90, [FAST]: 200 });
		writeRun("102", { [SLOW]: 90 });
		writeRun("101", { [SLOW]: 90 });
		const { exit, out } = await run();
		expect(exit).toBe(1);
		expect(out).toContain("FAIL: 1 file(s) over 60 s");
		expect(out).toContain(`  ${FAST} — 200 s (run 103)`);
	});

	it("judges a file missing from a run on the latest three it ran in", async () => {
		writeRun("104", { [SLOW]: 1, [FAST]: 70 });
		writeRun("103", { [SLOW]: 1 });
		writeRun("102", { [SLOW]: 1, [FAST]: 80 });
		writeRun("101", { [SLOW]: 1, [FAST]: 5 });
		const { exit, out } = await run();
		expect(exit).toBe(1);
		expect(out).toContain(
			`70 s  ${FAST} — 70 s (run 104), 80 s (run 102), 5 s (run 101)`,
		);
	});

	it("only warns on an unjudged file that was over the limit in a run, never OK", async () => {
		writeRun("103", { [SLOW]: 1, [FAST]: 200 });
		writeRun("102", { [SLOW]: 1 });
		writeRun("101", { [SLOW]: 1 });
		const { exit, out } = await run();
		expect(exit).toBe(0);
		expect(out).toContain(
			`1 file(s) unjudged, their current version timed in fewer than 3 of the 3 runs read; over 60 s in a run:\n  ${FAST} — 200 s (run 103)`,
		);
		expect(out).toContain("WARN: 1 file(s) over 60 s");
		expect(out).not.toContain("OK:");
	});

	it("says in its OK line how many files went unjudged", async () => {
		writeRun("103", { [SLOW]: 1, [FAST]: 2 });
		writeRun("102", { [SLOW]: 1 });
		writeRun("101", { [SLOW]: 1 });
		expect((await run()).out).toContain(
			"1 file(s) unjudged, their current version timed in fewer than 3 of the 3 runs read, none over 60 s in a run of that version.",
		);
	});

	it("passes a file slow in three sweeps and faster in the batch runs between them, as the ticket does (#8537)", async () => {
		for (const [batch, sweep] of [
			["106", "105"],
			["104", "103"],
			["102", "101"],
		] as const) {
			writeRun(batch, { [SLOW]: 9 }, { branch: BATCH });
			writeRun(sweep, { [SLOW]: 62 });
		}
		const check = await run();
		expect(check.exit).toBe(0);
		expect(check.out).toContain("(newest runs read: 106, 105, 104)");
		const ticket = await runTicket();
		expect(ticket.exit).toBe(0);
		expect(ticket.out).toContain("OK: no test file's current version is over");
		expect(ticket.out).not.toContain(SLOW);
	});

	it("fails a file over the limit in two of its last three runs, one a batch run, and the ticket lists it (#8537)", async () => {
		writeRun("104", { [SLOW]: 62 }, { branch: BATCH });
		writeRun("103", { [SLOW]: 5 });
		writeRun("102", { [SLOW]: 70 });
		writeRun("101", { [SLOW]: 5 });
		const { exit, out } = await run();
		expect(exit).toBe(1);
		expect(out).toContain(
			`62 s  ${SLOW} — 62 s (run 104), 5 s (run 103), 70 s (run 102)`,
		);
		expect((await runTicket()).out).toContain(`62 s  ${SLOW}`);
	});

	it("does not fail a file main changed after its slow runs, and counts it unjudged (#8537)", async () => {
		for (const r of LAST_THREE)
			writeRun(r, { [SLOW]: 90, [FAST]: 1 }, { at: "uncut" });
		const { exit, out } = await run();
		expect(exit).toBe(0);
		expect(out).not.toContain(SLOW);
		expect(out).toContain(
			"OK: no test file's median CI time over the last 3 runs of its current version is over 60 s (newest runs read: 103, 102, 101). 1 file(s) unjudged, their current version timed in fewer than 3 of the 3 runs read, none over 60 s in a run of that version.",
		);
	});

	it("takes no reading from a batch run whose commit is not on main (#8537)", async () => {
		const offMain = { at: "dropped", branch: BATCH } as const;
		for (const r of ["105", "104"]) writeRun(r, { [SLOW]: 90 }, offMain);
		for (const r of LAST_THREE) writeRun(r, { [SLOW]: 1 });
		const { exit, out } = await run();
		expect(exit).toBe(0);
		expect(out).toContain("(newest runs read: 103, 102, 101)");
	});

	it("is BROKEN, not skipped, in a shallow checkout, naming the way out (#8537)", async () => {
		for (const r of LAST_THREE) writeRun(r, { [SLOW]: 1 });
		const shallow = path.join(dir, "shallow");
		git(dir, "clone", "-q", "--depth", "1", `file://${repo}`, shallow);
		const { exit, out } = await runIn(shallow, SCRIPT, "--reports", reports);
		expect(exit).toBe(2);
		expect(out).toMatch(
			/is a shallow checkout.*`git fetch --unshallow`.*`fetch-depth: 0`/,
		);
		expect(out).not.toContain("SKIP");
	});

	it("skips, naming GitHub, where gh cannot list the runs", async () => {
		const gh = path.join(dir, "gh");
		fs.writeFileSync(gh, GH_FAILING_SCRIPT, { mode: 0o755 });
		vi.stubEnv("WFC_GH", gh);
		const { exit, out } = await runIn(repo, SCRIPT);
		expect(exit).toBe(0);
		expect(out).toContain(
			"SKIP: GitHub unreachable listing scheduled-checks.yml runs",
		);
	});

	it("is BROKEN on a bad invocation", async () => {
		const { exit, out } = await runIn(repo, SCRIPT, "--bogus");
		expect(exit).toBe(2);
		expect(out).toContain("--bogus");
		expect(out).toContain("usage: node check-file-ci-time.js");
	});

	it("says it judged nothing, and never OK, with fewer than three runs readable", async () => {
		writeRun("102", { [SLOW]: 500 });
		writeRun("101", { [SLOW]: 500 });
		const { exit, out } = await run();
		expect(exit).toBe(0);
		expect(out).toContain(
			"SKIP: judged nothing: 2 run(s) with vitest reports readable (102, 101), 3 needed to judge a file.",
		);
		expect(out).not.toContain("OK");
	});
});
