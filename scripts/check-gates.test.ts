// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	dir,
	gatedOn,
	ghLog,
	run,
	SCRIPT,
	stubGh,
	WATCH,
} from "./lib/check-gates-testkit.ts";
import { runInProcess } from "./lib/run-in-process.js";
import { shellQuote } from "./lib/sh-quote.mts";

describe("the reading", () => {
	it("prints what a live check command printed, and calls it neither met nor unmet", () => {
		const r = run(
			[],
			stubGh([
				{
					number: 2332,
					body: gatedOn("echo 41 samples", "at least 20 per-sha samples"),
				},
			]),
		);
		expect(r.status).toBe(0);
		expect(r.out).toContain("#2332  [READING]");
		expect(r.out).toContain("41 samples");
		expect(r.out).toContain("at least 20 per-sha samples");
		expect(r.out).toContain("NOTHING BELOW SAYS MET OR\nUNMET");
		expect(r.out).toContain("/pick-next\n  on its GATED rows");
		expect(r.out).toContain("the /triage the refill loop launches");
	});

	it("adds each count reading to the gate history, and nothing for a reading with no count", () => {
		const history = path.join(dir, "gate-history.jsonl");
		const r = runInProcess(SCRIPT, [], {
			env: {
				...process.env,
				CLAUDE_PROJECT_DIR: dir,
				WFC_GATE_HISTORY: history,
				...stubGh([
					{ number: 7, body: gatedOn('echo "3 of 15 commits"') },
					{ number: 8, body: gatedOn("echo 41 samples") },
				]).env,
			},
		});
		expect(r.status).toBe(0);
		const rows = fs
			.readFileSync(history, "utf8")
			.trim()
			.split("\n")
			.map((l) => JSON.parse(l));
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({
			issue: 7,
			counts: [{ a: 3, b: 15 }],
		});
	});

	it("says which reading it could not add to the gate history, still printing the table", () => {
		const history = path.join(dir, "gate-history.jsonl");
		fs.writeFileSync(history, "");
		fs.chmodSync(history, 0o444);
		const r = runInProcess(SCRIPT, [], {
			env: {
				...process.env,
				CLAUDE_PROJECT_DIR: dir,
				WFC_GATE_HISTORY: history,
				...stubGh([{ number: 7, body: gatedOn('echo "3 of 15 commits"') }]).env,
			},
		});
		expect(r.status).toBe(0);
		expect(`${r.stdout}${r.stderr}`).toContain(
			"#7: its reading was not added to the gate history (EACCES",
		);
		expect(`${r.stdout}${r.stderr}`).toContain("#7  [READING]");
	});

	it("runs a command wrapped in the backticks the tracker's examples put round it", () => {
		const r = run([], stubGh([{ number: 7, body: gatedOn("`echo 41`") }]));
		expect(r.out).toContain("[READING]");
		expect(r.out).toContain("41");
	});

	it("keeps a reading whose command exited non-zero, exit code never being a verdict", () => {
		const r = run(
			[],
			stubGh([{ number: 7, body: gatedOn("echo 3 open; exit 1") }]),
		);
		expect(r.out).toContain("[READING]");
		expect(r.out).toContain("3 open");
		expect(r.out).toContain("exit 1");
	});

	it("reads DUE once a waived check's runs-by date has come, running nothing, and leaves the day before to its check (#8022)", () => {
		const marker = path.join(dir, "ran");
		const dated = (runsBy: string) =>
			gatedOn(`touch ${shellQuote(marker)}; echo "0 of 1 rows"`).replace(
				" — abandon if:",
				` — runs by: ${runsBy} — abandon if:`,
			);
		const at = (runsBy: string) =>
			run([], stubGh([{ number: 365, body: dated(runsBy) }]), {
				WFC_NOW: "2026-12-15T02:00:00Z",
			});
		const due = at("2026-12-15");
		expect(due.out).toContain("#365  [DUE]");
		expect(due.out).toContain("its runs-by date 2026-12-15 has come");
		expect(fs.existsSync(marker)).toBe(false);
		const before = at("2026-12-16");
		expect(before.out).toContain("0 of 1 rows");
		expect(fs.existsSync(marker)).toBe(true);
	});

	it("warns on a condition with no check: command, so a bare npm run status names it (#1246)", () => {
		const r = run([], stubGh([{ number: 1551, body: gatedOn(null) }]));
		expect(r.status).toBe(0);
		expect(r.out).toContain("[NOT-STATED]");
		expect(r.out).toContain("judge the condition by hand");
		expect(r.out).toMatch(/^WARN: 1 /m);
		expect(r.out).not.toMatch(/^OK:/m);
	});

	it("--notify carries a condition with no check: command beside the repairs", () => {
		const r = run(
			["--notify"],
			stubGh([
				{ number: 7, body: gatedOn("echo 41") },
				{ number: 8, body: gatedOn(null) },
			]),
		);
		expect(r.status).toBe(0);
		expect(r.out).toContain("#8");
		expect(r.out).not.toContain("#7");
	});
});
describe("a marker that gates nothing", () => {
	it("reports a malformed marker with the cause, matching pick-next's fail-open", () => {
		const r = run(
			[],
			stubGh([{ number: 7, body: "**Gated on:** something, and no abort\n" }]),
		);
		expect(r.status).toBe(0);
		expect(r.out).toContain("[GATES-NOTHING]");
		expect(r.out).toContain("abandon if");
	});

	it("reports an issue carrying both gate markers", () => {
		const r = run(
			[],
			stubGh([
				{
					number: 7,
					body: `**Gated until:** 2099-01-01 — a distant date\n${gatedOn("echo 41")}`,
				},
			]),
		);
		expect(r.out).toContain("[GATES-NOTHING]");
		expect(r.out).toContain("one gate line per issue");
		expect(r.out).not.toContain("[READING]");
	});
});

