// @vitest-environment node

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
	CHECKER_ENV,
	ROOT,
	run,
	tempsPerCase,
} from "./lib/checker-new-faults-testkit.ts";
import { keptSpawn } from "./lib/kept-spawn.js";

tempsPerCase();

const GUARD_REGISTRY = path.join(__dirname, "check-guard-registry.js");

// isolation-exempt: #160
const envelopeOf = (extra: string[]): Promise<string> =>
	new Promise((resolve, reject) => {
		const child = keptSpawn("concurrent").spawn(
			process.execPath,
			[GUARD_REGISTRY, "--json", ...extra],
			{ cwd: ROOT, env: CHECKER_ENV },
		);
		let out = "";
		child.stdout.setEncoding("utf8");
		child.stdout.on("data", (chunk: string) => {
			out += chunk;
		});
		child.on("error", reject);
		child.on("close", () => resolve(out));
	});

describe("the profiles against the real checkers", () => {
	const raw = { live: "", head: "" };
	let dir = "";

	beforeAll(async () => {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), "head-tree-"));
		const tar = path.join(dir, "head.tar");
		spawnSync("git", ["archive", "--format=tar", "-o", tar, "HEAD"], {
			cwd: ROOT,
		});
		spawnSync("tar", ["-xf", tar, "-C", dir]);
		fs.rmSync(tar);
		[raw.live, raw.head] = await Promise.all([
			envelopeOf([]),
			envelopeOf(["--root", dir]),
		]);
	}, 60_000);

	afterAll(() => {
		fs.rmSync(dir, { recursive: true, force: true });
	});

	it("read check-guard-registry.js's envelope: a tree against itself is empty", () => {
		expect(
			raw.live,
			"check-guard-registry.js printed no --json envelope",
		).toContain('"outcome"');

		expect(run("guard-registry", raw.live, raw.live).code).toBe(0);
	});

	it("agrees that --root over a HEAD checkout inherits every live FAIL", () => {
		const failsOf = (envelope: string) => {
			const e = JSON.parse(envelope);
			return {
				...e,
				findings: e.findings.filter(
					(f: { severity: string }) => f.severity === "FAIL",
				),
			};
		};

		expect(raw.head, "the HEAD tree printed no --json envelope").toContain(
			'"outcome"',
		);
		const { code, out } = run(
			"guard-registry",
			failsOf(raw.live),
			failsOf(raw.head),
		);
		expect(
			out,
			"an uncommitted rule edit in the shared tree can cause this",
		).toBe("");
		expect(code).toBe(0);
	});
});
