// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { WSL_UNREAD_ENVELOPE } from "./checker-run-fake.ts";
import { localDate } from "./local-date.js";
import { buildReviewTitle } from "./morning-review.js";
import {
	ago,
	buildRunEnv,
	buildTableRepo,
	emptyRepo,
	file,
	readCreated,
	refillFile,
	reviewAt,
	row,
	sb,
	seed,
	stub,
	wfc,
} from "./morning-review-filing-testkit.ts";
import { HOUR } from "./morning-review-fixture.ts";

afterEach(() => vi.unstubAllEnvs());

const readsFile = () => refillFile(".morning-review-reads.json");

const lockFile = () => refillFile(".morning-review-filing.pid");

const primitivesSection = (stdout: string) =>
	stdout.slice(
		stdout.indexOf("## Primitives"),
		stdout.indexOf("## Closed tickets"),
	);

describe("morning-review-filing.js (#2011, #5148)", () => {
	const seedCore = () => {
		const core = fs.mkdtempSync(path.join(os.tmpdir(), "review-core-"));
		vi.stubEnv("WFC_SCRIPT_ROOT", core);
		onTestFinished(() => fs.rmSync(core, { recursive: true, force: true }));
		return core;
	};
	const writeDataset = (name: string, text: string) => {
		const at = path.join(seedCore(), "docs/data", name);
		fs.mkdirSync(path.dirname(at), { recursive: true });
		fs.writeFileSync(at, text);
	};

	describe("a slip told in one review only", () => {
		afterEach(() => vi.useRealTimers());

		it.each([
			[
				"aim (#8654)",
				"purpose-check.jsonl",
				{
					date: "2026-10-10",
					issue: 9000,
					aims: ["fast", "right", "cheap", "light"].map((aim) => ({
						aim,
						state: aim === "cheap" ? "slipping" : "on track",
						figure: "40% of the week unused, by <home>/use.csv",
					})),
				},
				"## Aims\n\nSlipping in the quarter to 2026-10-10 (#9000): cheap: 40% of the week unused, by ~/use.csv.",
			],
			[
				"balance (#8637)",
				"repo-gain.jsonl",
				{
					kind: "balance",
					date: "2026-10-10",
					coreShare: 0.5,
					slips: [{ repo: "a", tickets: 1, oldestDays: 9 }],
					unread: [],
				},
				"## Balance\n\nBalance slipped: workflow-core took 50.0%",
			],
		])(
			"tells of a slipping %s in one review and not the next",
			async (_, name, newest, told) => {
				seed([]);
				writeDataset(
					name,
					JSON.stringify(newest).replaceAll("<home>", path.dirname(wfc())),
				);
				await reviewAt("2026-10-10T07:00:00.000Z");
				await reviewAt("2026-10-11T07:00:00.000Z");
				const [first, second] = readCreated();
				expect(first.body).toContain(told);
				expect(second.body).not.toContain(told);
			},
		);
	});

	describe("the let-through faults line from the lapse check's newest row (#8064)", () => {
		it("names the row it could not read, and files the rest", async () => {
			seed([]);
			writeDataset("lapse-check.jsonl", '{"date":1}\n');
			expect((await file()).status).toBe(0);
			expect(readCreated()[0].body).toMatch(
				/## Faults let through\n\nNot read: `.*field date is not a string`/,
			);
		});

		it("says no row stands where none was written", async () => {
			seed([]);
			seedCore();
			expect((await file()).status).toBe(0);
			expect(readCreated()[0].body).toMatch(
				/## Faults let through\n\nNot read: `no weekly row in /,
			);
		});
	});

	it("has no WSL currency section where the checker SKIPs: not WSL (#4082)", async () => {
		seed([]);
		expect((await file()).status).toBe(0);
		expect(readCreated()[0].body).not.toContain("## WSL currency");
	});

	it("files the WSL currency section with the checker's lines where it read on WSL (#4082)", async () => {
		seed([]);
		const r = await file({
			envelopes: { "check-wsl-currency.js": WSL_UNREAD_ENVELOPE },
		});
		expect(r.status).toBe(0);
		const { body } = readCreated()[0];
		expect(body).toContain("## WSL currency");
		expect(body).toContain("WSL currency not read");
		expect(body).toContain("the latest release: ");
	});

	it("passes on a filer killed by a signal as 128+n, beside the case that exits 1 when the filing fails (#7383)", async () => {
		seed([]);
		const r = await file({
			filer: () => ({
				status: null,
				signal: "SIGKILL",
				stdout: "",
				stderr: "",
			}),
		});
		expect(r.status).toBe(137);
	});

	it("files nothing and exits 1 where the review issues will not list", async () => {
		seed([]);
		fs.writeFileSync(stub("fail-reviews"), "");
		const r = await file();
		expect(r.status).toBe(1);
		expect(r.stderr).toMatch(
			/^could not list acme\/wfc's review issues \(.+\)\. Nothing filed\.\n$/,
		);
		expect(readCreated()).toHaveLength(0);
	});

	it("files the concurrency section from the refill loop's ticks and memwatch's minutes (#3321)", async () => {
		seed([]);
		const base = Date.now();
		const at = (min: number) =>
			new Date(base - (min / 60) * HOUR).toISOString();
		const lines = (rows: object[]) =>
			`${rows.map((r) => JSON.stringify(r)).join("\n")}\n`;
		fs.mkdirSync(path.join(sb.dir, "refill"), { recursive: true });
		fs.writeFileSync(
			path.join(sb.dir, "refill", "memwatch-minute.jsonl"),
			lines([
				{ ts: at(72 * 60), sessions: 6 },
				{ ts: at(72 * 60 - 10), sessions: 6 },
				...[60, 50, 40].map((m) => ({ ts: at(m), sessions: 2 })),
				...[30, 20, 10].map((m) => ({ ts: at(m), sessions: 4 })),
			]),
		);
		const buildTick = (
			min: number,
			binding: object | null,
			ceiling: number,
		) => ({
			at: at(min),
			live: 4,
			ceiling,
			binding,
			also: [],
			memory: null,
		});
		const memory = { limit: "memory", why: "the spare pool holds most" };
		const last = buildTick(10, null, 6);
		fs.writeFileSync(
			path.join(sb.dir, "refill", "concurrency.jsonl"),
			lines([
				...[60, 50, 40, 30].map((m) => buildTick(m, memory, 4)),
				buildTick(20, null, 6),
				last,
			]),
		);
		expect((await file()).status).toBe(0);
		const [issue] = readCreated();
		expect(issue.body).toContain(
			[
				"## Concurrency",
				"",
				"Sustained concurrency, the founder's own sessions counted:",
				"",
				"- 3.9 over the last 7 days (1.4 h with any session working)",
				"",
				`Admission ceiling: 6 at the last refill-loop tick (${last.at}).`,
				"",
				"Hours with any session working over the last 24 h, by the limit binding then:",
				"",
				"- memory: 0.7 h",
				"- nothing (a slot was free): 0.3 h",
				"",
				"Share of those hours by how many sessions were working:",
				"",
				"- 2 working: 50%",
				"- 4 working: 50%",
				"",
				"## Parked",
			].join("\n"),
		);
	});

	it("lists the window's primitives-table row changes off the checkout's git history, numbered on from the decisions (#3465)", async () => {
		seed([]);
		const { table, commit } = buildTableRepo();
		const kept =
			"| Argv | `cli-args.js` | `a.js` | §0 | Standards axis criterion |";
		commit(table(kept), ago(30));
		const sha = commit(
			table(
				kept.replace("`a.js`", "`b.js`"),
				"| Clock | `now()` | `c.js` | §0 | Standards axis criterion |",
			),
			ago(1),
		);
		const r = await file({ dryRun: true });
		expect(r.status).toBe(0);
		const section = primitivesSection(r.stdout);
		expect(section).toMatch(/### acme\/wfc\n\n`primitives: /);
		expect(section).toContain(
			`2. acme/wfc — local row rewritten (Exemplar): \`'cli-args.js'\` — job \`Argv\` — ${sha}\n3. acme/wfc — local row added: \`'now()'\` — job \`Clock\` — ${sha}\n`,
		);
	});

	it("lists a table change once, at its authoring commit, not again at a merge that carries it (#5957)", async () => {
		seed([]);
		const { git, table, commit } = buildTableRepo();
		const jobs = ["First", "Second", "Third", "Fourth"];
		commit(table(...jobs.map((j) => row(j))), ago(30));
		git(["checkout", "-q", "-b", "side"]);
		const onSide = commit(
			table(...jobs.map((j) => row(j, j === "Fourth" ? "b.js" : "a.js"))),
			ago(3),
		);
		git(["checkout", "-q", "-"]);
		const onMain = commit(
			table(...jobs.map((j) => row(j, j === "First" ? "b.js" : "a.js"))),
			ago(2),
		);
		git(["checkout", "-q", "side"]);
		git(["merge", "-q", "--no-edit", "-"]);
		git(["checkout", "-q", "-"]);
		git(["merge", "-q", "--ff-only", "side"]);
		const r = await file({ dryRun: true });
		expect(r.status).toBe(0);
		const section = primitivesSection(r.stdout);
		expect(section.match(/row rewritten/g)).toHaveLength(2);
		expect(section).toContain(`job \`First\` — ${onMain}`);
		expect(section).toContain(`job \`Fourth\` — ${onSide}`);
	});

	it("lists the rows of a table added in the repo's root commit, whose log line carries no parent (#5959)", async () => {
		seed([]);
		const { table, commit } = buildTableRepo();
		const sha = commit(table(row("First")), ago(1));
		const r = await file({ dryRun: true });
		expect(r.status).toBe(0);
		expect(primitivesSection(r.stdout)).toContain(
			`local row added: \`'First'\` — job \`First\` — ${sha}`,
		);
	});

	it("lists a merge once, for the row it writes by hand in a conflict, not for a side it kept or a change it merged clean (#5959)", async () => {
		seed([]);
		const { git, table, commit } = buildTableRepo();
		const jobs = ["First", "Second", "Third", "Fourth", "Fifth"];
		const at = (exemplars: Record<string, string>) =>
			table(...jobs.map((j) => row(j, exemplars[j] ?? "a.js")));
		commit(at({}), ago(30));
		git(["checkout", "-q", "-b", "side"]);
		const onSide = commit(
			at({ Second: "b.js", Third: "b.js", Fifth: "b.js" }),
			ago(3),
		);
		git(["checkout", "-q", "-"]);
		const onMain = commit(at({ Second: "c.js", Third: "c.js" }), ago(2));
		expect(() => git(["merge", "-q", "--no-edit", "side"])).toThrow();
		const merge = commit(
			at({ Second: "d.js", Third: "c.js", Fifth: "b.js" }),
			ago(1),
		);
		const r = await file({ dryRun: true });
		expect(r.status).toBe(0);
		const section = primitivesSection(r.stdout);
		expect(section.match(/row rewritten/g)).toHaveLength(6);
		expect(section.match(new RegExp(` — ${merge}\n`, "g"))).toHaveLength(1);
		expect(section).toContain(`job \`Second\` — ${merge}`);
		for (const job of ["Second", "Third", "Fifth"])
			expect(section).toContain(`job \`${job}\` — ${onSide}`);
		for (const job of ["Second", "Third"])
			expect(section).toContain(`job \`${job}\` — ${onMain}`);
	});

	it("files nothing when today's review issue is already closed, and files the next day", async () => {
		const at = "2026-10-10T07:00:00.000Z";
		const title = buildReviewTitle(localDate(new Date(at)));
		seed([
			{
				number: 6,
				title,
				state: "CLOSED",
				createdAt: "2026-10-10T06:00:00.000Z",
				body: "",
			},
		]);
		const r = await file({ at });
		expect(r.status).toBe(0);
		expect(r.stdout).toContain("#6 is today's review issue already");
		expect(readCreated()).toHaveLength(0);
		await reviewAt("2026-10-11T07:00:00.000Z");
		expect(readCreated()).toHaveLength(1);
	});

	it("lists an issue urgent 8 days under Stuck urgent with pick-next's reason, one with no labeled event at its creation's age, marked at most, not one urgent 6 days nor one whose timeline will not read, and writes no label (#2693, #3760)", async () => {
		seed([]);
		const labelled = (hours: number) => [
			{ event: "labeled", label: { name: "urgent" }, created_at: ago(hours) },
		];
		fs.writeFileSync(
			stub("urgent.json"),
			JSON.stringify([
				{ number: 50, title: "Stuck for a week", createdAt: ago(9 * 24) },
				{ number: 51, title: "Fresh enough", createdAt: ago(9 * 24) },
				{
					number: 52,
					title: "Labelled off the timeline",
					createdAt: ago(50 * 24),
				},
				{
					number: 53,
					title: "Timeline will not read",
					createdAt: ago(50 * 24),
				},
			]),
		);
		fs.writeFileSync(
			stub("timelines.json"),
			JSON.stringify({
				50: labelled(8 * 24),
				51: labelled(6 * 24),
				52: [
					{
						event: "labeled",
						label: { name: "wayfinder:map" },
						created_at: ago(50 * 24),
					},
				],
				53: "fail",
			}),
		);
		fs.mkdirSync(path.join(wfc(), ".claude", "tmp", "markers", ".pick-next"));
		fs.writeFileSync(
			path.join(
				wfc(),
				".claude",
				"tmp",
				"markers",
				".pick-next",
				"last-run.json",
			),
			JSON.stringify({
				repo: "{owner}/{repo}",
				argv: ["--json"],
				generatedAt: "2026-10-24T06:00:00Z",
				parked: [{ number: 50 }],
				frontier: [{ number: 50 }],
			}),
		);
		const r = await file({ dryRun: true });
		expect(r.status).toBe(0);
		const section = r.stdout.slice(r.stdout.indexOf("## Stuck urgent"));
		expect(section).toContain(
			"- acme/wfc#50 — `Stuck for a week` — 8 days — `parked — an away-mode refill loop skips it; a normal-mode one resumes it ahead of new work, oldest park first (pick-next, 2026-10-24T06:00:00Z)`",
		);
		expect(section).not.toContain("#51");
		expect(section).toContain(
			"- acme/wfc#52 — `Labelled off the timeline` — at most 50 days — pick-next does not say why\n",
		);
		expect(section).not.toContain("#53");
		expect(r.stdout).toMatch(
			/\*\*Not read, so missing below:\*\*\n(- .*\n)*- acme\/wfc: `#53's urgent age: /,
		);
		const calls = fs.readFileSync(stub("calls.log"), "utf8");
		expect(calls).not.toMatch(/issue edit|--(add|remove)-label|labels\/urgent/);
	});

	it("lists every open parked issue with its age, one whose label start will not read as age unknown, one labelled after the window's end as under a day, and writes no label (#2725, #3802)", async () => {
		seed([]);
		fs.writeFileSync(
			stub("parked.json"),
			JSON.stringify([
				{ number: 60, title: "Waits on a round" },
				{ number: 61, title: "Labelled off the timeline" },
				{ number: 62, title: "Parked during the filing" },
			]),
		);
		fs.writeFileSync(
			stub("timelines.json"),
			JSON.stringify({
				60: [
					{
						event: "labeled",
						label: { name: "parked" },
						created_at: ago(3 * 24 + 1),
					},
				],
				61: [],
				62: [
					{ event: "labeled", label: { name: "parked" }, created_at: ago(-1) },
				],
			}),
		);
		const r = await file({ dryRun: true });
		expect(r.status).toBe(0);
		const section = r.stdout.slice(
			r.stdout.indexOf("## Parked"),
			r.stdout.indexOf("## Still-caught"),
		);
		expect(section).toContain("- acme/wfc#60 — `Waits on a round` — 3 days\n");
		expect(section).toContain(
			"- acme/wfc#61 — `Labelled off the timeline` — age unknown: `no 'labeled' event on the timeline`\n",
		);
		expect(section).toContain(
			"- acme/wfc#62 — `Parked during the filing` — under a day\n",
		);
		const calls = fs.readFileSync(stub("calls.log"), "utf8");
		expect(calls).not.toMatch(/issue edit|--(add|remove)-label|labels\/parked/);
	});

	it("resumes a failed run from the day's kept reads, re-reading only what failed (#3765)", async () => {
		seed([]);
		fs.writeFileSync(stub("fail-review-create"), "");
		fs.writeFileSync(
			stub("parked.json"),
			JSON.stringify([
				{ number: 60, title: "Waits on a round" },
				{ number: 61, title: "Labelled off the timeline" },
			]),
		);
		fs.writeFileSync(
			stub("timelines.json"),
			JSON.stringify({
				60: [
					{
						event: "labeled",
						label: { name: "parked" },
						created_at: ago(3 * 24 + 1),
					},
				],
				61: [],
			}),
		);
		const readTimelineReads = () =>
			fs
				.readFileSync(stub("calls.log"), "utf8")
				.split("\n")
				.filter((l) => l.includes("/timeline"))
				.map((l) => l.match(/issues\/(\d+)\/timeline/)?.[1]);
		expect((await file()).status).toBe(1);
		expect(readTimelineReads()).toEqual(["60", "61"]);
		fs.rmSync(stub("fail-review-create"));
		fs.writeFileSync(stub("calls.log"), "");
		fs.writeFileSync(stub("timelines.json"), JSON.stringify({ 61: [] }));
		expect((await file()).status).toBe(0);
		expect(readTimelineReads()).toEqual(["61"]);
		expect(readCreated()[0].body).toContain(
			"- acme/wfc#60 — `Waits on a round` — 3 days\n",
		);
	});

	it("leaves the kept reads as it found them on --dry-run, and takes none of them (#3813)", async () => {
		seed([]);
		expect((await file({ dryRun: true })).status).toBe(0);
		expect(fs.existsSync(readsFile())).toBe(false);

		fs.writeFileSync(stub("fail-review-create"), "");
		expect((await file()).status).toBe(1);
		const kept = JSON.parse(fs.readFileSync(readsFile(), "utf8"));
		for (const key of Object.keys(kept.reads))
			kept.reads[key] = { line: "a stale count line" };
		const found = JSON.stringify(kept);
		fs.writeFileSync(readsFile(), found);

		const dry = await file({ dryRun: true });
		expect(dry.status).toBe(0);
		expect(dry.stdout).not.toContain("a stale count line");
		expect(fs.readFileSync(readsFile(), "utf8")).toBe(found);
	});

	describe("throughput (#5275)", () => {
		afterEach(() => vi.unstubAllEnvs());

		const readFiledBody = async () => {
			expect((await file()).status).toBe(0);
			return readCreated()[0].body as string;
		};

		it("prints the section before the stalls, flagging a served repo whose breaker opened in the window", async () => {
			seed([]);
			const served = path.join(sb.dir, "served", "dv");
			fs.mkdirSync(served, { recursive: true });
			emptyRepo.instantiate(served);
			vi.stubEnv("WFC_REFILL_DIR", buildRunEnv().WFC_REFILL_DIR);
			fs.mkdirSync(path.dirname(refillFile("x")), { recursive: true });
			fs.writeFileSync(
				refillFile(".refill-loop-control.json"),
				JSON.stringify({
					runFrom: Date.now(),
					scope: { mode: "normal", repos: [served] },
				}),
			);
			fs.writeFileSync(
				refillFile(".refill-breaker.jsonl"),
				`${JSON.stringify({
					at: new Date(Date.now() - 3_600_000).toISOString(),
					repo: served,
					event: "open",
					rate: 0.1,
					workingHours: 13,
				})}\n`,
			);
			const body = await readFiledBody();
			expect(body.indexOf("## Throughput")).toBeGreaterThan(-1);
			expect(body.indexOf("## Throughput")).toBeLessThan(
				body.indexOf("## Landing stalls"),
			);
			expect(body).toMatch(
				/^- \*\*flagged\*\* dv: commits not read, .* — breaker open since .* — 1 opened/m,
			);
		});
	});

	describe("the filing lock (#3813)", () => {
		it("takes over the lock of a filing that died", async () => {
			seed([]);
			fs.mkdirSync(path.dirname(lockFile()), { recursive: true });
			fs.writeFileSync(lockFile(), "999999999");
			expect((await file()).status).toBe(0);
			expect(readCreated()).toHaveLength(1);
		});
	});
});
