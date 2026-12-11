// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	logOf,
	noteClaimed,
	noted,
	notePid,
	noteRan,
	noteReported,
	openLedger,
	reapDead,
	takeLeftover,
} from "./after-commit-ledger.mts";
import { deadPid } from "./dead-pid-testkit.ts";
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
	openLedger(root, sid, { commit: COMMIT, armed: ARMED });

const age = (file: string) => {
	const then = Date.now() / 1000 - PAST_START_GRACE_S;
	fs.utimesSync(file, then, then);
};

describe("the after-commit run ledger (#6271)", () => {
	it("reaps an aside a dead writer left in the ledgers directory when it opens a ledger", () => {
		const first = open();
		const dir = path.dirname(first);
		const dead = path.join(dir, `.${SID}.0000.${deadPid()}.0a1b2c3d.tmp`);
		fs.writeFileSync(dead, "half a ledger");
		const next = open();
		expect(fs.existsSync(dead)).toBe(false);
		expect(fs.existsSync(next)).toBe(true);
	});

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

	it("quotes the output of a run that died before it began, after a newer run of its session opened (#6290)", () => {
		const dead = open();
		notePid(dead, deadPid());
		fs.writeFileSync(logOf(dead), "Error: stub load failure\n");
		const newer = open();
		fs.writeFileSync(logOf(newer), "");

		expect(reapDead(root, SID, noop)).toEqual([
			"The after-commit run for 012345678 did not finish, so its silence is no clean result: new-shared-faults, code-standards did not run — it died before it began.\nIts output:\n    Error: stub load failure",
		]);
		expect(fs.existsSync(logOf(newer))).toBe(true);
	});

	it("cuts a long output short in the notice (#6290)", () => {
		const dead = open();
		notePid(dead, deadPid());
		const lines = Array.from({ length: 30 }, (_, i) => `line ${i}`);
		fs.writeFileSync(logOf(dead), lines.join("\n"));

		const [notice = ""] = reapDead(root, SID, noop);

		expect(notice).toContain("    line 19\n    …");
		expect(notice).not.toContain("line 20");
	});

	it("cuts a long line of that output short (#6290)", () => {
		const dead = open();
		notePid(dead, deadPid());
		fs.writeFileSync(logOf(dead), `${"x".repeat(200)}tail`);

		const [notice = ""] = reapDead(root, SID, noop);

		expect(notice).toContain(`    ${"x".repeat(200)}…`);
		expect(notice).not.toContain("tail");
	});

	it("says the output went unread where its log will not read (#6290)", () => {
		const dead = open();
		notePid(dead, deadPid());
		fs.mkdirSync(logOf(dead));

		expect(reapDead(root, SID, noop)).toEqual([
			expect.stringMatching(
				/it died before it began, and its log could not be read: .+\.$/,
			),
		]);
	});

	it("drops its own session's logs whose ledger is gone when a run opens, and no other's (#6290)", () => {
		const reaped = open();
		notePid(reaped, deadPid());
		fs.writeFileSync(logOf(reaped), "old");
		const neighbourSid = "99999999-2222-3333-4444-555555555555";
		const neighbour = open(neighbourSid);
		fs.writeFileSync(logOf(neighbour), "theirs");
		fs.rmSync(neighbour);
		reapDead(root, SID, noop);

		open();

		expect(fs.existsSync(logOf(reaped))).toBe(false);
		expect(fs.existsSync(logOf(neighbour))).toBe(true);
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