describe("what it never does", () => {
	it("makes no gh call beyond reading the open and watch:closed lists", () => {
		run(
			[],
			stubGh(
				[
					{ number: 7, body: gatedOn("echo 41") },
					{ number: 8, body: gatedOn("false") },
				],
				{ closed: [{ number: 9, body: gatedOn("echo 9"), labels: WATCH }] },
			),
		);
		const calls = fs.readFileSync(ghLog, "utf8").trim().split("\n");
		expect(calls).toHaveLength(2);
		for (const call of calls)
			expect(call).toMatch(/^api repos\/\{owner\}\/\{repo\}\/issues -X GET /);
	});

	it("ignores pull requests, which share the number space", () => {
		const r = run(
			[],
			stubGh([{ number: 99, body: gatedOn("echo 41"), pull_request: {} }]),
		);
		expect(r.status).toBe(0);
		expect(r.out).toContain("no open or `watch:closed` issue carries");
	});

	it("stays silent on an issue carrying no gate at all", () => {
		const r = run([], stubGh([{ number: 7, body: "No marker here." }]));
		expect(r.status).toBe(0);
		expect(r.out).toContain("no open or `watch:closed` issue carries");
	});
});
describe("a closed watch (#5801)", () => {
	it("reads closed issues carrying watch:closed beside the open ones, marking each", () => {
		const r = run(
			["--json"],
			stubGh([{ number: 7, body: gatedOn("echo open-seven") }], {
				closed: [
					{
						number: 3996,
						body: gatedOn("echo unmet: no change"),
						labels: WATCH,
					},
				],
			}),
		);
		expect(r.status).toBe(0);
		const env = JSON.parse(r.out);
		expect(
			env.rows.map((x: { number: number; closed: boolean }) => [
				x.number,
				x.closed,
			]),
		).toEqual([
			[7, false],
			[3996, true],
		]);
		expect(fs.readFileSync(ghLog, "utf8")).toContain(
			"state=closed -f per_page=100 -f labels=watch:closed",
		);
	});

	it("still runs a closed watch's broken check, so its repair is owed", () => {
		const r = run(
			[],
			stubGh([], {
				closed: [{ number: 4093, body: gatedOn("false"), labels: WATCH }],
			}),
		);
		expect(r.status).toBe(0);
		expect(r.out).toContain("#4093  [DEAD] (closed watch)");
	});

	it("warns on a closed watch carrying no gate line, which nothing could reopen", () => {
		const r = run(
			[],
			stubGh([], {
				closed: [{ number: 3425, body: "No marker.", labels: WATCH }],
			}),
		);
		expect(r.status).toBe(0);
		expect(r.out).toContain("#3425  [GATES-NOTHING] (closed watch)");
		expect(r.out).toContain(
			"nothing can reopen it: add one, or remove the label",
		);
	});
});
