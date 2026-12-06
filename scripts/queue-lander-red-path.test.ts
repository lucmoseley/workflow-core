// @vitest-environment node
import fs from "node:fs";
import { describe, expect, it } from "vitest";
import {
	git,
	installStubTracker,
	landerSandbox,
	markers,
	pushQueue,
	remote,
	remoteHeads,
	runLander,
	stubRedWhile,
	work,
} from "./lib/lander-testkit.ts";
import { logEnqueue, queueLogFile } from "./lib/queue-log.js";

const stubTracker = installStubTracker();

landerSandbox({ coreHost: true });

describe("the red path", () => {
	it("isolates each member alone, drops the one red alone twice with its fix ticket, and lands the other", async () => {
		const seed = git(work, "rev-parse", "HEAD");
		const a = pushQueue("a", seed);
		const b = pushQueue("b", seed);
		fs.mkdirSync(markers(), { recursive: true });
		const log = queueLogFile(work);
		const at = Date.now();
		logEnqueue(log, { ref: "refs/heads/queue/a", sha: a, at: at - 2000 });
		logEnqueue(log, { ref: "refs/heads/queue/b", sha: b, at: at - 1000 });
		const { gh, readStore } = stubTracker();

		const r = await runLander(stubRedWhile("b"), gh.env);

		expect(r.status, r.stderr).toBe(0);
		expect(r.stdout).toContain("exit no queue ref waits");
		expect(git(remote, "rev-parse", "main")).toBe(a);
		expect(git(remote, "rev-parse", "dropped/b")).toBe(b);
		const [ticket] = readStore();
		expect(ticket.title).toBe("Fix queue/b, dropped by the queue lander: b");
		const iso = /as ([0-9a-f]{40}), it failed these files twice/.exec(
			ticket.body,
		)?.[1];
		expect(git(work, "merge-base", "--is-ancestor", b, iso ?? "")).toBe("");
		expect(remoteHeads()).not.toContain("refs/heads/lander/");
		expect(ticket.body).toContain("- `scripts/b.test.ts`");
	});

	it("settles a collision by landing the members in push order, dropping the one whose step brings the failure back", async () => {
		const seed = git(work, "rev-parse", "HEAD");
		const a = pushQueue("a", seed);
		const b = pushQueue("b", seed);
		fs.mkdirSync(markers(), { recursive: true });
		const log = queueLogFile(work);
		const at = Date.now();
		logEnqueue(log, { ref: "refs/heads/queue/a", sha: a, at: at - 2000 });
		logEnqueue(log, { ref: "refs/heads/queue/b", sha: b, at: at - 1000 });
		const { gh, readStore } = stubTracker();

		const r = await runLander(stubRedWhile("b", "a"), gh.env);

		expect(r.status, r.stderr).toBe(0);
		expect(git(remote, "rev-parse", "main")).toBe(a);
		expect(git(remote, "rev-parse", "dropped/b")).toBe(b);
		expect(remoteHeads()).not.toContain("refs/heads/queue/");
		const [ticket] = readStore();
		expect(ticket.body).toContain("each member of its batch passed alone");
		expect(ticket.body).toContain("after `queue/a` landed");
	});
});
