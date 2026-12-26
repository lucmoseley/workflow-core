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
	writeTester,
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
import { shellQuote } from "./lib/sh-quote.mts";

landerSandbox({ coreHost: true });

const buildLoggingTester = () => {
	const log = path.join(tmp, "tested");
	return {
		script: writeTester(`echo "$1" >> ${shellQuote(log)}`),
		readTested: () => fs.readFileSync(log, "utf8").trim().split("\n"),
	};
};

it("re-anchors a library-only move on a lone branch already on main's tip, and tests that commit alone (#8571)", async () => {
	const base = seed();
	gateCommits();
	const ref = pushQueue("a", base, write(LIB, "a() { exit 1; }\n"));
	const { script, readTested } = buildLoggingTester();

	const r = await runLander(script);

	expect(r.status, r.stderr).toBe(0);
	const main = git(remote, "rev-parse", "main");
	expect(git(remote, "log", "-1", "--format=%s", main), r.stderr).toMatch(
		SUBJECT,
	);
	expect(git(remote, "rev-parse", `${main}^`)).toBe(ref);
	expect(git(remote, "diff", "--name-only", ref, main)).toBe(ANCHORS);
	expect(readTested()).toEqual([main]);
	expect(readRegistryWarnings(main)).toEqual([]);
});

it("lands a lone branch that owes no re-anchor at its own commit, tested once (#8571)", async () => {
	const base = seed();
	gateCommits();
	const ref = bystander(base);
	const { script, readTested } = buildLoggingTester();

	const r = await runLander(script);

	expect(r.status, r.stderr).toBe(0);
	expect(git(remote, "rev-parse", "main")).toBe(ref);
	expect(readTested()).toEqual([ref]);
});
