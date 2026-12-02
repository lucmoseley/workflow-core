// @vitest-environment node

import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	noteClaimed,
	noted,
	notePid,
	noteRan,
	noteReported,
	openLedger,
	reapDead,
	takeLeftover,
} from "./after-commit-ledger.mts";
import { defineTemplate } from "./git-fixture.ts";
import { noop } from "./noop.js";

const SID = "11111111-2222-3333-4444-555555555555";
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const ARMED = ["new-shared-faults", "code-standards"];
const PAST_START_GRACE_S = 3600;

let root: string;

const unbornMain = defineTemplate((dir) => {
	execFileSync("git", ["init", "-q", "-b", "main", dir]);
});

beforeEach(() => {
	root = unbornMain.instantiate(
		fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ac-ledger-"))),
	);
});

afterEach(() => {
	fs.rmSync(root, { recursive: true, force: true });
});

const open = (sid: string | null = SID) =>
	openLedger(root, sid, { commit: COMMIT, armed: ARMED, log: null });

const deadPid = (): number => spawnSync("true").pid ?? 0;

const age = (file: string) => {
	const then = Date.now() / 1000 - PAST_START_GRACE_S;
	fs.utimesSync(file, then, then);
};

describe("the after-commit run ledger (#6271)", () => {
	it("reports the unrun steps of a claimed run whose process is gone", () => {
		const file = open();
		notePid(file, deadPid());
		noteClaimed(file);
		noteRan(file, "new-shared-faults");

		const said = reapDead(root, SID, noop);

		expect(said).toHaveLength(1);
		expect(said[0]).toContain(
			"code-standards did not run — it ended before it finished",
		);
		expect(fs.existsSync(file)).toBe(false);
	});

	it("still reports a run killed after its last step but before its report", () => {
		const file = open();
		notePid(file, deadPid());
		noteClaimed(file);
		for (const id of ARMED) noteRan(file, id);

		expect(reapDead(root, SID, noop)).toEqual([
			expect.stringContaining("its unfinished steps did not run"),
		]);
	});

	it("says nothing of a run that recorded its report", () => {
		const file = open();
		notePid(file, deadPid());
		noteClaimed(file);
		noteReported(file);

		expect(reapDead(root, SID, noop)).toEqual([]);
		expect(fs.existsSync(file)).toBe(false);
	});

	it("leaves a live run alone", () => {
		const file = open();
		notePid(file, process.pid);

		expect(reapDead(root, SID, noop)).toEqual([]);
		expect(fs.existsSync(file)).toBe(true);
	});

	it("reports a run whose pid a later process reused", () => {
		const file = open();
		fs.appendFileSync(file, `pid ${process.pid}\nstart 1\n`);

		expect(reapDead(root, SID, noop)).toEqual([
			expect.stringContaining("it died before it began"),
		]);
	});

	it("waits out a fresh ledger with no pid, then reports it", () => {
		const file = open();

		expect(reapDead(root, SID, noop)).toEqual([]);
		age(file);
		expect(reapDead(root, SID, noop)).toEqual([
			expect.stringContaining(
				"new-shared-faults, code-standards did not run — it died before it began",
			),
		]);
	});

	it("never hands a neighbour's ledger over, and drops a dead sessionless one", () => {
		const neighbour = open("99999999-2222-3333-4444-555555555555");
		notePid(neighbour, deadPid());
		const sessionless = open(null);
		notePid(sessionless, deadPid());

		expect(reapDead(root, SID, noop)).toEqual([]);
		expect(fs.existsSync(neighbour)).toBe(true);
		expect(fs.existsSync(sessionless)).toBe(false);
	});

	it("names the session that owns a leftover taken by a newer run", () => {
		const file = open();

		expect(takeLeftover(file, "replaced")).toEqual({
			sid: SID,
			text: expect.stringContaining("— replaced."),
		});
		expect(takeLeftover(file, "replaced")).toBeNull();
	});

	it("logs a ledger write that fails instead of swallowing it (#6219)", () => {
		const file = open();
		fs.rmSync(file);
		fs.mkdirSync(file);
		const said: string[] = [];

		noted(
			(what) => said.push(what),
			"report",
			() => noteReported(file),
		);

		expect(said).toEqual([
			expect.stringMatching(/^the ledger's report went unwritten: /),
		]);
	});
});
