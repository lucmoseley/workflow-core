// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import {
	beat,
	commit,
	git,
	installLandingSandbox,
	MIN,
	markers,
	readIssues,
	remote,
	supervise,
	tmp,
	work,
} from "./lib/supervise-landing-testkit.ts";
import { waitUntil } from "./lib/wait-for.ts";

installLandingSandbox();

it("starts the queue lander where a queue ref waits and none runs, naming the refill loop in the lander's log", async () => {
	commit("seed", 0, "main");
	const sha = commit("work", 0, "refs/heads/queue/work");
	const tester = path.join(tmp, "tester.sh");
	fs.writeFileSync(tester, "#!/bin/sh\nexit 0\n");
	fs.chmodSync(tester, 0o755);

	const r = supervise(["--tester", tester]);

	expect(r.status, r.stderr).toBe(0);
	expect(r.stdout).toMatch(
		/^\S+Z started the queue lander, 1 queue ref\(s\) waiting: queue\/work, 0 drop\(s\) owed a decision \(launched by the refill loop; pid \d+; code [0-9a-f]{40}\); its output: /,
	);
	await waitUntil("main to reach the landed sha", () =>
		expect(git(remote, ["rev-parse", "main"])).toBe(sha),
	);
	expect(
		fs.readFileSync(path.join(markers(), ".lander.log"), "utf8"),
	).toContain("launched by the refill loop");
	expect(readIssues()).toEqual([]);
});

it("starts none, and prints nothing, while a lander runs or no queue ref waits", () => {
	commit("seed", 0, "main");
	expect(supervise(["--tester", "true"]).stdout).toBe("");
	commit("work", 0, "refs/heads/queue/work");
	beat();

	const r = supervise(["--tester", "true"]);

	expect(r.status, r.stderr).toBe(0);
	expect(r.stdout).toBe("");
	expect(fs.existsSync(path.join(markers(), ".lander.log"))).toBe(false);
});

it("files the queue alert once for a queue ref waiting past 60 min, says nothing while it stands, and closes it once the ref leaves (#4485)", () => {
	commit("seed", 0, "main");
	commit("waiting", 61 * MIN, "refs/heads/queue/old");
	beat();

	const first = supervise();
	const second = supervise();

	expect(first.status, first.stderr).toBe(0);
	expect(first.stdout).toContain("Filed #100");
	expect(second.status, second.stderr).toBe(0);
	expect(second.stdout).toBe("");
	const [alert, ...more] = readIssues();
	expect(more).toEqual([]);
	expect(alert.title).toBe(
		"Landing queue slow: a queue ref has waited past its limit",
	);
	expect(alert.body).toContain("queue/old has waited 1 h 1 min");

	git(work, ["push", "-q", "origin", ":refs/heads/queue/old"]);
	const gone = supervise();

	expect(gone.stdout).toBe("queue alert: closed #100.\n");
	expect(readIssues()[0].closeComment).toMatch(/^No queue ref waits at \S+\.$/);
});

it("fails the pass on a queue log it cannot read, naming it and filing nothing", () => {
	commit("seed", 8 * 60 * MIN, "main");
	commit("work", 121 * MIN, "refs/heads/queue/work");
	beat();
	fs.mkdirSync(path.join(markers(), ".queue-log.jsonl"), { recursive: true });

	const r = supervise();

	expect(r.status).toBe(1);
	expect(r.stderr).toMatch(/EISDIR/);
	expect(readIssues()).toEqual([]);
});
