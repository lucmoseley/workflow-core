// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deadPid } from "./lib/dead-pid-testkit.ts";
import { buildClosingGh, readGhLog, stubGhScript } from "./lib/gh-stub.ts";
import { FILED_DIR, markerName } from "./lib/orphan-filings.js";
import {
	commonDir,
	cut,
	git,
	holdProcess,
	main,
	reap,
	reapPerCase,
	recordJob,
	registered,
	tmp,
	worktree,
	worktrees,
} from "./lib/session-checkout-reap-testkit.ts";
import { worktreeLabel } from "./lib/session-worktrees.js";

reapPerCase();

const ghLog = () => path.join(tmp, "gh-calls");
const closeCalls = () =>
	readGhLog(ghLog())
		.split("\n")
		.filter((l) => l.startsWith("issue close"));

function fakeGh({ refuses = "none" } = {}) {
	const { env } = stubGhScript(tmp, buildClosingGh(ghLog(), refuses));
	vi.stubEnv("WFC_GH", env.WFC_GH);
}

beforeEach(() => fakeGh());
afterEach(() => vi.unstubAllEnvs());

function standingSession(name = "standing-session") {
	const wt = cut(name);
	recordJob(`job-${name}`, wt, "stopped");
	return wt;
}

function snapshotUnder(wt: string, name: string) {
	const dir = path.join(wt, ".claude", "worktrees", name);
	fs.mkdirSync(path.dirname(dir), { recursive: true });
	git(wt, "worktree", "add", "-q", "--detach", dir);
	fs.writeFileSync(path.join(dir, "package.json"), '{"edited":true}\n');
	git(dir, "add", "-A");
	return dir;
}

function leftoverUnder(wt: string, slot: number) {
	const dir = path.join(
		wt,
		".claude",
		"worktrees",
		`isolated-${deadPid()}-${slot}`,
	);
	fs.mkdirSync(dir, { recursive: true });
	fs.writeFileSync(path.join(dir, "tsconfig.json"), "{}\n");
	return dir;
}

function goneSnapshot() {
	fs.mkdirSync(worktrees(), { recursive: true });
	return path.join(
		worktree("ended"),
		".claude",
		"worktrees",
		"isolated-4250-0",
	);
}

function fileFor(dir: string, ref: string, state = "s") {
	const label = worktreeLabel(main, dir);
	const filed = path.join(commonDir(), FILED_DIR);
	fs.mkdirSync(filed, { recursive: true });
	const marker = path.join(filed, markerName({ worktree: label, state }));
	fs.writeFileSync(
		marker,
		JSON.stringify({ worktree: label, dirt: [], ref, at: 1 }),
	);
	return marker;
}

