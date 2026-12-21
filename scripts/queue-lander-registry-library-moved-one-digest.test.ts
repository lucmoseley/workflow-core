// @vitest-environment node
import { expect, it } from "vitest";
import { readAnchors } from "./lib/guard-registry-testkit.ts";
import {
	git,
	landerSandbox,
	pushQueue,
	remote,
	runLander,
	stubTester,
	work,
} from "./lib/lander-testkit.ts";
import {
	bystander,
	GUARD,
	gateCommits,
	isLanded,
	readRegistryWarnings,
	SUBJECT,
	seed,
	write,
} from "./lib/queue-lander-library-moved-testkit.ts";

landerSandbox({ coreHost: true });

it("rewrites a fresh one-digest row in the two-digest form as it lands a batch (#8136)", async () => {
	const base = seed({ oneDigest: true });
	gateCommits();
	const ref = pushQueue("a", base, write("other.txt", "unrelated\n"));
	bystander(base);

	const r = await runLander(stubTester(0));

	expect(r.status, r.stderr).toBe(0);
	const main = git(remote, "rev-parse", "main");
	expect(isLanded(ref, main), `${r.stdout}\n${r.stderr}`).toBe(true);
	expect(git(remote, "log", "-1", "--format=%s", main)).toMatch(SUBJECT);
	expect(readRegistryWarnings(main)).toEqual([]);
	expect(readAnchors(work)[GUARD]).toMatch(/^[0-9a-f]{16}:[0-9a-f]{16}$/);
});
