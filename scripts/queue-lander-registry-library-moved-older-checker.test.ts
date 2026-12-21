// @vitest-environment node
import { expect, it } from "vitest";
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
	checkerWhoseReanchor,
	GUARD,
	gateCommits,
	isLanded,
	OLDER,
	readRegistryWarnings,
	SUBJECT,
	seed,
} from "./lib/queue-lander-library-moved-testkit.ts";

landerSandbox({ coreHost: true });

it("skips the library re-anchor on a batch whose checker predates it, still landing the member (#8136)", async () => {
	const base = seed();
	gateCommits();
	const ref = pushQueue("a", base, checkerWhoseReanchor(OLDER));
	bystander(base);

	const r = await runLander(stubTester(0));

	expect(r.status, r.stderr).toBe(0);
	const main = git(remote, "rev-parse", "main");
	expect(isLanded(ref, main), `${r.stdout}\n${r.stderr}`).toBe(true);
	expect(r.stderr).not.toContain("guard-registry library re-anchor at");
	expect(git(remote, "log", "-1", "--format=%s", main)).not.toMatch(SUBJECT);
	expect(readRegistryWarnings(main)).toEqual([["LIBRARY-MOVED", GUARD]]);
});
