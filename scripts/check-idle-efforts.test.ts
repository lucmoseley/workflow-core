// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	ago,
	buildCheckout,
	buildNode,
	DAMAGE,
	DAMAGE_SUMMARY,
	DAY,
	dir,
	home,
	NOW,
	raiseCoreHold,
	run,
	runProgram,
	STOP_LINE,
	serveCore,
	tearHoldStore,
	withLiveLoop,
} from "./lib/check-idle-efforts-testkit.ts";
import { ledgerPath, record } from "./lib/dispatch-ledger.js";
import { readJsonl } from "./lib/jsonl.js";
import { PROBE_HELD } from "./lib/launch-room.js";
import { noop } from "./lib/noop.js";
import { writeParkedBy } from "./lib/parked.js";
import { launchOrResume } from "./lib/refill-batch.js";
import { buildPauseText } from "./lib/refill-decide.js";

const buildLaunch = (n: number, at: number) => ({
	ts: ago(at),
	issues: [n],
	model: "opus",
	prompt: `/implement ${n}`,
	session: null,
	jobId: `job${n}`,
});

const LIMIT_PARK_CAP = 2;

const PARKED_LABELS = ["takes:implement", "parked"];

describe("check-idle-efforts.js", () => {
	it("reads a shared tracker once, its latest launch across checkouts, a held launch as running, and a stopped loop as serving nothing", async () => {
		buildCheckout("core-a", "o/core", [buildLaunch(1, 5 * DAY)]);
		buildCheckout("core-b", "o/core", [
			buildLaunch(1, DAY),
			buildLaunch(2, 30 * 60 * 1000),
		]);
		buildCheckout("prod", "o/product");
		const r = await run({
			"o/core": [buildNode(1), buildNode(2), buildNode(3)],
			"o/product": [buildNode(8, ["takes:implement", "urgent"])],
		});
		expect(r.calls.sort()).toEqual(["o/core", "o/product"]);
		expect(r.out).toContain(STOP_LINE);
		expect(r.out).toContain(
			"o/core: 1 idle past 2 days (the refill loop does not serve it; no scope change on record); oldest #3 (issue 3), idle 10.0 days; skip reason: none, the launch filter passes it",
		);
		expect(r.out).toContain("  urgent #8 (issue 8), idle 10.0 days");
		expect(r.out).toContain("WARN:");
	});

	it("reads a limit hold's row as no running launch, so a stopped loop's held ticket still alarms (#3785)", async () => {
		buildCheckout("prod", "o/product", [
			{
				...buildLaunch(8, 3 * DAY),
				heldUntil: new Date(Date.now() + 5 * DAY).toISOString(),
			},
		]);
		const r = await run({ "o/product": [buildNode(8)] }, ["--json"]);
		expect(JSON.parse(r.stdout).trackers).toEqual([
			expect.objectContaining({
				repo: "o/product",
				idle: [expect.objectContaining({ number: 8 })],
			}),
		]);
	});

	it("reads a limit hold's row as no launch, so a hold rewritten after a failed resume does not restart its age (#3838)", async () => {
		buildCheckout("prod", "o/product", [
			buildLaunch(8, 5 * DAY),
			{
				...buildLaunch(8, DAY),
				heldUntil: new Date(NOW + 5 * DAY).toISOString(),
			},
		]);
		const r = await run({ "o/product": [buildNode(8)] }, ["--json"]);
		expect(JSON.parse(r.stdout).trackers).toEqual([
			expect.objectContaining({
				idle: [expect.objectContaining({ number: 8, idleMs: 5 * DAY })],
			}),
		]);
	});

	it("names a live loop's launch held on its limit past 2 days, and leaves a working one and one held under 2 days out (#3838)", async () => {
		const root = path.join(home, "prod");
		buildCheckout("prod", "o/product", [
			buildLaunch(1, 9 * DAY),
			buildLaunch(2, 9 * DAY),
			buildLaunch(3, 9 * DAY),
		]);
		const refill = path.join(dir, "refill");
		fs.mkdirSync(refill, { recursive: true });
		const buildLoopLaunch = (n: number, stoppedFor?: number) => ({
			root,
			issues: [n],
			prompt: `/implement ${n}`,
			seat: "/s1",
			jobId: `job${n}`,
			launchedAt: NOW - 9 * DAY,
			finishedAt: null,
			...(stoppedFor !== undefined && {
				limitHeld: {
					at: NOW - stoppedFor,
					sessionId: "s",
					cwd: root,
					limit: { bar: "weekly", resets: "Fri" },
				},
			}),
		});
		fs.writeFileSync(
			path.join(refill, ".refill-loop-state.json"),
			JSON.stringify({
				launches: [
					buildLoopLaunch(1, 5 * DAY),
					buildLoopLaunch(2, DAY),
					buildLoopLaunch(3),
				],
			}),
		);
		await withLiveLoop(refill, async () => {
			const r = await run({
				"o/product": [buildNode(1), buildNode(2), buildNode(3)],
			});
			expect(r.out).toContain(
				"o/product: 1 idle past 2 days (the refill loop does not serve it; no scope change on record); oldest #1 (issue 1), idle 5.0 days; skip reason: stopped on its weekly limit (reset Fri)",
			);
		});
	});

	describe("a parked ticket on its session's full seat, as the loop's state holds it (#3850)", () => {
		const seedHoldInState = () => {
			buildCheckout("prod", "o/product", [buildLaunch(8, 4 * DAY)]);
			const refill = path.join(dir, "refill");
			fs.mkdirSync(refill, { recursive: true });
			fs.writeFileSync(
				path.join(refill, ".refill-loop-state.json"),
				JSON.stringify({
					launches: [],
					held: [
						{
							root: path.join(home, "prod"),
							number: 8,
							why: "parked: its session's seat /s2 is full",
							since: NOW - 3 * DAY,
						},
					],
				}),
			);
			return refill;
		};

		it("names it from its start with a live loop", async () => {
			await withLiveLoop(seedHoldInState(), async () => {
				const r = await run({ "o/product": [buildNode(8, PARKED_LABELS)] });
				expect(r.out).toContain(
					"oldest #8 (issue 8), idle 3.0 days; skip reason: parked: its session's seat /s2 is full",
				);
			});
		});

		it("leaves it out with the loop stopped, naming the stop, as no seat is read", async () => {
			seedHoldInState();
			const r = await run({ "o/product": [buildNode(8, PARKED_LABELS)] });
			expect(r.out).toContain(STOP_LINE);
			expect(r.out).toContain("o/product: none idle past 2 days");
		});
	});

	describe("a ticket held at the limit-cap parks' cap (#3840)", () => {
		const held =
			"#8 (issue 8), idle 3.0 days; skip reason: parked: 2 limit-cap";

		function parkedCheckout(limitParks?: number) {
			buildCheckout("prod", "o/product", [buildLaunch(8, 4 * DAY)]);
			const root = path.join(home, "prod");
			writeParkedBy("s", [8], { root, limitParks });
			const when = new Date(NOW - 3 * DAY);
			const marker = path.join(root, ".claude", "tmp", "markers", ".parked-s");
			fs.utimesSync(marker, when, when);
			return marker;
		}

		it("names it with the loop stopped", async () => {
			parkedCheckout(LIMIT_PARK_CAP);
			const r = await run({ "o/product": [buildNode(8, PARKED_LABELS)] });
			expect(r.out).toContain(STOP_LINE);
			expect(r.out).toContain(held);
		});

		it("reports a tracker whose markers will not read as unread, never as no hold", async () => {
			parkedCheckout(LIMIT_PARK_CAP);
			const markers = path.join(home, "prod", ".claude", "tmp", "markers");
			fs.chmodSync(markers, 0o300);
			try {
				const r = await run({ "o/product": [buildNode(8, PARKED_LABELS)] });
				expect(r.out).toMatch(/o\/product: unread — EACCES.*scandir/);
			} finally {
				fs.chmodSync(markers, 0o700);
			}
		});

		it("reports a tracker with one marker that will not read as unread, never as no hold (#3893)", async () => {
			const marker = parkedCheckout(LIMIT_PARK_CAP);
			fs.chmodSync(marker, 0o000);
			try {
				const r = await run({ "o/product": [buildNode(8, PARKED_LABELS)] });
				expect(r.out).toMatch(/o\/product: unread — EACCES.*\.parked-s/);
			} finally {
				fs.chmodSync(marker, 0o600);
			}
		});

		it("still leaves out a parked question, its marker holding no count", async () => {
			parkedCheckout();
			const r = await run({ "o/product": [buildNode(8, PARKED_LABELS)] });
			expect(r.out).toContain("o/product: none idle past 2 days");
		});
	});

	it("emits the same findings under --json", async () => {
		buildCheckout("prod", "o/product");
		const r = await run({ "o/product": [buildNode(8)] }, ["--json"]);
		const json = JSON.parse(r.stdout);
		expect(json.outcome).toBe("WARN");
		expect(json.loopRunning).toBe(false);
		expect(json.trackers).toEqual([
			expect.objectContaining({
				repo: "o/product",
				served: false,
				idle: [expect.objectContaining({ number: 8, skip: null })],
			}),
		]);
	});

	it("names a tracker that will not read as unread, never as none idle, and does not gate", async () => {
		buildCheckout("gone", "o/gone");
		const r = await run({});
		expect(r.out).toContain(
			"o/gone: unread — HTTP 404: Could not resolve to a Repository",
		);
		expect(r.out).not.toContain("none idle");
	});

	it("dates a parked issue resumed by the loop from its resume, not its first launch (#3704)", async () => {
		buildCheckout("core", "o/core", [buildLaunch(1, 3 * DAY)]);
		const root = path.join(home, "core");
		const { launched } = launchOrResume(
			[
				{
					root,
					issues: [1],
					prompt: "/implement 1",
					model: "opus",
					seat: "/home/u/.claude2",
					reason: "soonest reset",
					parkedRoute: {
						resume: {
							seat: "/home/u/.claude2",
							sessionId: "s-1",
							cwd: root,
						},
					},
				},
			],
			{
				readActsBefore: () => ({}),
				resume: () => ({
					failed: null,
					jobId: "job1b",
					sessionId: "s-1",
					copy: false,
				}),
				admitResume: () => null,
				stagger: noop,
				recordLaunch: record,
				launchFresh: () => ({ launched: [], refused: [] }),
				log: noop,
				now: () => NOW - DAY,
			},
		);
		expect(readJsonl(ledgerPath(root))?.rows.at(-1)?.ts).toBe(
			new Date(launched[0].launchedAt).toISOString(),
		);
		const r = await run({ "o/core": [buildNode(1)] });
		expect(r.out).toContain("o/core: none idle past 2 days");
	});

	describe("a served checkout's repo hold, read as the loop reads it (#3898)", () => {
		it("names a probe hold beside the oldest of a held checkout, not rank", async () => {
			const refill = serveCore();
			raiseCoreHold(refill, "probe");
			await withLiveLoop(refill, async () => {
				const r = await run({ "o/core": [buildNode(3)] });
				expect(r.out).toContain(`skip reason: ${PROBE_HELD}`);
				expect(r.out).not.toContain("rank");
			});
		});

		const writeLastIdle = (refill: string, reason: string) =>
			fs.writeFileSync(
				path.join(refill, ".refill-loop-state.json"),
				JSON.stringify({
					launches: [],
					lastTick: {
						at: NOW,
						summary: `idle: ${reason}`,
						idle: { reason, detail: "" },
					},
				}),
			);

		it("names a pause off its control and how to end it, not rank, ahead of the first paused tick (#3920)", async () => {
			const refill = serveCore();
			const controlPath = path.join(refill, ".refill-loop-control.json");
			const paused = { by: "founder", at: NOW };
			fs.writeFileSync(
				controlPath,
				JSON.stringify({
					...JSON.parse(fs.readFileSync(controlPath, "utf8")),
					paused,
				}),
			);
			await withLiveLoop(refill, async () => {
				const r = await run({ "o/core": [buildNode(3)] });
				expect(r.out).toContain(buildPauseText(paused));
				expect(r.out).toContain("set --resume");
				expect(r.out).not.toContain("rank");
			});
		});

		it("names a last tick's spent seats, not rank, and rank where it only wanted a slot (#3920)", async () => {
			const refill = serveCore();
			await withLiveLoop(refill, async () => {
				writeLastIdle(refill, "every seat is spent; a resume is due");
				const spent = await run({ "o/core": [buildNode(3)] });
				expect(spent.out).toContain("every seat is spent; a resume is due");
				expect(spent.out).not.toContain("rank");
				writeLastIdle(refill, "no free slot");
				const slot = await run({ "o/core": [buildNode(3)] });
				expect(slot.out).toContain("so it waits on rank");
			});
		});

		const writeProbeBrokenRoots = (refill: string, roots: string[]) =>
			fs.writeFileSync(
				path.join(refill, ".refill-loop-state.json"),
				JSON.stringify({ launches: [], probeBrokenRoots: roots }),
			);

		it("names the hold where the tick's probe failed with no hold on file, and rank once it passes again (#3903)", async () => {
			const refill = serveCore();
			writeProbeBrokenRoots(refill, [path.join(home, "core")]);
			await withLiveLoop(refill, async () => {
				const failing = await run({ "o/core": [buildNode(3)] });
				expect(failing.out).toContain(`skip reason: ${PROBE_HELD}`);
				expect(failing.out).not.toContain("rank");

				writeProbeBrokenRoots(refill, []);
				const passing = await run({ "o/core": [buildNode(3)] });
				expect(passing.out).toContain("so it waits on rank");
			});
		});

		it("still names rank in an unheld served checkout", async () => {
			const refill = serveCore();
			await withLiveLoop(refill, async () => {
				const r = await run({ "o/core": [buildNode(3)] });
				expect(r.out).toContain("so it waits on rank");
			});
		});

		it("still names rank under a park hold, which stops no launch", async () => {
			const refill = serveCore();
			raiseCoreHold(refill, "park");
			await withLiveLoop(refill, async () => {
				const r = await run({ "o/core": [buildNode(3)] });
				expect(r.out).toContain("so it waits on rank");
			});
		});

		it("reports a hold store that will not read, never reading it silently as no hold", async () => {
			const refill = serveCore();
			tearHoldStore(refill);
			await withLiveLoop(refill, async () => {
				const r = await run({ "o/core": [buildNode(3)] }, ["--json"]);
				expect(JSON.parse(r.stdout).findings).toContainEqual(
					expect.objectContaining({
						tag: "REFILL-LOOP-FILE-DAMAGED",
						message: expect.stringContaining("torn.json: not a hold"),
					}),
				);
			});
		});
	});

	it.each(DAMAGE)(
		"prints the line for damaged %s on a plain run (#3918)",
		async (_, damage, says) => {
			const refill = serveCore();
			damage(refill);
			await withLiveLoop(refill, async () => {
				const r = await run({ "o/core": [] });
				expect(r.out).toContain("Refill loop file damaged: ");
				for (const text of says) expect(r.out).toContain(text);
				expect(r.out).toContain(DAMAGE_SUMMARY);
			});
		},
	);

	it("hands the damage line to the morning review's --json reader (#3918)", async () => {
		const refill = serveCore();
		fs.writeFileSync(path.join(refill, ".refill-loop-state.json"), "{");
		await withLiveLoop(refill, async () => {
			const r = await run({ "o/core": [] }, ["--json"]);
			expect(JSON.parse(r.stdout).damaged).toEqual([
				expect.stringContaining(".refill-loop-state.json is damaged ("),
			]);
		});
	});

	describe("a tracker whose every served hold store is unread (#3918)", () => {
		it("names no rank where a file in it is torn", async () => {
			const refill = serveCore();
			tearHoldStore(refill);
			await withLiveLoop(refill, async () => {
				const r = await run({ "o/core": [buildNode(3)] });
				expect(r.out).toContain(
					"skip reason: none, the launch filter passes it; a hold store would not read, and the loop reads that as no hold",
				);
				expect(r.out).not.toContain("rank");
			});
		});

		it("names no rank where it will not list", async () => {
			const refill = serveCore();
			raiseCoreHold(refill, "park");
			const [name = ""] = fs.readdirSync(path.join(refill, "repo-holds"));
			const store = path.join(refill, "repo-holds", name);
			fs.chmodSync(store, 0o300);
			try {
				await withLiveLoop(refill, async () => {
					const r = await run({ "o/core": [buildNode(3)] });
					expect(r.out).toMatch(/Refill loop file damaged: .*EACCES/);
					expect(r.out).toContain(
						"repair the directory, as no hold in it reads",
					);
					expect(r.out).not.toContain("lift its id");
					expect(r.out).toContain("the loop reads that as no hold");
					expect(r.out).not.toContain("rank");
				});
			} finally {
				fs.chmodSync(store, 0o700);
			}
		});
	});

	it("is BROKEN on a bad flag, exit 2, reading no tracker", async () => {
		buildCheckout("core", "o/core");
		const r = await runProgram({ "o/core": [buildNode(1)] }, ["--bogus"]);
		expect(r.status).toBe(2);
		expect(r.stdout).toBe("");
		expect(r.stderr).toContain("BROKEN: unknown flag: --bogus");
		expect(r.stderr).toContain(
			"usage: node check-idle-efforts.js [--notify] [--json]",
		);
		expect(fs.existsSync(path.join(dir, "calls.log"))).toBe(false);
	});

	it("is OK where nothing is idle and the loop runs", async () => {
		buildCheckout("core", "o/core", [buildLaunch(1, DAY)]);
		const refill = path.join(dir, "refill");
		fs.mkdirSync(refill, { recursive: true });
		await withLiveLoop(refill, async () => {
			const r = await run({ "o/core": [buildNode(1)] });
			expect(r.out).toContain("OK: no effort idle past 2 days.");
		});
	});

	it("warns of a stopped loop on a plain run with nothing idle (#3892)", async () => {
		buildCheckout("core", "o/core", [buildLaunch(1, DAY)]);
		const r = await run({ "o/core": [buildNode(1)] });
		expect(r.out).toContain(STOP_LINE);
		expect(r.out).toContain("WARN: 1 finding(s)");
	});
});
