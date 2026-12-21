// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import {
	commitIn,
	commonDir,
	cut,
	DAY,
	git,
	main,
	reapPerCase,
	reapWithTracker,
	registered,
	setTicket,
	strandedOf,
	ticketStates,
	tmp,
} from "./lib/session-checkout-reap-testkit.ts";

reapPerCase();

describe("stranded trees past the keep window (#7478)", () => {
	beforeEach(() => fs.writeFileSync(ticketStates(), ""));

	it("archives a dirty tree whose ticket closed, leaving a ref and archive that restore it", () => {
		const dirty = cut("implement-11-a");
		const head = git(dirty, "rev-parse", "HEAD");
		fs.writeFileSync(path.join(dirty, "package.json"), '{"edited":1}\n');
		fs.mkdirSync(path.join(dirty, "new"));
		fs.writeFileSync(path.join(dirty, "new", "half.txt"), "half done");
		setTicket(11);

		const r = reapWithTracker(4 * DAY);

		expect(r.status, r.stderr).toBe(0);
		expect(r.stderr).toMatch(
			/archived stranded worktree: implement-11-a — idle \d+d, .*HEAD kept at refs\/stranded\/implement-11-a\. Restore with `git worktree add \S+ refs\/stranded\/implement-11-a && git -C \S+ apply \S+changes\.patch && tar -xf \S+untracked\.tar -C \S+`/,
		);
		expect(registered()).toEqual([main]);
		expect(fs.existsSync(dirty)).toBe(false);
		expect(git(main, "rev-parse", "refs/stranded/implement-11-a")).toBe(head);

		const archive = path.join(commonDir(), "wfc-stranded", "implement-11-a");
		const [row] = fs
			.readFileSync(
				path.join(commonDir(), "wfc-stranded-worktrees.jsonl"),
				"utf8",
			)
			.trim()
			.split("\n")
			.map((l) => JSON.parse(l));
		expect(row).toMatchObject({
			path: dirty,
			ref: "refs/stranded/implement-11-a",
			head,
			patch: path.join(archive, "changes.patch"),
			untracked: path.join(archive, "untracked.tar"),
		});

		const restored = path.join(tmp, "restored");
		git(main, "worktree", "add", "-q", "--detach", restored, row.ref);
		git(restored, "apply", row.patch);
		execFileSync("tar", ["-xf", row.untracked, "-C", restored]);
		expect(fs.readFileSync(path.join(restored, "package.json"), "utf8")).toBe(
			'{"edited":1}\n',
		);
		expect(
			fs.readFileSync(path.join(restored, "new", "half.txt"), "utf8"),
		).toBe("half done");
	});

	it("archives an unlanded tree whose ticket closed with its commits on the ref and no changes saved", () => {
		const unlanded = cut("implement-12-b");
		commitIn(unlanded, "mine.txt", "never pushed");
		const head = git(unlanded, "rev-parse", "HEAD");
		setTicket(12);

		const r = reapWithTracker(4 * DAY);

		expect(r.status, r.stderr).toBe(0);
		expect(r.stderr).toContain(
			`Restore with \`git worktree add ${unlanded} refs/stranded/implement-12-b\``,
		);
		expect(registered()).toEqual([main]);
		expect(git(main, "rev-parse", "refs/stranded/implement-12-b")).toBe(head);
		expect(
			fs.readdirSync(path.join(commonDir(), "wfc-stranded", "implement-12-b")),
		).toEqual([]);
	});

	it("keeps a stranded tree whose ticket is open, or whose ticket will not read", () => {
		const open = cut("implement-13-c");
		const unread = cut("implement-14-d");
		fs.writeFileSync(path.join(open, "half.txt"), "half done");
		fs.writeFileSync(path.join(unread, "half.txt"), "half done");
		setTicket(13, "OPEN");

		const r = reapWithTracker(4 * DAY);

		expect(r.status, r.stderr).toBe(0);
		expect(r.stderr).toContain("stranded: implement-13-c");
		expect(r.stderr).toMatch(
			/stranded: implement-14-d — .* its ticket would not read \(#14 read as ""\), so it is kept: land it with/,
		);
		expect(r.stderr).not.toContain("archived");
		expect(registered()).toEqual(expect.arrayContaining([open, unread]));
	});

	it("reprints under --changes-only a kept tree once its ticket reads (#7438)", () => {
		const tree = cut("implement-14-d");
		fs.writeFileSync(path.join(tree, "half.txt"), "half done");
		const unread = reapWithTracker(4 * DAY, "--changes-only");
		setTicket(14, "OPEN");
		const read = reapWithTracker(4 * DAY, "--changes-only");

		expect(unread.status, unread.stderr).toBe(0);
		expect(strandedOf(unread.stderr)).toEqual([
			expect.stringMatching(/its ticket would not read/),
		]);
		expect(read.status, read.stderr).toBe(0);
		expect(strandedOf(read.stderr)).toEqual([
			expect.stringMatching(/its session is gone/),
		]);
	});

	it("names a reported tree once when it is archived under --changes-only (#7438)", () => {
		const tree = cut("implement-16-f");
		fs.writeFileSync(path.join(tree, "half.txt"), "half done");
		setTicket(16, "OPEN");
		expect(reapWithTracker(4 * DAY, "--changes-only").status).toBe(0);

		fs.writeFileSync(ticketStates(), "16 CLOSED\n");
		const r = reapWithTracker(4 * DAY, "--changes-only");

		expect(r.status, r.stderr).toBe(0);
		expect(
			r.stderr.split("\n").filter((l) => l.includes("implement-16-f")),
		).toEqual([
			expect.stringMatching(/^session checkout: archived stranded worktree: /),
		]);
	});

	it("keeps a stranded tree idle under 3 days though its ticket closed", () => {
		const young = cut("implement-15-e");
		fs.writeFileSync(path.join(young, "half.txt"), "half done");
		setTicket(15);

		const r = reapWithTracker(2 * DAY);

		expect(r.status, r.stderr).toBe(0);
		expect(r.stderr).toContain("stranded: implement-15-e");
		expect(registered()).toContain(young);
	});
});
