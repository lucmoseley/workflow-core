// @vitest-environment node

import { describe, expect, it } from "vitest";
import { lastCommitMessage } from "./lib/git-fixture.ts";
import {
	dir,
	readEntries,
	readKeys,
	readLastCommit,
	refuseCommits,
	run,
	seed,
} from "./lib/record-ruling-testkit.ts";
import { buildEntry } from "./lib/rulings-testkit.ts";

const KEYS = { video: ["clip"], voice: ["audio"] };
const BARE = buildEntry("R8-1");
const GOVERNING = buildEntry("R8-2", {
	keys: ["video"],
	governs: ["src/a.ts"],
});
const HELD = buildEntry("R9-1", { keys: ["video"], supersedes: ["R3"] });

const seedHeld = () => seed([BARE, GOVERNING, HELD], KEYS);
const rekey = (ids: string, ...args: string[]) =>
	run(["--rekey", ids, ...args]);

const expectKeys = (keys: Record<string, string[]>) =>
	expect(readEntries()).toEqual(
		[BARE, GOVERNING, HELD].map((e) => ({
			...e,
			keys: keys[String(e.id)] ?? e.keys,
		})),
	);

describe("--rekey changes an entry's keys, and nothing else (#8635)", () => {
	it("adds a key to several entries in one commit naming each", () => {
		seedHeld();
		const r = rekey("R8-1,R9-1", "--add-key", "voice");
		expect(r.status, r.stderr).toBe(0);
		expectKeys({ "R8-1": ["voice"], "R9-1": ["video", "voice"] });
		const message = lastCommitMessage(dir);
		expect(message).toContain("Change the keys of R8-1 and 1 more entry (#12)");
		expect(message).toContain("R9-1's keys: video, voice.");
	});

	it("swaps a key for a new one, adding it to the key list", () => {
		seedHeld();
		const r = rekey(
			"R9-1",
			...["--drop-key", "video"],
			...["--add-key", "dose", "--new-key", "dose=reps|sets"],
		);
		expect(r.status, r.stderr).toBe(0);
		expectKeys({ "R9-1": ["dose"] });
		expect(readKeys()).toEqual({ ...KEYS, dose: ["reps", "sets"] });
		expect(readLastCommit()).toContain(".claude/rulings/keys.json");
	});

	it("drops the last key of an entry that governs a path", () => {
		seedHeld();
		const r = rekey("R8-2", "--drop-key", "video");
		expect(r.status, r.stderr).toBe(0);
		expectKeys({ "R8-2": [] });
	});

	it("exits 2 on a refusal, writing nothing", () => {
		seedHeld();
		const r = rekey("R9-1", "--drop-key", "video");
		expect(r.status, r.stdout).toBe(2);
		expect(r.stderr).toContain(
			"R9-1 would carry no key and govern no path: add a key in the same change",
		);
		expectKeys({});
		expect(readKeys()).toEqual(KEYS);
	});

	it("refuses its key flags in another mode", () => {
		seedHeld();
		const r = run(["--none", "why", "--add-key", "voice"]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("--add-key apply only to --rekey");
	});

	it("is finished by a second run after a refused commit, and refuses a third", () => {
		seedHeld();
		const again = () =>
			rekey("R8-1", "--add-key", "dose", "--new-key", "dose=reps");
		const allow = refuseCommits();
		const first = again();
		expect(first.status).toBe(1);
		expect(first.stderr).toContain("run the same command again");
		allow();
		const reworded = rekey(
			"R8-1",
			...["--add-key", "dose", "--new-key", "dose=sets"],
		);
		expect(reworded.status).toBe(2);
		expect(reworded.stderr).toContain(
			"key dose is in .claude/rulings/keys.json already",
		);
		const second = again();
		expect(second.status, second.stderr).toBe(0);
		expectKeys({ "R8-1": ["dose"] });
		expect(readLastCommit()).toContain("Change R8-1's keys (#12)");
		const third = again();
		expect(third.status).toBe(2);
		expect(third.stderr).toContain("R8-1 carries key dose already");
	});
});
