// @vitest-environment node

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { describe, expect, it } from "vitest";
import {
	adopt,
	pushQueue,
	runAdopterLander,
} from "./lib/adopter-landing-testkit.ts";
import { readJsonl } from "./lib/jsonl.js";
import { git, remote, remoteHeads, work } from "./lib/lander-testkit.ts";
import { peakHeld } from "./lib/suite-slot-fake.ts";

describe("an adopter with the local tester", () => {
	it("isolates a red member serially under the one slot, dropping it and landing the green one", async () => {
		const base = adopt([]);
		const unhooked = ["--no-verify"];
		const a = pushQueue("a", base, "", unhooked);
		const b = pushQueue("b", base, "throw new Error('red')", unhooked);

		const { files, slot, readStore } = await runAdopterLander();

		expect(git(remote, "rev-parse", "main")).toBe(a);
		expect(git(remote, "rev-parse", "dropped/b")).toBe(b);
		expect(remoteHeads()).not.toContain("refs/heads/queue/");
		expect(remoteHeads()).not.toContain("refs/heads/lander/");
		const isolations = [
			...new Set(
				(
					(readJsonl(files.verdicts)?.rows ?? []) as {
						sha: string;
						files: string[];
						pass?: number;
					}[]
				)
					.filter((r) => r.files.length > 0 && (r.pass ?? 1) === 1)
					.map((r) => r.sha),
			),
		];
		expect(isolations).toHaveLength(2);
		for (const iso of isolations) {
			const held = [a, b].filter(
				(m) =>
					spawnSync("git", ["merge-base", "--is-ancestor", m, iso], {
						cwd: work,
					}).status === 0,
			);
			expect(held).toHaveLength(1);
		}
		expect(peakHeld(slot.log)).toBe(1);
		expect(slot.log.filter((at) => at === "hold").length).toBeGreaterThan(
			isolations.length,
		);
		const [drop, ...more] = JSON.parse(fs.readFileSync(files.drops, "utf8"));
		expect(more).toEqual([]);
		expect(drop).toMatchObject({
			name: "b",
			sha: b,
			ref: "dropped/b",
			cause: { kind: "red" },
		});
		expect(readStore().map((t: { body: string }) => t.body)).toEqual([
			expect.stringContaining("`dropped/b`"),
		]);
	});
});
