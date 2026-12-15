// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { launchRoute } from "./lib/launch-route.js";
import { childProber } from "./lib/queue-prober.mts";
import { takePrep } from "./lib/run-prep.mts";
import {
	dirs,
	isolateEach,
	REAL_CHILD_TIMEOUT_MS,
} from "./lib/run-vitest-testkit.ts";
import { emptiedSince, probeQueuePlan } from "./run-vitest.js";

isolateEach();

const quiet = { write: () => true };

function tempDir() {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "queue-probe-"));
	dirs.push(dir);
	return dir;
}

function fakeChild(reply: string) {
	const dir = tempDir();
	const script = path.join(dir, "child.js");
	fs.writeFileSync(
		script,
		`const fs = require("node:fs");
const request = JSON.parse(fs.readFileSync(0, "utf8"));
fs.writeFileSync(${JSON.stringify(path.join(dir, "seen.json"))}, JSON.stringify({ pid: process.pid, request }));
${reply}`,
	);
	const seen = () =>
		JSON.parse(fs.readFileSync(path.join(dir, "seen.json"), "utf8"));
	return { script, seen };
}

const replyWith = (value: unknown) =>
	`fs.writeSync(3, JSON.stringify({ value: ${JSON.stringify(value)} }));`;

const argv = ["scripts/lib/clock.test.ts", "--queue"];
const route = launchRoute(argv, null);
const launch = { argv, passStore: false, slotFree: true };
const plan = {
	source: null,
	argv: ["--passWithNoTests", "a.test.ts"],
	allCached: false,
	weight: { resolvedFiles: 1, wholeSlot: false },
};

describe("childProber, the queue's probe and re-check out of process (#7328)", () => {
	it("runs the probe in another process and hands its plan back unchanged", () => {
		const child = fakeChild(replyWith(plan));
		expect(childProber(child.script).probe(route, { launch })).toEqual(plan);
		const { pid, request } = child.seen();
		expect(pid).not.toBe(process.pid);
		expect(request).toMatchObject({ mode: "probe", argv, launch });
	});

	it("runs the re-check in another process and hands its source back", () => {
		const child = fakeChild(replyWith("the diff against origin/main"));
		expect(childProber(child.script).emptied(route, { launch })).toBe(
			"the diff against origin/main",
		);
		expect(child.seen().pid).not.toBe(process.pid);
		expect(child.seen().request.mode).toBe("emptied");
	});

	it("notes the child's renders for the run's ledger row, the re-check's as in the wait (#7925)", () => {
		takePrep();
		const spend = { ms: 1500, derived: 0, tests: 10 };
		const child = fakeChild(
			`fs.writeSync(3, JSON.stringify({ value: ${JSON.stringify(plan)}, renders: [${JSON.stringify(spend)}] }));`,
		);
		const prober = childProber(child.script);
		prober.probe(route, { launch });
		prober.emptied(route, { launch });
		expect(takePrep()).toEqual({
			renderS: 3,
			renderInWaitS: 1.5,
			renders: 2,
			deriveCache: "hit",
			rowsDerived: 0,
		});
	});

	it("leaves the run unprobed, saying why, where the child dies without an answer", () => {
		const child = fakeChild("process.exit(7);");
		const said: string[] = [];
		const prober = childProber(child.script);
		const err = { write: (s: string) => said.push(s) };
		expect(prober.probe(route, { launch, err })).toBeNull();
		expect(said.join("")).toBe(
			"--queue: the selection could not be probed (Error: the probe child exited 7 without an answer) — the run waits for its slot (#1016).\n",
		);
		expect(() => prober.emptied(route, { launch })).toThrow(
			/exited 7 without an answer/,
		);
	});

	it.each([
		["a non-plan", { source: 3 }],
		["a non-string source", { ...plan, source: 3 }],
		["non-string argv", { ...plan, argv: [1] }],
		[
			"a fractional file count",
			{ ...plan, weight: { resolvedFiles: 1.5, wholeSlot: false } },
		],
		["a non-boolean allCached", { ...plan, allCached: "no" }],
		[
			"a non-boolean wholeSlot",
			{ ...plan, weight: { resolvedFiles: 1, wholeSlot: "no" } },
		],
	])("leaves the run unprobed where the child answers %s", (_, value) => {
		const child = fakeChild(replyWith(value));
		const said: string[] = [];
		const err = { write: (s: string) => said.push(s) };
		expect(childProber(child.script).probe(route, { launch, err })).toBeNull();
		expect(said.join("")).toMatch(/answered no queue plan/);
	});

	describe("through queue-probe.mts itself", () => {
		const root = path.resolve(import.meta.dirname, "..");

		it(
			"answers exactly what the probe and re-check answer in process",
			() => {
				const options = { launch, root, err: quiet, out: quiet };
				const prober = childProber();
				expect(prober.probe(route, options)).toStrictEqual(
					probeQueuePlan(route, options),
				);
				expect(prober.emptied(route, options)).toEqual(
					emptiedSince(route, options),
				);
			},
			REAL_CHILD_TIMEOUT_MS,
		);

		it(
			"relays a selection it could not make as SelectionFailed, so the run is refused",
			() => {
				const touched = { argv: ["--queue"], passStore: false };
				expect(() =>
					childProber().probe(launchRoute(touched.argv, null), {
						launch: touched,
						root: tempDir(),
					}),
				).toThrow(expect.objectContaining({ name: "SelectionFailed" }));
			},
			REAL_CHILD_TIMEOUT_MS,
		);

		it(
			"relays a re-check that throws as an error, which the wait warns on once",
			() => {
				expect(() =>
					childProber().emptied(route, { launch, root: tempDir() }),
				).toThrow(/ENOENT/);
			},
			REAL_CHILD_TIMEOUT_MS,
		);
	});
});
