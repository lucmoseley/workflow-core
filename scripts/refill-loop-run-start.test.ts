// @vitest-environment node
// full-sweep-only: #5528
import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { defineTemplate, emptyRepoTemplate } from "./lib/git-fixture.ts";
import {
	at,
	buildStoredScope,
	commandFromRepo,
	loopControlFile,
	polled,
	readLines,
	refillSandbox,
	seat,
	untilLoopEnded,
	writeStored,
} from "./lib/refill-loop-run-testkit.ts";

refillSandbox();

const emptyRepo = defineTemplate(emptyRepoTemplate);

describe("`set --resume` with no process (#3861)", () => {
	it("restarts a stopped loop from its stored repos, goal and mode", async () => {
		writeStored();
		fs.writeFileSync(
			at(".refill-loop-state.json"),
			JSON.stringify({
				stopped: { at: 6, reason: "control-damaged", detail: "/c is damaged" },
			}),
		);
		const before = Date.now();
		const r = await commandFromRepo("set", "--resume");
		expect(r.status).toBe(0);
		expect(r.stdout).toContain("not paused");
		expect(r.stdout).toMatch(/^refill loop started: pid \d+$/m);
		await untilLoopEnded();
		expect(readLines(at("dispatches"))).toEqual(["opus /implement 5"]);
		const after = JSON.parse(fs.readFileSync(loopControlFile(), "utf8"));
		expect(after.scope).toMatchObject(buildStoredScope());
		expect(after.paused).toBeUndefined();
		expect(after.runFrom).toBeGreaterThanOrEqual(before);
	});

	it("refuses a damaged control, starting nothing", async () => {
		fs.writeFileSync(loopControlFile(), "{ not json");
		const r = await commandFromRepo("set", "--resume");
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("is damaged");
		expect(r.stderr).toContain("`start` rewrites it");
		expect(fs.existsSync(at(".refill-loop.pid"))).toBe(false);
	});

	it("exits 1, saying why, where the loop's code will not launch, and reads no crash", async () => {
		writeStored();
		fs.writeFileSync(
			at(".refill-loop-state.json"),
			JSON.stringify({ stopped: null, heldAt: 8 }),
		);
		emptyRepo.instantiate(at("code"));
		const r = await commandFromRepo("set", "--resume");
		expect(r.status).toBe(1);
		expect(r.stderr).toMatch(/refill loop not started: no \S+ in /);
		const json = JSON.parse((await commandFromRepo("status", "--json")).stdout);
		expect(json).toMatchObject({ running: false, crashed: false });
	});
});

describe("`start` with no process (#3868)", () => {
	const paused = { by: "founder", at: 4 };
	const readStored = () =>
		JSON.parse(fs.readFileSync(loopControlFile(), "utf8"));
	const stopOnceHolding = async () => {
		await polled(
			() => fs.existsSync(at(".refill-loop.pid")),
			"the started loop to hold the pidfile",
		);
		await commandFromRepo("stop");
		await polled(
			() => !fs.existsSync(at(".refill-loop.pid")),
			"the stopped loop to end",
		);
	};

	it("starts a crashed loop from its stored settings as they were, with --unless-stopped", async () => {
		writeStored({ paused });
		const before = readStored();
		const r = await commandFromRepo("start", "--unless-stopped");
		expect(r.status).toBe(0);
		expect(r.stdout).toMatch(/^refill loop started: pid \d+$/m);
		expect(r.stdout).toContain("paused by founder at");
		await stopOnceHolding();
		const after = readStored();
		expect(after.scope).toMatchObject(before.scope);
		expect(after.paused).toEqual(paused);
		expect(after.runFrom).toBe(5);
		expect(after.seats).toEqual([seat]);
	});
});
