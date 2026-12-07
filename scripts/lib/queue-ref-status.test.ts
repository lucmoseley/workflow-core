// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { defineTemplate } from "./git-fixture.ts";
import { redPathAtRest } from "./lander-records.js";
import type { QueueEvent } from "./queue-log.js";
import { buildQueueRefLine, readQueueRefStates } from "./queue-ref-status.js";
import { gitTrimmedIn } from "./repo-tree-testkit.ts";

const SINCE = Date.parse("2026-11-01T00:00:00Z");
const REF = "refs/heads/queue/alpha";

let root: string;
let tree: string;
let seed: string;
let member: string;
let merged: string;
let later: string;

const git = (...args: string[]) => gitTrimmedIn(root, ...args);

const commitIn = (at: string, name: string) => {
	const g = (...args: string[]) => gitTrimmedIn(at, ...args);
	fs.writeFileSync(path.join(at, `${name}.txt`), name);
	g("add", "-A");
	g("commit", "-qm", name);
	return g("rev-parse", "HEAD");
};

const markers = () => path.join(root, ".claude", "tmp", "markers");
const short = (sha: string) => sha.slice(0, 9);

const history = defineTemplate((dir) => {
	const g = (...args: string[]) => gitTrimmedIn(dir, ...args);
	g("init", "-q", "-b", "main");
	g("config", "user.email", "t@t");
	g("config", "user.name", "t");
	const base = commitIn(dir, "seed");
	const side = commitIn(dir, "member");
	commitIn(dir, "later");
	g("checkout", "-q", "--detach", base);
	g("merge", "-q", "--no-ff", "--no-edit", side);
});

beforeEach(() => {
	root = history.instantiate(
		fs.mkdtempSync(path.join(os.tmpdir(), "queue-ref-status-")),
	);
	merged = git("rev-parse", "HEAD");
	seed = git("rev-parse", "HEAD^1");
	member = git("rev-parse", "HEAD^2");
	later = git("rev-parse", "main");
	tree = path.join(root, ".claude", "worktrees", "alpha");
	fs.mkdirSync(tree, { recursive: true });
	fs.writeFileSync(path.join(tree, ".git"), "gitdir: elsewhere\n");
	fs.utimesSync(path.join(tree, ".git"), SINCE / 1000, SINCE / 1000);
	fs.mkdirSync(markers(), { recursive: true });
});

afterEach(() => {
	fs.rmSync(root, { recursive: true, force: true });
});

const buildRow = (min: number, event: QueueEvent, sha: string, ref = REF) => ({
	at: SINCE + min * 60_000,
	event,
	ref,
	sha,
});

const buildAlphaBatch = (over: Record<string, unknown>) => ({
	slot: 0,
	members: [{ name: "alpha", sha: member, pushedAt: 1 }],
	deferred: [],
	dropped: [],
	onto: seed,
	integration: null,
	phase: "merging",
	...redPathAtRest(),
	...over,
});

const buildBatch = (over: Record<string, unknown>) => ({
	line: [buildAlphaBatch(over)],
	search: null,
	depth: 2,
});

interface Fixture {
	waiting?: string | null;
	rows?: ReturnType<typeof buildRow>[];
	batch?: object | string;
	drops?: object[] | string;
	dropped?: { ref: string; sha: string }[];
	trackerDropped?: { ref: string; sha: string; remote: string }[];
	main?: string | null;
	green?: string[];
}

const write = (name: string, v: object | string | undefined) => {
	if (v !== undefined)
		fs.writeFileSync(
			path.join(markers(), name),
			typeof v === "string" ? v : JSON.stringify(v),
		);
};

function lines(f: Fixture) {
	write(".queue-lander-batch.json", f.batch);
	write(".queue-lander-drops.json", f.drops);
	if (f.green)
		fs.writeFileSync(
			path.join(markers(), ".landing-green-ledger"),
			f.green.map((s) => `${s} 2026-11-02T00:00:00Z\n`).join(""),
		);
	const waiting = f.waiting === undefined ? member : f.waiting;
	return readQueueRefStates(
		root,
		tree,
		{
			main: f.main === undefined ? seed : f.main,
			queue:
				waiting === null ? [] : [{ name: "alpha", sha: waiting, pushedAt: 1 }],
			dropped: f.dropped ?? [],
			trackerDropped: f.trackerDropped ?? [],
		},
		f.rows ?? [],
	).map(buildQueueRefLine);
}