describe("a test run's snapshot under a standing session worktree (#8559)", () => {
	it("is removed once its process is dead, git's registration of it standing or gone, and its orphaned-edit filings close", () => {
		const wt = standingSession();
		const dir = snapshotUnder(wt, `isolated-${deadPid()}-0`);
		const markers = [
			fileFor(dir, "https://github.com/o/r/issues/7", "first"),
			fileFor(dir, "https://github.com/o/r/issues/9", "second"),
		];
		const leftovers = [1, 2].map((slot) => leftoverUnder(wt, slot));
		fs.writeFileSync(
			path.join(leftovers[1] ?? "", ".git"),
			`gitdir: ${path.join(commonDir(), "worktrees", "pruned")}\n`,
		);

		const r = reap();

		expect(r.status, r.stderr).toBe(0);
		expect(registered().sort()).toEqual([main, wt].sort());
		expect([dir, ...leftovers].filter((d) => fs.existsSync(d))).toEqual([]);
		expect(
			closeCalls()
				.map((c) => c.split(" ")[2])
				.sort(),
		).toEqual(["7", "9"]);
		expect(closeCalls()[0]).toContain("--repo o/r --reason completed");
		expect(markers.filter((m) => fs.existsSync(m))).toEqual([]);
		expect(r.stderr).toMatch(/closed orphaned-edit filings.*: #\d, #\d/);
	});

	it("stays, its filing open, while its process lives or its slot lock is held, as does the filing of a session worktree that is gone", () => {
		const wt = standingSession();
		const live = snapshotUnder(wt, `isolated-${process.ppid}-0`);
		const locked = snapshotUnder(wt, `isolated-${deadPid()}-1`);
		fs.writeFileSync(
			`${locked}.lock`,
			JSON.stringify({ pid: holdProcess(tmp, "queue-run.js") }),
		);
		const gone = path.join(path.dirname(wt), "gone-session");
		const markers = [live, locked, gone].map((dir, i) =>
			fileFor(dir, `https://github.com/o/r/issues/${i + 1}`),
		);

		const r = reap();

		expect(r.status, r.stderr).toBe(0);
		expect(registered()).toEqual(expect.arrayContaining([live, locked]));
		expect(closeCalls()).toEqual([]);
		expect(markers.every((m) => fs.existsSync(m))).toBe(true);
	});

	it("has its filing closed when it went with the session worktree above it", () => {
		const wt = cut("landed-work");
		const dir = snapshotUnder(wt, `isolated-${deadPid()}-0`);
		const marker = fileFor(dir, "https://github.com/o/r/issues/7");

		const r = reap();

		expect(r.status, r.stderr).toBe(0);
		expect(fs.existsSync(wt)).toBe(false);
		expect(closeCalls()).toHaveLength(1);
		expect(fs.existsSync(marker)).toBe(false);
	});

	it("keeps a filing that would not close for the next pass, naming it and the way out, and claims no close for one closed before", () => {
		const gone = goneSnapshot();
		const marker = fileFor(gone, "https://github.com/o/r/issues/7", "first");
		const other = fileFor(gone, "https://github.com/o/r/issues/9", "second");
		const before = fileFor(gone, "https://github.com/o/r/issues/8", "third");
		fs.writeFileSync(ghLog(), "issue close 8 \n");
		fakeGh({ refuses: "7" });

		const failed = reap();

		expect(failed.status).toBe(1);
		expect(failed.stderr).toContain(
			"could not reap https://github.com/o/r/issues/7: ",
		);
		expect(failed.stderr).toContain(
			"(it reads back as OPEN) — close it by hand",
		);
		expect(failed.stderr).toMatch(/closed orphaned-edit filing.*: #9$/m);
		expect(fs.existsSync(marker)).toBe(true);
		expect([other, before].filter((m) => fs.existsSync(m))).toEqual([]);

		fakeGh();
		expect(reap().status).toBe(0);
		expect(fs.existsSync(marker)).toBe(false);
	});

	it("names a filing whose ref is no issue once, and drops its marker", () => {
		fileFor(goneSnapshot(), "filed");

		const named = reap();

		expect(named.status).toBe(1);
		expect(named.stderr).toContain("could not reap filed: ");
		expect(named.stderr).toContain(
			"(is no issue URL or #<n>) — close it by hand",
		);
		expect(reap().status).toBe(0);
		expect(closeCalls()).toEqual([]);
	});

	it("is named where it will not go, and the rest of the pass runs", () => {
		const wt = standingSession();
		const dir = snapshotUnder(wt, `isolated-${deadPid()}-0`);
		const marker = fileFor(dir, "https://github.com/o/r/issues/7");
		git(main, "worktree", "lock", dir);
		const landed = cut("landed-work");

		const r = reap();

		expect(r.status).toBe(1);
		expect(r.stderr).toContain(`could not remove the worktree at ${dir}`);
		expect(r.stderr).toContain(
			`remove it by hand with \`git worktree remove --force ${dir}\``,
		);
		expect(fs.existsSync(dir)).toBe(true);
		expect(fs.existsSync(landed)).toBe(false);
		expect(fs.existsSync(marker)).toBe(true);
		expect(closeCalls()).toEqual([]);
	});
});
