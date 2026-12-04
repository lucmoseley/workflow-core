// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { isDead } from "./lib/process-fixture.ts";
import {
	isolateEach,
	REAL_CHILD_TIMEOUT_MS,
	repo,
	WHOLE,
} from "./lib/run-vitest-testkit.ts";
import { shellQuote } from "./lib/sh-quote.mts";
import { DEADLINE_ENV } from "./lib/suite-ceiling.js";
import { main } from "./run-vitest.js";

isolateEach();

describe("the suite ceiling", () => {
	describe("on real processes", { timeout: REAL_CHILD_TIMEOUT_MS }, () => {
		function standIn(dir: string, deadlineFile: string) {
			const bin = path.join(dir, "fake-vitest.sh");
			fs.writeFileSync(
				bin,
				[
					"#!/bin/sh",
					`sleep 300 & echo $! > ${shellQuote(`${dir}/grandchild`)}`,
					`echo $$ > ${shellQuote(`${dir}/child`)}`,
					`while [ ! -s ${shellQuote(deadlineFile)} ]; do sleep 0.01; done`,
					`cp ${shellQuote(deadlineFile)} ${shellQuote(`${dir}/deadline-seen`)}`,
					`touch ${shellQuote(`${dir}/ready`)}`,
					"while :; do echo .; sleep 0.05; done",
					"",
				].join("\n"),
			);
			fs.chmodSync(bin, 0o755);
			return bin;
		}

		it("kills the whole group, a grandchild included, and drops its deadline", async () => {
			const root = repo();
			const deadlineFile = path.join(root, "deadline");
			vi.stubEnv(DEADLINE_ENV, deadlineFile);
			const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
			const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
			const bin = standIn(root, deadlineFile);
			let code: number;
			try {
				code = await main(WHOLE, {
					root,
					bin,
					stall: 0,
					ceiling: 3000,
					expand: () => null,
					inflightFile: path.join(root, "run.inflight.json"),
				});
			} finally {
				stderr.mockRestore();
				stdout.mockRestore();
			}
			expect(fs.existsSync(path.join(root, "ready"))).toBe(true);

			const child = Number(fs.readFileSync(path.join(root, "child"), "utf8"));
			const grandchild = Number(
				fs.readFileSync(path.join(root, "grandchild"), "utf8"),
			);
			const [deadline, pgid] = fs
				.readFileSync(path.join(root, "deadline-seen"), "utf8")
				.trim()
				.split(" ")
				.map(Number);
			expect(code).toBe(1);
			expect(pgid).toBe(child);
			expect(Number.isInteger(deadline)).toBe(true);
			expect(fs.existsSync(deadlineFile)).toBe(false);
			const by = Date.now() + 10_000;
			while (!(isDead(child) && isDead(grandchild)) && Date.now() < by)
				await new Promise((r) => setTimeout(r, 50));
			expect([isDead(child), isDead(grandchild)]).toEqual([true, true]);
		});
	});
});