describe("a waiting ref", () => {
	it("reads as queued where no batch is live", () => {
		expect(lines({ rows: [buildRow(1, "enqueue", member)] })).toEqual([
			`queued: queue/alpha at ${short(member)} — waiting for the lander's next batch`,
		]);
	});

	it("reads as testing in the live batch at its snapshot sha main does not hold", () => {
		expect(
			lines({
				rows: [buildRow(1, "enqueue", member), buildRow(2, "take", member)],
				batch: buildBatch({ phase: "testing", integration: merged }),
			}),
		).toEqual([
			`testing: queue/alpha at ${short(member)} — in the lander's batch under test`,
		]);
	});

	it("reads as landed at the batch's integration once main holds its snapshot, before the lander records it", () => {
		expect(
			lines({
				rows: [buildRow(1, "enqueue", member), buildRow(2, "take", member)],
				batch: buildBatch({ phase: "testing", integration: merged }),
				main: merged,
			}),
		).toEqual([
			`landed: queue/alpha at ${short(member)} — on main at ${short(merged)}`,
		]);
	});

	it("names the walk's failure where git cannot say whether main holds its snapshot", () => {
		const [line] = lines({
			batch: buildBatch({ phase: "testing", integration: merged }),
			main: "f".repeat(40),
		});
		expect(line).toMatch(
			new RegExp(
				`^testing or landed: queue/alpha at ${short(member)} — could not walk main: fatal: [^\\n]+$`,
			),
		);
	});

	it("reads as queued where it moved after its snapshot, naming the snapshot", () => {
		expect(
			lines({
				waiting: later,
				rows: [
					buildRow(1, "enqueue", member),
					buildRow(2, "take", member),
					buildRow(3, "enqueue", later),
				],
				batch: buildBatch({ phase: "testing", integration: merged }),
			}),
		).toEqual([
			`queued: queue/alpha at ${short(later)} — moved past its snapshot ${short(member)} in the batch under test, so it waits for the next batch, or for this one to take it should its test reach no verdict or it merge again onto a moved base`,
		]);
	});

	it("reads as queued for its own batch's retake where it moved after the snapshot of a batch not yet merged (#5436)", () => {
		expect(
			lines({
				waiting: later,
				rows: [
					buildRow(1, "enqueue", member),
					buildRow(2, "take", member),
					buildRow(3, "enqueue", later),
				],
				batch: buildBatch({ phase: "merging", integration: null }),
			}),
		).toEqual([
			`queued: queue/alpha at ${short(later)} — moved past its snapshot ${short(member)} in a batch not yet merged, which takes it at this sha`,
		]);
	});

	it("reads as testing in a batch behind the head, and landed off a landed one beside it (#4556)", () => {
		const behind = {
			line: [
				buildAlphaBatch({
					members: [{ name: "beta", sha: later, pushedAt: 3 }],
					phase: "testing",
					integration: merged,
				}),
				buildAlphaBatch({ slot: 1, phase: "testing", integration: later }),
			],
			search: null,
			depth: 2,
		};
		expect(lines({ waiting: member, batch: behind })).toEqual([
			`testing: queue/alpha at ${short(member)} — in the lander's batch under test`,
		]);
	});

	it("reads as queued where the batch left it out", () => {
		expect(
			lines({ batch: buildBatch({ deferred: ["alpha"], phase: "testing" }) }),
		).toEqual([
			`queued: queue/alpha at ${short(member)} — waiting for the lander's next batch`,
		]);
	});

	it("says so where the batch record is torn, claiming neither state", () => {
		expect(lines({ batch: '{"members": [' })).toEqual([
			`queued or testing: queue/alpha at ${short(member)} — the batch record is torn, so whether the batch under test holds it is unknown`,
		]);
	});

	it("says so where the log has it taken but no batch record exists", () => {
		expect(
			lines({
				rows: [buildRow(1, "enqueue", member), buildRow(2, "take", member)],
			}),
		).toEqual([
			`queued or testing: queue/alpha at ${short(member)} — the queue log has it taken, but there is no batch record to say whether the batch under test holds it`,
		]);
	});
});

