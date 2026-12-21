// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import {
	cut,
	DAY,
	reapPerCase,
	reapWithTracker,
	registered,
	setTicket,
	strandedOf,
	ticketStates,
} from "./lib/session-checkout-reap-testkit.ts";

reapPerCase();

describe("stranded trees past the keep window (#7478)", () => {
	beforeEach(() => fs.writeFileSync(ticketStates(), ""));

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
});
