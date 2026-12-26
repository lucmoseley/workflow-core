// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { ANCHORS } from "./lib/guard-registry-testkit.ts";
import {
	git,
	landerSandbox,
	pushQueue,
	remote,
	runLander,
	tmp,
} from "./lib/lander-testkit.ts";
import {
	bystander,
	gateCommits,
	LIB,
	readRegistryWarnings,
	SUBJECT,
	seed,
	write,
} from "./lib/queue-lander-library-moved-testkit.ts";

landerSandbox({ coreHost: true });

const loggingTester = () => {
	const log = path.join(tmp, "tested");
	const script = path.join(tmp, "tester.sh");
	fs.writeFileSync(script, `#!/bin/sh\necho "$1" >> '${log}'\nexit 0\n`);
	fs.chmodSync(script, 0o700);
	return {
		script,
		tested: () => fs.readFileSync(log, "utf8").trim().split("\n"),
	};
};

it("re-anchors a library-only move on a lone branch already on main's tip, and tests that commit alone (#8571)", async () => {
	const base = seed();
	gateCommits();
	const ref = pushQueue("a", base, write(LIB, "a() { exit 1; }\n"));
	const { script, tested } = loggingTester();

	const r = await runLander(script);

	expect(r.status, r.stderr).toBe(0);
	const main = git(remote, "rev-parse", "main");
	expect(git(remote, "log", "-1", "--format=%s", main), r.stderr).toMatch(
		SUBJECT,
	);
	expect(git(remote, "rev-parse", `${main}^`)).toBe(ref);
	expect(git(remote, "diff", "--name-only", ref, main)).toBe(ANCHORS);
	expect(tested()).toEqual([main]);
	expect(readRegistryWarnings(main)).toEqual([]);
});

it("lands a lone branch that owes no re-anchor at its own commit, tested once (#8571)", async () => {
	const base = seed();
	gateCommits();
	const ref = bystander(base);
	const { script, tested } = loggingTester();

	const r = await runLander(script);

	expect(r.status, r.stderr).toBe(0);
	expect(git(remote, "rev-parse", "main")).toBe(ref);
	expect(tested()).toEqual([ref]);
});