describe("a landed ref", () => {
	it("names the main sha off the batch record", () => {
		expect(
			lines({
				waiting: null,
				rows: [buildRow(1, "take", member), buildRow(2, "land", member)],
				batch: buildBatch({ phase: "landed", integration: merged }),
			}),
		).toEqual([
			`landed: queue/alpha at ${short(member)} — on main at ${short(merged)}`,
		]);
	});

	it("names the main sha off the green ledger and main's first-parent path once the batch record moved on", () => {
		expect(
			lines({
				waiting: null,
				rows: [buildRow(2, "land", member)],
				batch: buildBatch({
					members: [{ name: "beta", sha: later, pushedAt: 3 }],
				}),
				main: merged,
				green: [merged],
			}),
		).toEqual([
			`landed: queue/alpha at ${short(member)} — on main at ${short(merged)}`,
		]);
	});

	it("says so where neither record names the main sha", () => {
		expect(
			lines({
				waiting: null,
				rows: [buildRow(2, "land", member)],
				main: merged,
			}),
		).toEqual([
			`landed: queue/alpha at ${short(member)} — on main, but neither the batch record nor the green ledger names the main sha it reached`,
		]);
	});

	it("names the walk's failure, blaming no record", () => {
		const [line] = lines({
			waiting: null,
			rows: [buildRow(2, "land", "f".repeat(40))],
			main: merged,
		});
		expect(line).toMatch(
			/^landed: queue\/alpha at fffffffff — on main, but could not walk main: fatal: [^\n]+$/,
		);
	});

	it("reads a ref still at its landed sha as landed, and a later push as queued", () => {
		expect(
			lines({
				rows: [buildRow(1, "enqueue", member), buildRow(2, "land", member)],
				main: merged,
				green: [merged],
			}),
		).toHaveLength(1);
		expect(
			lines({
				waiting: later,
				rows: [buildRow(2, "land", member), buildRow(3, "enqueue", later)],
				main: merged,
				green: [merged],
			}),
		).toEqual([
			`landed: queue/alpha at ${short(member)} — on main at ${short(merged)}`,
			`queued: queue/alpha at ${short(later)} — waiting for the lander's next batch`,
		]);
	});

	it("reads another ref's rows, or its own from before the worktree was made, as none of its own", () => {
		expect(
			lines({
				waiting: null,
				rows: [
					buildRow(2, "land", member, "refs/heads/queue/beta"),
					buildRow(-1, "land", member),
				],
			}),
		).toEqual([]);
	});
});

