// @vitest-environment node
// full-sweep-only: #5528
import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { ADMISSION_VERDICT } from "./lib/admission-verdict-fake.ts";
import {
	at,
	polled,
	readLines,
	readStopped,
	refillSandbox,
	repo,
	requestStop,
	run,
	settled,
	ticked,
} from "./lib/refill-loop-run-testkit.ts";

refillSandbox();

describe("run (#2435)", () => {
	it("ends at the tick whose dispatch a stop landed in, recorded explicit", async () => {
		const r = await settled(run(1), "run after a mid-dispatch stop");
		expect(r.status).toBe(0);
		expect(readLines(at("supervised"))).toEqual([fs.realpathSync(repo)]);
		expect(readLines(at("admitted-in"))).toEqual([
			`${fs.realpathSync(repo)} ${repo}`,
		]);
		await polled(
			() => readLines(at("levelled")).length > 0,
			"a levelling pass",
		);
		expect(readLines(at("levelled"))).toEqual([
			`${fs.realpathSync(repo)} --quiet`,
		]);
		await polled(
			() => readLines(at("reaped")).length > 1,
			"the warm and reap passes",
		);
		expect(readLines(at("reaped")).sort()).toEqual([
			`${fs.realpathSync(repo)} reap --changes-only`,
			`${fs.realpathSync(repo)} warm --changes-only`,
		]);
		expect(r.stdout).toContain(
			`landing in ${repo}: exit 0\n  started the lander`,
		);
		expect(readLines(at("dispatches"))).toEqual(["opus /implement 5"]);
		expect(readLines(at("ticks"))).toHaveLength(1);
		expect(readStopped()).toMatchObject({ reason: "explicit" });
		expect(r.stdout).not.toMatch(/morning review( reversals)?: exit/);
	});

	it("appends each tick's line to the concurrency record (#3317)", async () => {
		await settled(run(1), "run after a mid-dispatch stop");
		const lines = readLines(at("concurrency.jsonl")).map((l) => JSON.parse(l));
		expect(lines).toHaveLength(1);
		const { drawNeedMb, memory } = ADMISSION_VERDICT;
		expect(lines[0]).toMatchObject({
			live: memory.live.count,
			ceiling: memory.live.count + 1,
			binding: {
				limit: "loop not running",
				why: "stopping: stop was requested",
			},
			also: [],
			memory: {
				drawNeedMb,
				rows: { live: memory.live.mb },
				largest: { name: "the live sessions' p95 draw", mb: drawNeedMb },
			},
		});
		expect(Number.isFinite(Date.parse(lines[0].at))).toBe(true);
	});

	it("ticks on a wake line, logging its waker, and ends on a stop's wake", async () => {
		const running = run(0);
		await ticked(1);
		fs.appendFileSync(at(".refill-loop-wake"), `${Date.now()} waker-1\n`);
		await ticked(2);
		requestStop();
		const r = await settled(running, "run after a stop's wake");
		expect(r.status).toBe(0);
		expect(r.stdout).toContain("woken by waker-1");
		expect(r.stdout).not.toContain("the agents listing was unread");
		expect(readLines(at("ticks"))).toHaveLength(3);
		expect(readLines(at("dispatches"))).toEqual([]);
		expect(readStopped()).toMatchObject({ reason: "explicit" });
	});
});

describe("a running loop's log (#7438)", () => {
	it("trims an over-cap log on a tick, in place, to whole lines within half the cap", async () => {
		const log = at(".refill-loop.log");
		const line = (i: number) => `line ${String(i).padStart(7, "0")}\n`;
		fs.writeFileSync(
			log,
			Array.from({ length: 120_000 }, (_, i) => line(i)).join(""),
		);
		expect(fs.statSync(log).size).toBeGreaterThan(1024 * 1024);
		const inode = fs.statSync(log).ino;

		const r = await settled(run(1), "run over an over-cap log");

		expect(r.status).toBe(0);
		const text = fs.readFileSync(log, "utf8");
		expect(Buffer.byteLength(text)).toBeLessThanOrEqual(512 * 1024);
		expect(text).toMatch(/^line \d{7}\n/);
		expect(text.endsWith(line(119_999))).toBe(true);
		expect(fs.statSync(log).ino).toBe(inode);
	});
});
