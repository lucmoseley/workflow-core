// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	ago,
	readCreated,
	run,
	sb,
	seed,
	stub,
	TODAY,
} from "./lib/file-morning-review-testkit.ts";
import { WSL_KERNEL, writeOsrelease, writeWsl } from "./lib/wsl-fake.ts";

describe("file-morning-review.js (#2011)", () => {
	it("files today's review once, through file-issue.js, windowed from the previous review issue", async () => {
		seed([
			{
				number: 5,
				title: "Morning review — 2000-01-01",
				state: "OPEN",
				createdAt: ago(24),
				body: "",
			},
		]);
		fs.writeFileSync(stub("lookalike"), "");
		const first = await run();
		expect(first.stderr).toBe("");
		expect(first.status).toBe(0);
		expect(first.stdout).toMatch(/#1995 \([\d.]+\) Away mode/);
		const [issue, ...more] = readCreated();
		expect(more).toHaveLength(0);
		expect(issue.title).toBe(TODAY);
		expect(issue.labels).toEqual([
			"takes:wayfinder",
			"origin:morning-review-script",
		]);
		expect(issue.body).toMatch(/^## Question\n/);
		expect(issue.body).toContain("from #5, the previous review issue");
		expect(issue.body).toContain("1. acme/wfc#2 — `Inside the window`");
		expect(issue.body).not.toContain("Before the window");
		expect(issue.body).toContain(
			"- acme/wfc#77 — `Drop the old ledger` — `deleted data; cannot`",
		);
		expect(
			issue.body.split("Standalone: the day's away-mode review"),
		).toHaveLength(2);
		expect(issue.body).toMatch(/-->\n$/);
		expect(issue.body).toMatch(
			/## Memory kills\n\n1 in the window — Claude host 1\.\n\n- `Memory kill incident from [^`]+` — 1 kill: Claude host 1 — #61\n/,
		);
		expect(issue.body).toContain("- acme/wfc: `1 torn ledger line(s) skipped`");
		expect(issue.body).toMatch(
			/### acme\/wfc\n\n.+\n\nRow changes not read: `git: /,
		);

		const second = await run();
		expect(second.status).toBe(0);
		expect(second.stdout).toContain("is today's review issue already");
		expect(readCreated()).toHaveLength(1);
	});

	it("refuses an unknown flag with exit 2 and its usage, filing nothing", async () => {
		seed([]);
		const r = await run(["--bogus"]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("unknown flag: --bogus");
		expect(r.stderr).toContain("usage: node ");
		expect(readCreated()).toHaveLength(0);
	});

	it("exits with file-issue.js's code where it refuses the filing, its refusal on stderr", async () => {
		seed([]);
		fs.writeFileSync(stub("no-labels"), "");
		const r = await run();
		expect(r.status).toBe(2);
		expect(r.stderr).toMatch(
			/^file-issue: .*origin:morning-review-script are not a label on acme\/wfc .+ Nothing filed\.$/m,
		);
		expect(readCreated()).toHaveLength(0);
	});

	it("names the open earlier reviews distinct up front, so file-issue.js files on its first run (#4601)", async () => {
		seed([
			{
				number: 5,
				title: "Morning review — 2000-01-01",
				state: "OPEN",
				createdAt: ago(24),
				body: "",
			},
		]);
		fs.writeFileSync(stub("calls.log"), "");
		const r = await run();
		expect(r.status).toBe(0);
		expect(r.stdout).toMatch(/#5 \([\d.]+\) Morning review — 2000-01-01/);
		const labelReads = fs
			.readFileSync(stub("calls.log"), "utf8")
			.split("\n")
			.filter((l) => l.startsWith("api repos/acme/wfc/labels"));
		expect(labelReads).toHaveLength(1);
	});

	it("files the idle alarm's section, read with the loop stopped (#3644)", async () => {
		seed([]);
		fs.writeFileSync(
			stub("idle.json"),
			JSON.stringify([
				{
					number: 12,
					title: "Stranded effort",
					createdAt: ago(5 * 24),
					body: "",
					labels: { nodes: [{ name: "takes:implement" }] },
					blockedBy: { totalCount: 0, nodes: [] },
					subIssues: { nodes: [] },
				},
			]),
		);
		expect((await run()).status).toBe(0);
		const [issue] = readCreated();
		expect(issue.body).toContain(
			[
				"## Idle efforts",
				"",
				"Each tracker's open efforts nothing has launched lately, the oldest, and why the refill loop skips it:",
				"",
				"- `The refill loop is not running, so it serves no tracker. node scripts/lib/resolve-core.js scripts/refill-loop.js start restarts it.`",
				"- `acme/wfc: 1 idle past 2 days (the refill loop does not serve it; no scope change on record); oldest #12 (Stranded effort), idle 5.0 days; skip reason: none, the launch filter passes it`",
				"",
			].join("\n"),
		);
	});

	it("files the WSL currency section, a failed read named rather than dropped (#4082)", async () => {
		seed([]);
		const wsl = path.join(sb.dir, "wsl");
		expect(
			(
				await run([], {
					WFC_PROC: writeOsrelease(wsl, WSL_KERNEL),
					WFC_WSL_EXE: writeWsl(wsl, { version: "2.7.11.0" }),
				})
			).status,
		).toBe(0);
		const { body } = readCreated()[0];
		expect(body).toContain("## WSL currency");
		expect(body).toContain("WSL currency not read");
		expect(body).toContain("the latest release: ");
	});
});
