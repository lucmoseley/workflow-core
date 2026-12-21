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
	BROKE,
	bystander,
	checkerWhoseReanchor,
	GUARD,
	gateCommits,
	isLanded,
	readRegistryWarnings,
	SUBJECT,
	seed,
} from "./lib/queue-lander-library-moved-testkit.ts";

landerSandbox({ coreHost: true });

it("leaves the merged anchors file as it stands when the library re-anchor fails, and still lands the member (#8136)", async () => {
	const base = seed();
	gateCommits();
	const ref = pushQueue("a", base, checkerWhoseReanchor(BROKE));
	bystander(base);

	const r = await runLander(stubTester(0));

	expect(r.status, r.stderr).toBe(0);
	const main = git(remote, "rev-parse", "main");
	expect(isLanded(ref, main), `${r.stdout}\n${r.stderr}`).toBe(true);
	expect(r.stderr).toMatch(
		/guard-registry library re-anchor at [0-9a-f]{9}: .*re-anchor broke midway, so no row is re-anchored/,
	);
	expect(git(remote, "log", "-1", "--format=%s", main)).not.toMatch(SUBJECT);
	expect(git(remote, "diff", "--name-only", base, main, "--", ANCHORS)).toBe(
		"",
	);
	expect(readRegistryWarnings(main)).toEqual([["LIBRARY-MOVED", GUARD]]);
});
