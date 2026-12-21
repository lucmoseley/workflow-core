// @vitest-environment node
import { expect, it } from "vitest";
import { ANCHORS } from "./lib/guard-registry-testkit.ts";
import {
	git,
	landerSandbox,
	pushQueue,
	remote,
	runLander,
	stubTester,
} from "./lib/lander-testkit.ts";
import {
	bystander,
	gateCommits,
	isLanded,
	LIB,
	readRegistryWarnings,
	SUBJECT,
	seed,
	write,
} from "./lib/queue-lander-library-moved-testkit.ts";

landerSandbox({ coreHost: true });

it("lands a library-only member and re-anchors its row in the batch, leaving main no stale row (#8136)", async () => {
	const base = seed();
	gateCommits();
	const ref = pushQueue("a", base, write(LIB, "a() { exit 1; }\n"));
	bystander(base);

	const r = await runLander(stubTester(0));

	expect(r.status, r.stderr).toBe(0);
	const main = git(remote, "rev-parse", "main");
	expect(isLanded(ref, main), `${r.stdout}\n${r.stderr}`).toBe(true);
	expect(git(remote, "log", "-1", "--format=%s", main)).toMatch(SUBJECT);
	expect(git(remote, "diff", "--name-only", `${main}^`, main)).toBe(ANCHORS);
	expect(git(remote, "log", "-1", "--format=%s", `${main}^`)).toMatch(/^Merge/);
	expect(readRegistryWarnings(main)).toEqual([]);
});
