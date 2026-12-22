// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import {
	beat,
	commit,
	git,
	installLandingSandbox,
	landedAgo,
	MIN,
	markers,
	readIssues,
	stallTickets,
	supervise,
	work,
} from "./lib/supervise-landing-testkit.ts";

installLandingSandbox();

it("closes the stall ticket with the stall's length once main moves, and files a new one for a later stall (#4443)", () => {
	commit("seed", 150 * MIN, "main");
	commit("work", 125 * MIN, "refs/heads/queue/work");
	beat();
	expect(supervise().stdout).toContain("Filed #100");

	git(work, ["push", "-q", "origin", "HEAD:main", ":refs/heads/queue/work"]);
	landedAgo(0);
	const moved = supervise();

	expect(moved.status, moved.stderr).toBe(0);
	expect(moved.stdout).toContain("stall ticket: closed #100.\n");
	const [closed] = stallTickets();
	expect(closed.state).toBe("CLOSED");
	expect(closed.closeComment).toMatch(
		/^`main` moved to `[0-9a-f]{40}` at \S+, after standing 2 h 30 min since \S+\.$/,
	);
	expect(supervise().stdout).not.toContain("stall ticket");

	commit("more", 125 * MIN, "refs/heads/queue/more");
	landedAgo(121 * MIN);
	const again = supervise();
	expect(again.stdout).toContain("Filed #");
	expect(stallTickets().map((i: { state: string }) => i.state)).toEqual([
		"CLOSED",
		"OPEN",
	]);
});

it("closes the stall ticket on a move the queue log did not record, onto a commit older than the stall", () => {
	commit("seed", 150 * MIN, "main");
	commit("work", 200 * MIN, "refs/heads/queue/work");
	beat();
	expect(supervise().stdout).toContain("Filed #100");

	git(work, ["push", "-q", "origin", "HEAD:main", ":refs/heads/queue/work"]);
	const moved = supervise();

	expect(moved.stdout).toContain("stall ticket: closed #100.\n");
	expect(stallTickets()[0].closeComment).toMatch(
		/^`main` moved to `[0-9a-f]{40}`, having stood since \S+\.$/,
	);
});

it("drops a torn stall record, saying so, and closes nothing", () => {
	fs.mkdirSync(markers(), { recursive: true });
	fs.writeFileSync(path.join(markers(), ".landing-stall-ticket.json"), "{");
	commit("seed", 5 * MIN, "main");

	const r = supervise();

	expect(r.status, r.stderr).toBe(0);
	expect(r.stdout).toContain("would not parse and is dropped");
	expect(
		fs.existsSync(path.join(markers(), ".landing-stall-ticket.json")),
	).toBe(false);
	expect(readIssues()).toEqual([]);
});