describe("a dropped ref", () => {
	const buildDrop = (over: Record<string, unknown> = {}) => ({
		name: "alpha",
		sha: member,
		ref: "dropped/alpha",
		onto: seed,
		cause: { kind: "conflict", name: "alpha", files: ["x"] },
		ticket: 77,
		at: SINCE + 60_000,
		state: "ticketed",
		decidedAt: SINCE + 60_000,
		...over,
	});
	const open = { ticket: null, state: "open" };
	const why = () =>
		`\n  dropped because, merged alone onto \`main\` at ${seed}, it conflicts with \`main\` in:\n- \`x\``;

	it("prints a red drop's CI runs and failing tests' errors as its fix ticket does (#4857)", () => {
		const cause = {
			kind: "red",
			name: "alpha",
			files: [],
			iso: "i0",
			runs: [31, 32],
			mainRun: 7,
			failures: [{ file: "x.test.ts", test: "a > b", message: "expected 1" }],
		};

		const [line] = lines({
			waiting: null,
			rows: [buildRow(2, "drop", member)],
			drops: [buildDrop({ cause })],
		});

		expect(line).toContain(
			"Its red CI runs: 31, 32. `main` passed the whole suite in CI run 7. `gh run view <run>` reads one.",
		);
		expect(line).toContain("```text\nx.test.ts > a > b\n  expected 1\n```");
	});

	it("names its fix ticket, dropped ref, cause and evidence off the drop record", () => {
		expect(
			lines({
				waiting: null,
				rows: [buildRow(2, "drop", member)],
				drops: [buildDrop()],
			}),
		).toEqual([
			`dropped: queue/alpha at ${short(member)} — fix ticket #77; kept as dropped/alpha${why()}`,
		]);
	});

	it("reads an unticketed drop as returned to this session, from a drop the log missed (#4950)", () => {
		expect(
			lines({
				waiting: null,
				drops: [buildDrop({ ref: `dropped/alpha-${short(member)}`, ...open })],
			}),
		).toEqual([
			`dropped: queue/alpha at ${short(member)} — returned to this session; no ticket while it works; kept as dropped/alpha-${short(member)}${why()}`,
		]);
	});

	it("reads a drop whose filing was refused as having no fix ticket, naming the refusal, and as held once a newer push waits", () => {
		const refused = buildDrop({ ...open, filingRefused: "rule:x refused it" });

		expect(lines({ waiting: null, drops: [refused] })).toEqual([
			`dropped: queue/alpha at ${short(member)} — no fix ticket, its filing refused, tried again each lander run: rule:x refused it; kept as dropped/alpha${why()}`,
		]);
		expect(lines({ waiting: seed, drops: [refused] })[0]).toBe(
			`dropped: queue/alpha at ${short(member)} — held: a newer push waits; kept as dropped/alpha${why()}`,
		);
	});

	it("reads an unticketed drop as held where a newer push of the queue ref waits (#4950)", () => {
		expect(lines({ waiting: seed, drops: [buildDrop(open)] })[0]).toBe(
			`dropped: queue/alpha at ${short(member)} — held: a newer push waits; kept as dropped/alpha${why()}`,
		);
	});

	it("reads a settled drop with the ref and sha that settled it, its dropped ref reaped or not (#4950, #7117)", () => {
		const how = "the dropped tip is in its history";
		const onMain = {
			state: "settled",
			settled: { ref: "main", sha: seed, how },
			reapedAt: SINCE + 120_000,
		};
		const onQueue = {
			state: "settled",
			settled: { ref: "queue/beta", sha: seed, how },
		};

		expect(lines({ waiting: null, drops: [buildDrop(onMain)] })).toEqual([
			`dropped: queue/alpha at ${short(member)} — settled in main at ${short(seed)}`,
		]);
		expect(lines({ waiting: null, drops: [buildDrop(onQueue)] })).toEqual([
			`dropped: queue/alpha at ${short(member)} — settled in queue/beta at ${short(seed)}; kept as dropped/alpha${why()}`,
		]);
	});

	it("names its closed fix ticket where a record from before settling has its dropped ref reaped", () => {
		expect(
			lines({
				waiting: null,
				rows: [buildRow(2, "drop", member)],
				drops: [buildDrop({ reapedAt: SINCE + 120_000 })],
			}),
		).toEqual([
			`dropped: queue/alpha at ${short(member)} — fix ticket #77 (closed), dropped ref reaped`,
		]);
	});

	it("reads an earlier session's drop of the same worktree name as none of its own", () => {
		expect(
			lines({ waiting: null, drops: [buildDrop({ at: SINCE - 60_000 })] }),
		).toEqual([]);
	});

	it("names the dropped ref off the remote where the drop record holds no entry, matching only its own names", () => {
		expect(
			lines({
				waiting: null,
				rows: [buildRow(2, "drop", member)],
				drops: [],
				dropped: [
					{ ref: "dropped/alpha-x", sha: member },
					{ ref: `dropped/alpha-${short(member)}`, sha: member },
				],
			}),
		).toEqual([
			`dropped: queue/alpha at ${short(member)} — kept as dropped/alpha-${short(member)} on origin; the drop record holds no entry for it, so its cause and fix ticket are unknown`,
		]);
	});

	it("names the tracker's remote where only it holds the dropped ref, with or without a drop record (#5629)", () => {
		const trackerDropped = [
			{ ref: "dropped/alpha", sha: member, remote: "archive" },
		];

		expect(
			lines({
				waiting: null,
				rows: [buildRow(2, "drop", member)],
				drops: [],
				trackerDropped,
			}),
		).toEqual([
			`dropped: queue/alpha at ${short(member)} — kept as dropped/alpha on archive; the drop record holds no entry for it, so its cause and fix ticket are unknown`,
		]);
		expect(
			lines({
				waiting: null,
				rows: [buildRow(2, "drop", member)],
				drops: [buildDrop()],
				trackerDropped,
			}),
		).toEqual([
			`dropped: queue/alpha at ${short(member)} — fix ticket #77; kept as dropped/alpha on archive${why()}`,
		]);
	});

	it("says so where the drop record is torn", () => {
		expect(
			lines({
				waiting: null,
				rows: [buildRow(2, "drop", member)],
				drops: "[{",
			}),
		).toEqual([
			`dropped: queue/alpha at ${short(member)} — no dropped ref holds it; the drop record is torn, so its cause and fix ticket are unknown`,
		]);
	});
});
