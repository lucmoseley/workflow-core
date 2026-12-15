import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { appendRun } from "./commit-runs.mts";
import { readRuns } from "./commit-runs-testkit.ts";
import { registerTempCleanup } from "./precommit-gate-harness.js";

type Row = Parameters<typeof appendRun>[1];
const buildRow = (kind: string, n?: number) => ({ kind, n }) as unknown as Row;

const temps = registerTempCleanup();
const tmpDir = () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "commit-runs-"));
	temps.push(dir);
	return dir;
};

it("appends each row to its month's file and drops the months past its fifth", () => {
	const dir = path.join(tmpDir(), "runs");
	const old = new Date(Date.UTC(2026, 0, 15));
	appendRun(dir, buildRow("hook", 1), { at: old });
	appendRun(dir, buildRow("hook", 2), { at: old });
	expect(readRuns(dir)).toEqual([
		{ kind: "hook", n: 1 },
		{ kind: "hook", n: 2 },
	]);

	const kept = new Date(Date.UTC(2026, 4, 1));
	appendRun(dir, buildRow("land", 3), { at: kept });
	expect(fs.readdirSync(dir).sort()).toEqual([
		"2026-01.jsonl",
		"2026-05.jsonl",
	]);

	appendRun(dir, buildRow("land", 4), { at: new Date(Date.UTC(2026, 5, 1)) });
	expect(fs.readdirSync(dir).sort()).toEqual([
		"2026-05.jsonl",
		"2026-06.jsonl",
	]);
	expect(readRuns(dir).map((r) => (r as unknown as { n: number }).n)).toEqual([
		3, 4,
	]);
});

it("prints one line naming the row and leaves the caller's exit alone where the append fails", () => {
	const blocker = path.join(tmpDir(), "file");
	fs.writeFileSync(blocker, "");
	const said: string[] = [];

	expect(() =>
		appendRun(blocker, buildRow("land"), { write: (t) => said.push(t) }),
	).not.toThrow();

	expect(said).toEqual([
		`commit-runs: could not append the land row to ${blocker} (EEXIST).\n`,
	]);
});
