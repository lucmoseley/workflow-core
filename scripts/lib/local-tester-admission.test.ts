// @vitest-environment node

import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { writeLoadavg } from "./admission-testkit.ts";
import { readWholeRuns } from "./lander-run-record.js";
import { chargeMb as launchChargeMb } from "./launch-charge.js";
import { localTester, readLiveLanders } from "./local-tester.js";
import {
	BATCH0,
	commit,
	config,
	localTesterSandbox,
	passing,
	recordingExec,
	tmp,
	work,
	write,
} from "./local-tester-testkit.ts";
import { markersDir } from "./marker-root.js";
import { buildMeminfo, buildWindowsMinute } from "./meminfo-fake.ts";
import { writePsStub } from "./ps-stub.js";
import { queueExitLogPath } from "./queue-exit-log.js";
import { shellQuote } from "./sh-quote.mts";
import { WHOLE_SUITE_WORKERS } from "./suite-bounded.js";
import { EARLYOOM_FLOOR_MB, rungMb, suiteRungMb } from "./suite-ladder.js";
import { queueSeat } from "./suite-queue.js";
import { type QueuePlace, suiteSlot } from "./suite-slot.js";
import { admitted } from "./suite-slot-fake.ts";
import { WINDOWS_FLOOR_MB } from "./windows-memory.js";
import { restoreStderr, spyStderr } from "./write-fd-testkit.ts";

localTesterSandbox();

const PART_WEIGHT = { resolvedFiles: 2, wholeSlot: false };
// guess: long enough for a second poll, #8558
const ShutSoon = { timeoutMs: 30, pollMs: 10 };
const readQueueExits = () =>
	fs
		.readFileSync(String(queueExitLogPath(work)), "utf8")
		.trim()
		.split("\n")
		.map((l) => JSON.parse(l));
const WHOLE = { chargeMb: launchChargeMb({ kind: "lander", files: [] }) };

it("holds one slot for the run and releases it, and never runs past a shut gate", async () => {
	const { log, admit } = admitted();
	await localTester({ root: work, admit, exec: recordingExec().exec }).verdict(
		BATCH0,
		passing,
	);
	expect(log[0]).toBe("hold");
	expect(log.at(-1)).toBe("release");
	expect(log.filter((l) => l === "release")).toHaveLength(1);

	const ran = path.join(tmp, "ran");
	config({ commands: { test: `touch ${shellQuote(ran)}` } });
	const touching = commit("touching");
	const shut = await localTester({
		root: work,
		admit: () =>
			suiteSlot({
				...WHOLE,
				gate: () => ({ limb: "count" }),
				memory: () => ({ ok: true, mb: Number.MAX_SAFE_INTEGER }),
				...ShutSoon,
				queueDir: tmp,
			}),
		exec: recordingExec().exec,
	}).verdict(BATCH0, touching);
	expect(shut).toEqual({
		kind: "unknown",
		reason: expect.stringMatching(/^no suite slot/),
		transient: true,
	});
	expect(fs.existsSync(ran)).toBe(false);
	expect(
		fs.readdirSync(tmp).filter((f) => f.startsWith("wfc-suite-queue-")),
	).toEqual([]);
});

it("admits only with the gate open, its turn come and the memory there", async () => {
	const open = {
		...WHOLE,
		gate: () => null,
		queueDir: tmp,
		...ShutSoon,
	};
	expect(
		await suiteSlot({ ...open, memory: () => ({ ok: true, mb: 0 }) }),
	).toMatchObject({ ok: false });
	expect(
		await suiteSlot({ ...open, memory: () => ({ ok: false, error: "gone" }) }),
	).toMatchObject({
		ok: false,
		reason: expect.stringContaining("memory unread: gone"),
	});

	const slot = await suiteSlot({
		...open,
		memory: () => ({ ok: true, mb: Number.MAX_SAFE_INTEGER }),
	});
	expect(slot.ok).toBe(true);
	const readMarkers = () =>
		fs.readdirSync(tmp).filter((f) => f.startsWith("wfc-suite-queue-"));
	expect(readMarkers()).toHaveLength(1);
	if (slot.ok) slot.release();
	expect(readMarkers()).toEqual([]);
});

