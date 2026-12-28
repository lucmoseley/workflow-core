import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { mkScratchDir } from "./git-fixture.ts";
import { parseJsonl } from "./jsonl.js";
import {
	buildOld,
	copyState,
	dir,
	RULING,
	readCalls,
	readEntries,
	readKeys,
	restoreState,
	run,
	runCopiedAfter,
	seed,
	seedCiters,
} from "./record-ruling-testkit.ts";
import { addDebt, readOwed, roundDebt } from "./rulings-owed.mts";
import { buildEntry } from "./rulings-testkit.ts";

export const git = (...args: string[]) =>
	execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();

export const SUPERSEDING = [
	...RULING,
	"--question",
	"1",
	"--keys",
	"video",
	"--new-key",
	"video=clip",
	"--supersedes",
	"R1-1",
];

export const oweRound = () => {
	const debt = roundDebt("❓ **Q1** — Clip?");
	if (!debt) throw new Error("no round");
	addDebt("s1", debt, dir);
};

export const setUpSuperseding = () => {
	seed([buildOld({ id: "R1-1", supersedes: ["R5-1"] }), buildEntry("R2")]);
	seedCiters("R1-1", 40, 41);
	oweRound();
};

const DONE = "every step is done";

export function recordOnce(steps: Record<string, string> = {}) {
	let kept = "";
	afterAll(() => {
		if (kept) fs.rmSync(kept, { recursive: true, force: true });
	});
	const record = () => {
		const to = mkScratchDir("record-ruling-steps-");
		setUpSuperseding();
		const r = runCopiedAfter(steps, to, SUPERSEDING);
		expect(r.status, r.stderr).toBe(0);
		copyState(path.join(to, DONE));
		kept = to;
	};
	return (step = DONE) => {
		if (!kept) record();
		restoreState(path.join(kept, step));
	};
}

export const readRows = (rel: string) => {
	const file = path.join(dir, rel);
	return fs.existsSync(file)
		? parseJsonl(fs.readFileSync(file, "utf8")).rows
		: [];
};

export const countCommits = () =>
	Number(git("rev-list", "--count", "HEAD", "--grep=^Record"));

export const expectWhole = (id = "R12-1") => {
	expect(readEntries().map((e) => [e.id, e.supersedes])).toEqual([
		["R2", undefined],
		[id, ["R1-1"]],
	]);
	expect(readKeys()).toEqual({ form: ["clip"], video: ["clip"] });
	const paid = readRows(".claude/rulings/paid.jsonl");
	expect(paid.map((p) => p.why)).toEqual([id]);
	expect(countCommits()).toBe(1);
	expect(git("status", "--porcelain", "--", ".claude/rulings")).toBe("");
	expect(
		readCalls()
			.flatMap((c) => (c.comment ? [c.comment] : []))
			.sort(),
	).toEqual(["40", "41"]);
	expect(readCalls().filter((c) => c.create)).toHaveLength(1);
	expect(readOwed("s1", dir)).toEqual([]);
};

export const describeStoppedAfter = (
	stops: readonly (readonly [step: string, call: string, id: string])[],
) =>
	describe("a second run after a stop part way (#8589)", () => {
		const restoreAfter = recordOnce(
			Object.fromEntries(stops.map(([step, call]) => [step, call])),
		);
		it.each(stops)("finishes a run stopped once %s", (step, _, id) => {
			restoreAfter(step);
			const second = run(SUPERSEDING);
			expect(second.status, second.stderr).toBe(0);
			expectWhole(id);
		});
	});
