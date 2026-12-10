// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { launchRoute } from "./lib/launch-route.js";
import { childProber } from "./lib/queue-prober.mts";
import {
	dirs,
	isolateEach,
	REAL_CHILD_TIMEOUT_MS,
} from "./lib/run-vitest-testkit.ts";
import { emptiedSince, probeAndLookUp } from "./run-vitest.js";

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

const route = launchRoute(["scripts/lib/clock.test.ts"], null);
const launch = { passStore: false };
const unreached = () => {
	throw new Error("onFailure was not expected");
};

describe("childProber, the queue's probe and re-check out of process (#7328)", () => {
	it("runs the probe in another process and hands its answer back unchanged", () => {
		const looked = {
			probe: {
				source: null,
				plan: { files: ["a.test.ts"], base: "origin/main", leftOut: [] },
				probed: true,
			},
			argv: ["--passWithNoTests", "a.test.ts"],
			allCached: false,
		};
		const child = fakeChild(
			`fs.writeSync(3, JSON.stringify({ value: ${JSON.stringify(looked)} }));`,
		);
		const got = childProber({
			script: child.script,
			onFailure: unreached,
		}).probe(route, { launch });
		expect(got).toEqual(looked);
		const { pid, request } = child.seen();
		expect(pid).not.toBe(process.pid);
		expect(request).toMatchObject({ mode: "probe", route, launch });
	});

	it("runs the re-check in another process and hands its source back", () => {
		const child = fakeChild(
			`fs.writeSync(3, JSON.stringify({ value: "the diff against origin/main" }));`,
		);
		expect(
			childProber({ script: child.script, onFailure: unreached }).emptied(
				route,
				{ launch },
			),
		).toBe("the diff against origin/main");
		expect(child.seen().pid).not.toBe(process.pid);
		expect(child.seen().request.mode).toBe("emptied");
	});

	it("hands a child that dies without an answer to onFailure, and fails its re-check", () => {
		const child = fakeChild("process.exit(7);");
		const onFailure = vi.fn(
			(_route: unknown, _options: unknown, _error: unknown) => "unprobed",
		);
		const prober = childProber({ script: child.script, onFailure });
		expect(prober.probe(route, { launch })).toBe("unprobed");
		expect(String(onFailure.mock.calls[0]?.[2])).toMatch(
			/the probe child exited 7 without an answer/,
		);
		expect(() => prober.emptied(route, { launch })).toThrow(
			/exited 7 without an answer/,
		);
	});

	describe("through queue-probe.mts itself", () => {
		const root = path.resolve(import.meta.dirname, "..");

		it(
			"answers exactly what the probe and re-check answer in process",
			() => {
				const options = { launch, root, err: quiet, out: quiet };
				const prober = childProber({ onFailure: unreached });
				expect(prober.probe(route, options)).toEqual(
					probeAndLookUp(route, options),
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
				const touched = launchRoute([], null);
				const prober = childProber({ onFailure: unreached });
				expect(() =>
					prober.probe(touched, { launch, root: tempDir() }),
				).toThrow(expect.objectContaining({ name: "SelectionFailed" }));
			},
			REAL_CHILD_TIMEOUT_MS,
		);

		it(
			"relays a re-check that throws as an error, which the wait warns on once",
			() => {
				const prober = childProber({ onFailure: unreached });
				expect(() =>
					prober.emptied(route, { launch, root: tempDir() }),
				).toThrow(/ENOENT/);
			},
			REAL_CHILD_TIMEOUT_MS,
		);
	});
});