it("refuses at the ceiling on the limb the guard named, never running anyway (#2542, #2714)", async () => {
	const slotAndStderr = async (
		denial: { limb: "count" } | { limb: "memory"; mb: number; rungMb: number },
	) => {
		const lines: string[] = [];
		const stderr = vi
			.spyOn(process.stderr, "write")
			.mockImplementation((s: string | Uint8Array) => {
				lines.push(String(s));
				return true;
			});
		try {
			const slot = await suiteSlot({
				...WHOLE,
				gate: () => denial,
				memory: () => ({ ok: true, mb: Number.MAX_SAFE_INTEGER }),
				...ShutSoon,
				queueDir: tmp,
			});
			return { slot, text: lines.join("") };
		} finally {
			stderr.mockRestore();
		}
	};

	const count = await slotAndStderr({ limb: "count" });
	expect(count.slot.ok).toBe(false);
	expect(count.text).not.toMatch(/running anyway/);
	expect(count.text).toMatch(
		/lander: gate still denies on its count cap after \d+s, the queue's \d+-minute wait bound — refused, not run/,
	);

	const memory = await slotAndStderr({ limb: "memory", mb: 900, rungMb: 3250 });
	expect(memory.slot.ok).toBe(false);
	expect(memory.text).toMatch(/lander: gate still denies on memory/);
});

it("clamps a charge past MemTotal to what the machine can supply, and says so on refusal", async () => {
	const lines: string[] = [];
	const stderr = vi
		.spyOn(process.stderr, "write")
		.mockImplementation((s: string | Uint8Array) => {
			lines.push(String(s));
			return true;
		});
	const ceiling = 9930 - EARLYOOM_FLOOR_MB;
	const ladder = rungMb(12_000);
	const past = {
		chargeMb: 12_000,
		gate: () => null,
		totalMb: () => 9930,
		queueDir: tmp,
		...ShutSoon,
	};
	try {
		const short = await suiteSlot({
			...past,
			memory: () => ({ ok: true, mb: ceiling - 1 }),
		});
		expect(short).toMatchObject({
			ok: false,
			memoryShut: true,
			reason: expect.stringContaining(
				`${ceiling - 1} MB available against ${ceiling} MB (clamped from ~${ladder} MB, out of the machine's reach`,
			),
		});
		expect(lines.join("")).toContain(
			`against the ~${ceiling} MB rung (clamped from ~${ladder} MB, out of the machine's reach`,
		);
		const slot = await suiteSlot({
			...past,
			memory: () => ({ ok: true, mb: ceiling }),
		});
		expect(slot.ok).toBe(true);
		if (slot.ok) slot.release();
	} finally {
		stderr.mockRestore();
	}
});

it("yields to a waiter whose turn came true on the same poll, launching only once it spawns (#2650)", async () => {
	const rival = path.join(tmp, `wfc-suite-queue-${process.ppid}.json`);
	const stamp = (fields: object) =>
		fs.writeFileSync(
			rival,
			JSON.stringify({
				...JSON.parse(fs.readFileSync(rival, "utf8")),
				...fields,
			}),
		);
	const readdir = fs.readdirSync;
	let reads = 0;
	const spy = vi.spyOn(fs, "readdirSync").mockImplementation(((
		dir: fs.PathLike,
		...rest: unknown[]
	) => {
		if (dir === tmp) {
			reads += 1;
			if (reads === 1)
				queueSeat({
					queue: {
						queueDir: tmp,
						pid: process.ppid,
						clock: () => Date.now() + 1,
					},
					join: { weight: PART_WEIGHT },
				});
			if (reads === 2) {
				stamp({ admitted: true });
				setTimeout(() => stamp({ spawned: true }), 50);
			}
		}
		return (readdir as (...a: unknown[]) => unknown)(dir, ...rest);
	}) as typeof fs.readdirSync);
	const lines: string[] = [];
	const stderr = vi
		.spyOn(process.stderr, "write")
		.mockImplementation((s: string | Uint8Array) => {
			lines.push(String(s));
			return true;
		});
	try {
		const slot = await suiteSlot({
			...WHOLE,
			gate: () => null,
			queueDir: tmp,
			pollMs: 10,
			memory: () => ({ ok: true, mb: Number.MAX_SAFE_INTEGER }),
		});
		expect(slot.ok).toBe(true);
		expect(JSON.parse(fs.readFileSync(rival, "utf8")).spawned).toBe(true);
		expect(lines.join("")).toMatch(/lander: another launch was admitted/);
		if (slot.ok) slot.release();
	} finally {
		spy.mockRestore();
		stderr.mockRestore();
	}
});

