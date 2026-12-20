// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { deadPid } from "../../../../scripts/lib/dead-pid-testkit.ts";
import {
	BASHRC,
	builtThrough,
	describeFinishGroups,
	newRepoSuite,
	SAVED,
	sandbox,
} from "./new-repo-testkit.ts";

newRepoSuite();

describe("new-repo.js checks its arguments against the saved ones", () => {
	it("refuses, exit 2, an argument differing from the saved one, naming each difference, and acts on nothing", () => {
		const s = builtThrough("clone");
		const before = s.readCalls().length;
		fs.writeFileSync(path.join(s.inputs, "title"), "tides: something else\n");
		const r = s.run();
		expect(r.status, r.stdout).toBe(2);
		expect(r.stdout).toContain(
			`preflight      STOPPED — the arguments differ from those ~/tides/.git/new-repo.json saved: --title-file gives "tides: something else" where "tides: a tide-table app" was saved\n`,
		);
		expect(r.stdout).toContain(
			"Manual step: drop the differing arguments — `--resume tides` alone reuses every saved one\nThen re-run: node .claude/skills/new-repo/scripts/new-repo.js --resume tides --no-plugin-install\n",
		);

		fs.writeFileSync(path.join(s.inputs, "other-idea"), "Something else.\n");
		const beside = s.resume(
			"--prefix",
			"tx",
			"--idea-file",
			path.join(s.inputs, "other-idea"),
		);
		expect(beside.status, beside.stdout).toBe(2);
		expect(beside.stdout).toContain(
			`saved: --prefix gives "tx" where "td" was saved; --idea-file's text differs from the saved idea\n`,
		);
		expect(s.readCalls()).toHaveLength(before);
		expect(fs.readFileSync(s.rc, "utf8")).toBe(BASHRC);

		const same = s.resume("--prefix", "td", "--dry-run");
		expect(same.status, same.stdout).toBe(0);
	});

	it("refuses, exit 2, --resume into a clone renamed by hand, whose saved name is another", () => {
		const s = builtThrough("clone");
		fs.writeFileSync(
			path.join(s.clone, ".git/new-repo.json"),
			JSON.stringify({ ...SAVED, name: "tides-old" }),
		);
		const r = s.resume("--dry-run");
		expect(r.status, r.stdout).toBe(2);
		expect(r.stdout).toContain(
			`saved: --resume gives "tides" where "tides-old" was saved\n`,
		);
	});

	it("sweeps a dead writer's aside of the saved record on --resume and keeps a live one (#7648)", () => {
		const s = builtThrough("clone", false, { hooks: false });
		const git = path.join(s.clone, ".git");
		const dead = path.join(git, `.new-repo.json.${deadPid()}.0badc0de.tmp`);
		const live = path.join(git, `.new-repo.json.${process.pid}.0badc0de.tmp`);
		fs.writeFileSync(dead, "{}");
		fs.writeFileSync(live, "{}");
		const r = s.resume();
		expect(r.status, r.stdout).toBe(0);
		expect(fs.existsSync(dead)).toBe(false);
		expect(fs.existsSync(live)).toBe(true);
	});

	it("refuses, exit 2, --resume where the run never reached its clone, and sends the founder back to /new-repo", () => {
		const s = sandbox();
		const r = s.resume();
		expect(r.status, r.stdout).toBe(2);
		expect(r.stdout).toContain(
			"preflight      STOPPED — there is nothing to resume: ~/tides/.git/new-repo.json is missing or incomplete\n",
		);
		expect(r.stdout).toContain(
			"Manual step: a run that stopped before its clone existed saved nothing — start it again with every argument\nThen start again: /new-repo\n",
		);
		expect(s.readCalls()).toEqual([]);
	});
});

describeFinishGroups();
