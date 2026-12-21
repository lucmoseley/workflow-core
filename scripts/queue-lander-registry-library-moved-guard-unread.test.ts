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
	GUARD,
	gateCommits,
	isLanded,
	readRegistryWarnings,
	seed,
	write,
} from "./lib/queue-lander-library-moved-testkit.ts";

landerSandbox({ coreHost: true });

it("refuses a member that changed a guard's own file unread, re-anchoring nothing for it (#8136)", async () => {
	const base = seed();
	const ref = pushQueue(
		"a",
		base,
		write(GUARD, '#!/bin/sh\nsource "$(dirname "$0")/lib/a.sh"\nexit 3\n'),
	);
	gateCommits();
	const other = bystander(base);

	const r = await runLander(stubTester(0));

	const main = git(remote, "rev-parse", "main");
	expect(isLanded(ref, main), `${r.stdout}\n${r.stderr}`).toBe(false);
	expect(isLanded(other, main)).toBe(true);
	expect(r.stdout).toContain("drop-member queue/a@");
	expect(readRegistryWarnings(main)).toEqual([]);
});
