// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	attached,
	attachLog,
	commonDir,
	cut,
	DAY,
	git,
	reapPerCase,
	reapWithTracker,
	recordJob,
	reopen,
	reopenPerCase,
	seat,
	setTicket,
	worktree,
} from "./lib/session-checkout-reap-testkit.ts";

reapPerCase();

describe("reopen", () => {
	reopenPerCase();

	const archiveDirty = (id: string, name: string, ticket: number) => {
		const tree = cut(name);
		const head = git(tree, "rev-parse", "HEAD");
		fs.writeFileSync(path.join(tree, "package.json"), '{"edited":1}\n');
		fs.mkdirSync(path.join(tree, "new"));
		fs.writeFileSync(path.join(tree, "new", "half.txt"), "half done");
		recordJob(id, tree, "done", Date.now());
		setTicket(ticket);
		const r = reapWithTracker(4 * DAY);
		expect(r.stderr).toContain(`archived stranded worktree: ${name}`);
		expect(fs.existsSync(tree)).toBe(false);
		return {
			tree,
			head,
			archive: path.join(commonDir(), "wfc-stranded", name),
		};
	};

	it("rebuilds a tree the reaper archived dirty with its saved changes and untracked files, then attaches (#7622)", () => {
		const { tree, head } = archiveDirty("dty622", "implement-21-a", 21);

		const r = reopen("dty622");

		expect(r.status, r.stderr).toBe(3);
		expect(r.stderr).toContain(
			`rebuilt ${tree} at its recorded sha, with the uncommitted changes the reaper archived`,
		);
		expect(git(tree, "rev-parse", "HEAD")).toBe(head);
		expect(fs.readFileSync(path.join(tree, "package.json"), "utf8")).toBe(
			'{"edited":1}\n',
		);
		expect(fs.readFileSync(path.join(tree, "new", "half.txt"), "utf8")).toBe(
			"half done",
		);
		expect(attached()).toBe(`${seat} attach dty622`);
	});

	it("names the restore left to do when an archived tree's saved changes will not go back, attaching nothing (#7622)", () => {
		const { tree, archive } = archiveDirty("brk622", "implement-22-b", 22);
		const tarball = path.join(archive, "untracked.tar");
		fs.writeFileSync(tarball, "not a tar");

		const r = reopen("brk622");

		expect(r.status).toBe(1);
		expect(r.stderr).toContain(
			`rebuilt ${tree}, but the uncommitted changes the reaper archived would not go back (tar:`,
		);
		expect(r.stderr).toContain(
			`restore them with \`tar -xf ${tarball} -C ${tree}\`, then reopen again to attach`,
		);
		expect(fs.readFileSync(path.join(tree, "package.json"), "utf8")).toBe(
			'{"edited":1}\n',
		);
		expect(fs.existsSync(attachLog)).toBe(false);
	});

	it("names both restore steps when an archived tree's patch will not apply, attaching nothing (#7622)", () => {
		const { tree, archive } = archiveDirty("pat622", "implement-23-c", 23);
		const patch = path.join(archive, "changes.patch");
		fs.writeFileSync(patch, "not a patch\n");

		const r = reopen("pat622");

		expect(r.status).toBe(1);
		expect(r.stderr).toContain(
			`restore them with \`git -C ${tree} apply ${patch} && tar -xf ${path.join(archive, "untracked.tar")} -C ${tree}\`, then reopen again to attach`,
		);
		expect(fs.existsSync(path.join(tree, "new", "half.txt"))).toBe(false);
		expect(fs.existsSync(attachLog)).toBe(false);
	});

	it("refuses a job whose directory is gone with no record to rebuild it from, attaching nothing", () => {
		recordJob("gone77", worktree("never-recorded"), "done");

		const r = reopen("gone77");

		expect(r.status).toBe(1);
		expect(r.stderr).toContain(
			`job gone77's directory ${worktree("never-recorded")} is gone and the reaper recorded no sha for it, so nothing can rebuild it`,
		);
		expect(fs.existsSync(attachLog)).toBe(false);
	});

	it("refuses a job no seat holds and no record names, attaching nothing", () => {
		const r = reopen("nope99");

		expect(r.status).toBe(1);
		expect(r.stderr).toContain(
			"no seat holds job nope99 and the reaper recorded no worktree for it — check the id against `claude agents`",
		);
		expect(fs.existsSync(attachLog)).toBe(false);
	});
});
