// @vitest-environment node
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { readProcStartOf } from "./arbiter-proc.js";
import { buildResultRow } from "./headless-run-fake.ts";
import { readEndResult, stop } from "./headless-runs.js";
import { writeHeadlessRun } from "./headless-runs-testkit.ts";
import {
	cli,
	fakeMode,
	flag,
	KEY_VAR,
	launch,
	readSeenOrNull,
	refill,
	seat,
	target,
	tmp,
} from "./headless-sessions-testkit.ts";
import { waitUntil } from "./wait-for.ts";

const isAlive = (pid: number) => readProcStartOf(pid) !== null;
const listed = async () => JSON.parse((await cli(["list"])).stdout);

describe("list and stop", () => {
	it("lists a live run as an oracle-shaped record; stop ends its whole process group and drops it", async () => {
		const jobId = (await launch()).stdout.split("\n")[0] ?? "";
		await waitUntil("the fake claude's call", readSeenOrNull);
		const seen = readSeenOrNull();
		if (!seen?.grandchild) throw new Error("fake never ran");
		const [run] = await listed();
		expect(run).toMatchObject({
			id: jobId,
			sessionId: flag(seen.argv, "--session-id"),
			cwd: target,
			state: "working",
			kind: "headless",
		});
		expect(typeof run.pid).toBe("number");
		expect(typeof run.startedAt).toBe("number");

		const r = await cli(["stop", jobId]);
		expect(r.stdout.trim()).toBe("stopped");
		await waitUntil(
			"the grandchild to die",
			() => !isAlive(seen.grandchild ?? 0),
		);
		expect(await listed()).toEqual([]);
	});

	it("stops a group whose leader has exited, ending the task it left behind", async () => {
		fakeMode("orphan");
		const jobId = (await launch()).stdout.split("\n")[0] ?? "";
		await waitUntil("the fake claude's call", readSeenOrNull);
		const grandchild = readSeenOrNull()?.grandchild ?? 0;
		await waitUntil(
			"the list to empty",
			async () => (await listed()).length === 0,
		);
		expect(isAlive(grandchild)).toBe(true);
		expect((await cli(["stop", jobId])).stdout.trim()).toBe("stopped");
		await waitUntil("the grandchild to die", () => !isAlive(grandchild));
	});

	it("drops an ended run", async () => {
		fakeMode("end");
		await launch();
		await waitUntil("the fake claude's call", readSeenOrNull);
		await waitUntil(
			"the list to empty",
			async () => (await listed()).length === 0,
		);
	});

	it("drops a run whose pid now belongs to another process", async () => {
		const dir = path.join(refill, ".headless-runs", "0badf00d");
		const record = (procStart: string | null) =>
			writeHeadlessRun(refill, "0badf00d", "s", {
				procStart,
				bootId: null,
				seat,
				keyVar: KEY_VAR,
				cwd: target,
				log: path.join(dir, "out.jsonl"),
				stderr: path.join(dir, "stderr.log"),
				launchedAt: 1,
			});
		record(readProcStartOf(process.pid));
		expect((await listed()).map((a: { id: string }) => a.id)).toEqual([
			"0badf00d",
		]);
		record("1");
		expect(await listed()).toEqual([]);
	});

	it("kills a group that ignores SIGTERM once the grace period passes", async () => {
		fakeMode("stubborn");
		const jobId = (await launch()).stdout.split("\n")[0] ?? "";
		await waitUntil("the fake claude's call", readSeenOrNull);
		expect(await stop(jobId, { graceMs: 300 })).toBe("killed");
		await waitUntil(
			"the grandchild to die",
			() => !isAlive(readSeenOrNull()?.grandchild ?? 0),
		);
		expect(await listed()).toEqual([]);
	});
});

describe("end result", () => {
	const dead = spawnSync("true").pid;
	const runWith = (events: object[], stderr = "", pid = dead) => {
		const log = path.join(tmp, "out.jsonl");
		const err = path.join(tmp, "stderr.log");
		fs.writeFileSync(
			log,
			`${events.map((e) => JSON.stringify(e)).join("\n")}\n`,
		);
		fs.writeFileSync(err, stderr);
		return {
			jobId: "0badf00d",
			sessionId: "sess",
			pid,
			procStart: readProcStartOf(pid),
			bootId: null,
			pgid: pid,
			seat,
			keyVar: KEY_VAR,
			cwd: target,
			prompt: "/implement 7",
			log,
			stderr: err,
			launchedAt: 1,
		};
	};

	it("takes outcome and cost from the last of several results", () => {
		expect(
			readEndResult(
				runWith([
					{ type: "system", subtype: "init" },
					buildResultRow({ result_index: 0, total_cost_usd: 0.4 }),
					{ type: "system", subtype: "task_notification" },
					buildResultRow({ result_index: 1, total_cost_usd: 1.25 }),
				]),
			),
		).toEqual({ outcome: "success", costUsd: 1.25, sessionId: "sess" });
	});

	it("reads a credit-balance refusal as key-exhausted", () => {
		expect(
			readEndResult(
				runWith([
					buildResultRow({
						is_error: true,
						result: "Credit balance is too low",
						total_cost_usd: 0,
					}),
				]),
			).outcome,
		).toBe("key-exhausted");
		expect(
			readEndResult(runWith([], "Error: Credit balance is too low\n")).outcome,
		).toBe("key-exhausted");
	});

	it("reads no result and a dead pid as a killed run", () => {
		expect(
			readEndResult(runWith([{ type: "system", subtype: "init" }])),
		).toEqual({
			outcome: "killed",
			costUsd: null,
			sessionId: "sess",
		});
	});

	it("reads a live pid as running, whatever results it has emitted", () => {
		expect(
			readEndResult(
				runWith([buildResultRow({ total_cost_usd: 0.3 })], "", process.pid),
			).outcome,
		).toBe("running");
	});
});