it("shows session admission the held slot as a lander (#2416)", async () => {
	const slot = await suiteSlot({
		...WHOLE,
		gate: () => null,
		queueDir: tmp,
		memory: () => ({ ok: true, mb: Number.MAX_SAFE_INTEGER }),
	});
	expect(readLiveLanders({ queueDir: tmp }).live).toEqual([
		{ pid: process.pid, ...WHOLE },
	]);
	if (slot.ok) slot.release();
	expect(readLiveLanders({ queueDir: tmp })).toEqual({
		live: [],
		unread: null,
	});
});

it("holds a lander marker whose charge is not a number a whole run's (#3323)", () => {
	const seat = queueSeat({
		queue: { queueDir: tmp, pid: process.pid },
		join: { role: "lander" },
	});
	expect(readLiveLanders({ queueDir: tmp }).live).toEqual([
		{ pid: process.pid, ...WHOLE },
	]);
	seat.leave();
});

it("holds a whole run's charge, and says why, where the queue will not read (#5301)", () => {
	fs.chmodSync(tmp, 0o000);
	try {
		expect(readLiveLanders({ queueDir: tmp })).toEqual({
			live: [],
			unread: {
				why: expect.stringMatching(/suite queue .* would not read \(EACCES/),
				chargeMb: WHOLE.chargeMb,
			},
		});
	} finally {
		fs.chmodSync(tmp, 0o755);
	}
});

it("charges a whole suite, a named-file rerun and one past six files as lander runs of those files on the marker, a named run under a whole one (#3323, #3973)", async () => {
	const charged: (number | undefined)[] = [];
	const tester = localTester({
		root: work,
		admit: async (charge) => {
			const slot = await suiteSlot({
				...charge,
				gate: () => null,
				queueDir: tmp,
				memory: () => ({ ok: true, mb: Number.MAX_SAFE_INTEGER }),
			});
			charged.push(readLiveLanders({ queueDir: tmp }).live[0]?.chargeMb);
			return slot;
		},
		exec: recordingExec().exec,
	});
	const seven = Array.from({ length: 7 }, (_, i) => `${i}.check.js`);
	for (const f of seven) write(f, "");
	const many = commit("seven files");
	await tester.verdict(BATCH0, passing);
	await tester.verdict(BATCH0, passing, ["a.check.js"]);
	await tester.verdict(BATCH0, many, seven);
	expect(charged).toEqual([
		launchChargeMb({ kind: "lander", files: [] }),
		launchChargeMb({ kind: "lander", files: ["a.check.js"] }),
		launchChargeMb({ kind: "lander", files: seven }),
	]);
	expect(charged[1]).toBeLessThan(Number(charged[0]));
});

describe("a whole run's charge from the repo's run record (#5705)", () => {
	const ledger = () => path.join(markersDir(work), ".lander-runs.jsonl");
	const buildRun = (peakMb: number, extra: object = {}) => ({
		kind: "whole",
		verdict: "green",
		tester: "local",
		peakMb,
		...extra,
	});
	const writeLedger = (rows: object[]) =>
		fs.writeFileSync(ledger(), rows.map((r) => JSON.stringify(r)).join("\n"));
	const chargedOnce = async (files: string[] = []) => {
		const charged: number[] = [];
		const stderr = spyStderr();
		try {
			await localTester({
				root: work,
				admit: async (slot) => {
					charged.push(slot.chargeMb);
					return admitted().admit();
				},
				exec: recordingExec().exec,
			}).verdict(BATCH0, passing, files);
			return {
				charged,
				said: stderr.mock.calls.map(([text]) => text).join(""),
			};
		} finally {
			restoreStderr();
		}
	};

	it("charges the highest of the last 20 measured local whole runs, a line without a tester among them, skipping Actions, named, unjudged and unmeasured ones", async () => {
		writeLedger([
			...Array.from({ length: 5 }, () => buildRun(5000)),
			...Array.from({ length: 19 }, (_, i) => buildRun(400 + i)),
			buildRun(9000, { tester: "actions" }),
			buildRun(8000, { kind: "named" }),
			buildRun(7000, { verdict: "unknown" }),
			buildRun(0),
			buildRun(650, { verdict: "red", tester: undefined }),
		]);
		const { charged, said } = await chargedOnce();
		expect(charged).toEqual([650]);
		expect(said).not.toContain("not this repo's peak");
	});

	it("charges a named run its own figure, not the record's peak", async () => {
		writeLedger(Array.from({ length: 20 }, () => buildRun(3500)));
		expect((await chargedOnce(["a.check.js"])).charged).toEqual([
			launchChargeMb({ kind: "lander", files: ["a.check.js"] }),
		]);
	});

	it("keeps the default whole charge, and says why, under ten measured runs", async () => {
		writeLedger(Array.from({ length: 9 }, () => buildRun(300)));
		const { charged, said } = await chargedOnce();
		expect(charged).toEqual([WHOLE.chargeMb]);
		expect(said).toContain(
			`lander: charged ${WHOLE.chargeMb} MB, not this repo's peak: 9 measured local whole runs`,
		);
	});

	it("keeps the default whole charge, and says why, where the record will not read", async () => {
		fs.mkdirSync(ledger(), { recursive: true });
		const { charged, said } = await chargedOnce();
		expect(charged).toEqual([WHOLE.chargeMb]);
		expect(said).toMatch(
			/not this repo's peak: the run record .* would not read \(EISDIR/,
		);
	});
});

it("opens the gate's memory rung at a whole suite's and a named-file rerun's charge (#3323, #3973)", async () => {
	const at = (mb: number, chargeMb: number) =>
		suiteSlot({
			chargeMb,
			gate: () => null,
			queueDir: tmp,
			...ShutSoon,
			memory: () => ({ ok: true, mb }),
		});
	const release = (slot: Awaited<ReturnType<typeof suiteSlot>>) => {
		if (slot.ok) slot.release();
		return slot.ok;
	};
	for (const files of [[], ["a.check.js"]]) {
		const charge = launchChargeMb({ kind: "lander", files });
		const rung = rungMb(charge);
		expect(await at(rung - 1, charge)).toMatchObject({
			ok: false,
			reason: expect.stringContaining(
				`${rung - 1} MB available against ${rung} MB`,
			),
		});
		expect(release(await at(rung, charge))).toBe(true);
	}
});

it("appends each run's kind, file count, tree-PSS peak, machine load, tester and suite seconds to the lander run record (#3323, #5524)", async () => {
	vi.stubEnv("WFC_LOADAVG", writeLoadavg(tmp, 12.5));
	const tester = localTester({
		root: work,
		admit: admitted().admit,
		exec: recordingExec().exec,
		treePss: () => 700 * 1024,
	});
	await tester.verdict(BATCH0, passing);
	await tester.verdict(BATCH0, passing, ["a.check.js"]);
	const record = fs
		.readFileSync(
			path.join(work, ".claude", "tmp", "markers", ".lander-runs.jsonl"),
			"utf8",
		)
		.trim()
		.split("\n")
		.map((l) => JSON.parse(l));
	expect(record).toMatchObject([
		{ sha: passing, kind: "whole", files: 0, shards: 1, peakMb: 700 },
		{ sha: passing, kind: "named", files: 1, shards: 1, peakMb: 700 },
	]);
	for (const line of record) {
		expect(line).toMatchObject({ load: 12.5, cores: os.cpus().length });
		expect(line.tester).toBe("local");
		expect(line.suiteSeconds).toBe(line.samples * 2);
	}
});

it("reads the record's judged whole runs newest first, a line without a tester the local one's at its samples' span (#5524)", () => {
	const file = path.join(markersDir(work), ".lander-runs.jsonl");
	fs.writeFileSync(
		file,
		[
			{ kind: "whole", verdict: "red", samples: 30 },
			{ kind: "named", verdict: "green", samples: 400 },
			{ kind: "whole", verdict: "unknown", samples: 7 },
			{ kind: "whole", verdict: "green", tester: "actions", suiteSeconds: 500 },
			{
				kind: "whole",
				verdict: "green",
				tester: "local",
				samples: 1,
				suiteSeconds: 90,
			},
		]
			.map((l) => JSON.stringify(l))
			.join("\n"),
	);
	expect(readWholeRuns(work)).toEqual([
		{ tester: "local", suiteSeconds: 90 },
		{ tester: "actions", suiteSeconds: 500 },
		{ tester: "local", suiteSeconds: 60 },
	]);
});

describe("a run with memory held at 1000-1400 MB (#3764)", () => {
	const heldSlot = (mb: number) => () =>
		suiteSlot({
			chargeMb: 600,
			gate: () => null,
			memory: () => ({ ok: true, mb }),
			...ShutSoon,
			queueDir: tmp,
		});
	beforeEach(() => {
		vi.stubEnv(
			"WFC_PS",
			writePsStub(tmp, ["1 1024 small", "2 2097152 claude --holder"]),
		);
	});
	const holderLines = () =>
		fs
			.readFileSync(
				path.join(markersDir(work), ".lander-memory-holders.jsonl"),
				"utf8",
			)
			.trim()
			.split("\n")
			.map((l) => JSON.parse(l));

	it.each([1000, 1200, 1400])(
		"reads a slot memory shuts at %i MB as a transient no verdict, and logs what held the memory",
		async (mb) => {
			const v = await localTester({
				root: work,
				admit: heldSlot(mb),
				exec: recordingExec().exec,
			}).verdict(BATCH0, passing, ["a.check.js"]);
			expect(v).toEqual({
				kind: "unknown",
				reason: `no suite slot by the ceiling (${mb} MB available against 1700 MB)`,
				transient: true,
			});
			expect(holderLines()[0]).toMatchObject({
				sha: passing,
				holders: [
					{ pid: "2", rssMb: 2048, command: "claude --holder" },
					{ pid: "1", rssMb: 1, command: "small" },
				],
			});
		},
	);

	it("logs a whole suite's memory refusal as a transient no verdict too", async () => {
		const v = await localTester({
			root: work,
			admit: heldSlot(1200),
			exec: recordingExec().exec,
		}).verdict(BATCH0, passing);
		expect(v).toEqual({
			kind: "unknown",
			reason: expect.stringMatching(/^no suite slot by the ceiling/),
			transient: true,
		});
		expect(holderLines()).toHaveLength(1);
	});

	it("leaves a slot the gate's count shut as no verdict, logging no memory holder", async () => {
		const v = await localTester({
			root: work,
			admit: () =>
				suiteSlot({
					chargeMb: 600,
					gate: () => ({ limb: "count" }),
					memory: () => ({ ok: true, mb: Number.MAX_SAFE_INTEGER }),
					...ShutSoon,
					queueDir: tmp,
				}),
			exec: recordingExec().exec,
		}).verdict(BATCH0, passing, ["a.check.js"]);
		expect(v.kind).toBe("unknown");
		expect(
			fs.existsSync(
				path.join(markersDir(work), ".lander-memory-holders.jsonl"),
			),
		).toBe(false);
	});
});

describe("a named re-run beside running suites, against the real gate (#8558)", () => {
	const NamedCharge = launchChargeMb({ kind: "lander", files: ["a.check.js"] });
	const NamedRung = rungMb(NamedCharge);
	const RunningSuite = "node /r/node_modules/.bin/vitest run";
	const TwentyWorkers = Array.from(
		{ length: 20 / WHOLE_SUITE_WORKERS },
		() => RunningSuite,
	);
	const LinuxPidMaxCeiling = 2 ** 22;
	const NoSuchPid = LinuxPidMaxCeiling + 1;

	const verdictAt = async (
		mb: number,
		{
			files = ["a.check.js"],
			ps = TwentyWorkers,
			windowsMb,
		}: { files?: string[]; ps?: string[]; windowsMb?: number } = {},
	) => {
		const meminfo = path.join(tmp, "meminfo");
		fs.writeFileSync(
			meminfo,
			buildMeminfo({ availableMb: mb, swapTotalMb: 0, swapFreeMb: 0 }),
		);
		const minutes = path.join(tmp, "minute.jsonl");
		if (windowsMb !== undefined)
			fs.writeFileSync(minutes, buildWindowsMinute(windowsMb));
		vi.stubEnv("TMPDIR", tmp);
		vi.stubEnv("WFC_MEMINFO", meminfo);
		vi.stubEnv("WFC_PS", writePsStub(tmp, ps));
		vi.stubEnv("MEMWATCH_MINUTE_LOG", minutes);
		const verdict = await localTester({
			root: work,
			admit: (slot) => suiteSlot({ ...slot, ...ShutSoon }),
			exec: recordingExec().exec,
		}).verdict(BATCH0, passing, files);
		return { ...verdict, limb: readQueueExits().at(-1).limb };
	};
	const Admitted = { kind: "green", limb: undefined };
	const HeldOnMemory = { kind: "unknown", limb: "memory" };

	it("admits it on its own rung with 20 workers running whose memory is drawn, and holds it under that rung", async () => {
		expect(NamedRung).toBe(2050);
		expect(await verdictAt(3795)).toMatchObject(Admitted);
		expect(await verdictAt(1900)).toMatchObject(HeldOnMemory);
	});

	it("takes a running suite's undrawn memory off what is available, once", async () => {
		const undrawn = launchChargeMb({ kind: "suite" });
		const ps = [`${NoSuchPid} ${RunningSuite}`];
		expect(await verdictAt(NamedRung + undrawn - 1, { ps })).toMatchObject({
			...HeldOnMemory,
			reason: `no suite slot by the ceiling (${NamedRung + undrawn - 1} MB available, less ${undrawn} MB other launches have yet to draw, against ${NamedRung} MB)`,
		});
		expect(await verdictAt(NamedRung + undrawn, { ps })).toMatchObject(
			Admitted,
		);
	});

	it("still holds it on Windows' own memory", async () => {
		expect(
			await verdictAt(3795, { windowsMb: WINDOWS_FLOOR_MB - 1 }),
		).toMatchObject({
			kind: "unknown",
			limb: "windows",
		});
	});

	it("holds a whole suite while another runs, whatever memory is free (#8710)", async () => {
		const roomy = suiteRungMb(2 * WHOLE_SUITE_WORKERS);
		expect(
			await verdictAt(roomy, { files: [], ps: [RunningSuite] }),
		).toMatchObject({
			kind: "unknown",
			limb: "count",
			reason: "no suite slot by the ceiling (the count cap)",
		});
	});

	it("leaves a whole suite on the ladder's rung for the workers running and its own", async () => {
		const ps = Array.from(
			{ length: WHOLE_SUITE_WORKERS },
			() => `${RunningSuite} a.test.ts`,
		);
		const ladder = suiteRungMb(2 * WHOLE_SUITE_WORKERS);
		expect(ladder).toBeGreaterThan(rungMb(WHOLE.chargeMb));
		expect(await verdictAt(ladder - 1, { files: [], ps })).toMatchObject(
			HeldOnMemory,
		);
		expect(await verdictAt(ladder, { files: [], ps })).toMatchObject(Admitted);
	});
});

describe("a lander wait refused and asked again (#8525)", () => {
	// guess: the queue stamps a join in whole ms, #8525
	const NextStampMs = 5;
	const buildRoom = () => ({ ok: true as const, mb: Number.MAX_SAFE_INTEGER });
	const readQueueMarker = () => {
		const [name] = fs
			.readdirSync(tmp)
			.filter((f) => f.startsWith("wfc-suite-queue-"));
		return JSON.parse(fs.readFileSync(path.join(tmp, String(name)), "utf8"));
	};

	it("rejoins at the place it was refused from, and a different ask at the back", async () => {
		const joinedAt: number[] = [];
		const tester = localTester({
			root: work,
			admit: (slot) =>
				suiteSlot({
					...slot,
					gate: () => {
						joinedAt.push(readQueueMarker().at);
						return { limb: "count" };
					},
					memory: buildRoom,
					timeoutMs: 0,
					pollMs: 10,
					queueDir: tmp,
				}),
			exec: recordingExec().exec,
		});
		write("b.check.js", "");
		const bothChecks = commit("a second check");
		const ask = async (files: string[]) => {
			await tester.verdict(BATCH0, bothChecks, files);
			await new Promise((resolve) => setTimeout(resolve, NextStampMs));
		};
		await ask(["a.check.js"]);
		await ask(["a.check.js"]);
		await ask(["b.check.js"]);
		const [first, again, other] = joinedAt;
		expect(again).toBe(first);
		expect(other).toBeGreaterThan(Number(first));
	});

	it("carries the Windows spell's count into the next wait", async () => {
		let clock = 0;
		const ask = (place?: QueuePlace) =>
			suiteSlot({
				...WHOLE,
				gate: () => {
					clock += 4 * 60_000;
					return { limb: "windows", mb: 700 };
				},
				memory: buildRoom,
				timeoutMs: 5 * 60_000,
				pollMs: 1,
				queueDir: tmp,
				monoClock: () => clock,
				place,
			});
		const first = await ask();
		expect(first.ok).toBe(false);
		const again = await ask(first.ok ? undefined : first.place);
		expect(again.ok).toBe(true);
		if (again.ok) again.release();
	});

	it("logs a wait a signal ends, and leaves the queue", async () => {
		const emitter = new EventEmitter();
		const queueLog = path.join(tmp, "exits.jsonl");
		const waiting = suiteSlot({
			...WHOLE,
			gate: () => {
				emitter.emit("SIGTERM");
				return { limb: "count" };
			},
			memory: buildRoom,
			timeoutMs: 0,
			queueDir: tmp,
			queueLog,
			signals: {
				emitter,
				exit: (code) => {
					throw new Error(`exited ${code}`);
				},
			},
		});
		await expect(waiting).rejects.toThrow("exited 143");
		expect(JSON.parse(fs.readFileSync(queueLog, "utf8"))).toMatchObject({
			kind: "lander",
			reason: "killed",
			signal: "SIGTERM",
		});
		expect(
			fs.readdirSync(tmp).filter((f) => f.startsWith("wfc-suite-queue-")),
		).toEqual([]);
	});

	it("logs each wait with its seconds per limb, as one no session sat through", async () => {
		let clock = 0;
		await localTester({
			root: work,
			admit: (slot) =>
				suiteSlot({
					...slot,
					gate: () => {
						clock += 30_000;
						return { limb: "count" };
					},
					memory: buildRoom,
					timeoutMs: 60_000,
					pollMs: 1,
					queueDir: tmp,
					monoClock: () => clock,
				}),
			exec: recordingExec().exec,
		}).verdict(BATCH0, passing, ["a.check.js"]);
		const rows = readQueueExits();
		expect(rows.at(-1)).toMatchObject({
			kind: "lander",
			session: null,
			background: true,
			reason: "refused",
			limb: "count",
			heldS: { count: 60 },
		});
	});
});
